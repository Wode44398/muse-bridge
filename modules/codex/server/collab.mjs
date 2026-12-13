// Codex 的协作驱动（见核心 src/collab/drivers.mjs）：入口 index.mjs 导出 collab: { codex: { ...codexCollabDriver, ops } }。
//
// 读侧（第 2 期）：在跑的轮 = gen 表里 codex:<ctx.key> 的轮。gen 上已有 cwd（项目目录，codex.mjs / adopt.mjs 开轮时挂上）、projectId；
// 另补：最近一步（agents/codex/stream.mjs 经 collab/step.mjs 记到 gen.collabStep）、型号（gen.collabModel）、
// 标题（会话侧车 codex-history/<id>.json 的 title，按会话缓存）、等人的卡（sessionQuestions 里本人的、Codex 登记的）。
//
// 写侧（第 3 期 S5b）：state / title / report / read / spawn / deliver / stop / normalize / available，caps.steer / stop。
//   · spawn：项目按 Codex 项目表认 id / 名字 / 路径（没给就开在发起方的目录，没有那个项目就建一个），无头跑第一轮
//     （runCodexChat，gen.family = req.family）。新线程的 id 要等 thread/start：拿到就 onSession；ackMs 内拿不到回 pending，
//     之后照样 onSession 补登；一直没拿到（开跑失败）就 onFail。
//   · deliver：在跑插话（成功 = inserted，from 并进 gen.familyTouched、calls 并进 gen.familyCalls）；插不进回 busy；
//     ifBusy:'queue' 在跑时一律回 busy（不插话，也不用 Codex 自己的排队——那种续跑由 bridge 认领，带不上 family）：
//     内核把条目留在收件箱，这一轮收尾时（familyAgentTurnEnded → scheduleWake）再无头开一轮送进去，等于「排在这一轮之后」。
//     空闲就无头开一轮（gen.family = opts.family）= woke。
//   · 轮边界：tools/groups/sessions.mjs 登记的开工 / 收工 / 认出真人发话三个钩子，调内核的 familyAgentTurnStart / familyAgentTurnEnded。
//   · configure（12-13，父会话的 configure_session 经内核 session-family/control.mjs configureFor 调进来）：见 planConfigure 上面的说明。

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { getLiveGens, findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { ID_RE as UUID_RE } from '@bridge/core/jsonfile.mjs';
import { CODEX_MODELS, CODEX_MODEL_DEFAULT, CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { billingUser, quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { noteTurnStart } from '@bridge/core/users.mjs';
import { labelOf } from '@bridge/core/collab/drivers.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { listProjects, getProject, createProject, authorizeProjectPath } from './codex-projects.mjs';
import * as codexHist from './codex-history.mjs';
import { ownsThread, threadAccount } from './ownership.mjs';
import { LOCAL_ID } from './pool/accounts.mjs';
import { codexInstalled } from './runtime/binary.mjs';
import { knownModel, mergedModels, clampTurn, cachedModels } from './models/catalog.mjs';
import { HUB_ID, resolveHubModel } from './hub/provider.mjs';
import { deliverToCodex, runHeadless, RELAY_NOTE, sourceOf } from './tools/deliver.mjs';
import { codexWording } from './tools/wording.mjs';
import { cardNeedOf } from './approvals/need-meta.mjs';

const ID_RE = /^[0-9a-fA-F-]{8,}$/;
const META_TTL_MS = 5 * 60_000;
const EMPTY_TTL_MS = 15_000;   // 还没有标题的（新会话首轮跑完才落标题）别缓存太久
const metaCache = new Map();   // `${dir}\0${id}` → { at, title, projectId }

// 会话侧车里的标题与所属项目（侧车连对话正文在一个文件里，可能不小：按会话缓存几分钟）
function threadMeta(dir, id) {
  if (!dir || !id || !ID_RE.test(id)) return null;
  const k = `${dir}\0${id}`;
  const hit = metaCache.get(k);
  if (hit && Date.now() - hit.at < (hit.title ? META_TTL_MS : EMPTY_TTL_MS)) return hit;
  let v = { at: Date.now(), title: '', projectId: null };
  try {
    const j = JSON.parse(readFileSync(path.join(dir, id + '.json'), 'utf8'));
    v = { at: Date.now(), title: typeof j.title === 'string' ? j.title : '', projectId: j.projectId || null };
  } catch {}
  metaCache.set(k, v);
  while (metaCache.size > 300) metaCache.delete(metaCache.keys().next().value);
  return v;
}

function needOf(key, sid) {
  if (!sid) return null;
  const mine = sessionQuestions.list(sid).filter((e) => e && (e.ownerKey ? e.ownerKey === key : key === 'admin'));
  const e = mine[mine.length - 1];
  if (!e) return null;
  const q = Array.isArray(e.questions) ? e.questions[0] || {} : {};
  // obj / tool：卡片登记时记下的命令或路径原文、工具名（approvals/need-meta.mjs；只带有值的）
  return { kind: e.kind === 'permission' ? 'permission' : 'question', text: String(q.question || q.header || ''), ...(cardNeedOf(e) || {}) };
}

/** 一个 Codex gen → 在跑记录（原始形状，核心 presence.mjs normRun 再规整）。 */
export function codexCollabRun(ctx, gen) {
  const key = ctx?.key || 'admin';
  const sid = gen.sessionId || null;
  const meta = sid ? threadMeta(ctx?.codexHist, sid) : null;
  let cwd = gen.cwd || '';
  if (!cwd && gen.projectId && ctx?.codexProjects) { try { cwd = getProject(ctx.codexProjects, gen.projectId)?.path || ''; } catch {} }
  return {
    sessionId: sid,
    title: meta?.title || '',
    userText: gen.userText || '',
    cwd,
    startedAt: gen.startedAt || 0,
    state: 'running',
    need: needOf(key, sid),
    step: gen.collabStep || null,
    bg: 0,
    subagents: 0,
    // source 'codex' = Codex 自己续跑的轮（排队消息、目标），由认领者接住：没人发话
    source: gen.source === 'codex' ? 'wake' : null,
    model: gen.collabModel || null,
  };
}

// —— 写侧用到的小件 ——
const genOf = (ctx, sid) => { try { return sid ? findGenBySession(codexGenKey(ctx?.key || 'admin'), sid) : null; } catch { return null; } };
const clip = (s, n) => String(s || '').slice(0, n);

// Codex 程序装没装：available 在每轮的协作说明、工具清单里都会问，查一次 PATH 缓存一分钟
const INSTALLED_TTL_MS = 60_000;
let installedMemo = { at: 0, v: false };
let installedOverride = null;   // 测试用
function installed() {
  if (installedOverride !== null) return installedOverride;
  if (Date.now() - installedMemo.at < INSTALLED_TTL_MS) return installedMemo.v;
  let v = false;
  try { v = !!codexInstalled(); } catch { v = false; }
  installedMemo = { at: Date.now(), v };
  return v;
}

/** 最近一轮的最终回答：gen 缓冲里的 done / interrupted，没有就读 sidecar 里最后一条助手消息。 */
export function codexLastReply(ctx, sid, max = 6000) {
  const g = genOf(ctx, sid);
  const evs = Array.isArray(g?.events) ? g.events : [];
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e && (e.type === 'done' || e.type === 'interrupted') && typeof e.result === 'string' && e.result.trim()) return e.result.slice(0, max);
  }
  let msgs = [];
  try { msgs = codexHist.loadConversation(sid, ctx?.codexHist)?.messages || []; } catch { msgs = []; }
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'assistant' && String(msgs[i].text || '').trim()) return String(msgs[i].text).slice(0, max);
  return '';
}

/** 会话标题（侧车里的，缓存）；拿不到 ''。 */
export function codexTitleOf(ctx, sid) {
  try { return clip(threadMeta(ctx?.codexHist, sid)?.title || '', 120); } catch { return ''; }
}

// 成员：无头开的轮同样过额度这道闸（同 /api/chat 与会话操作的 admitRun）。被挡回原因，放行回 ''
function quotaReason(ctx) {
  try {
    const billTo = billingUser(ctx);
    if (!billTo) return '';
    const block = quotaBlock(billTo);
    if (block) return block.message || block.title || '额度用完了';
    try { noteTurnStart(billTo); } catch {}
  } catch {}
  return '';
}

// 新会话开在哪个 Codex 项目：给了 project 就按 id / 名字 / 绝对路径认（路径没登记过就建一个项目）；
// 没给就用发起方的工作目录（同样没有就建）。路径都过这个身份的路径授权。返回 { project } 或 { error }
function spawnProject(ctx, want, cwd) {
  if (!ctx?.codexProjects) return { error: '这个身份没有 Codex 项目表', code: 'unavailable' };
  const v = clip(want, 300).trim();
  let p = null;
  try {
    if (v) {
      const all = listProjects(ctx.codexProjects);
      p = all.find((x) => x.id === v) || null;
      if (!p && /[\\/]/.test(v) && path.isAbsolute(v)) p = createProject(ctx.codexProjects, ctx, { path: v });
      if (!p) {
        const low = v.toLowerCase();
        p = all.find((x) => String(x.name || '').toLowerCase() === low)
          || all.find((x) => path.basename(String(x.path || '')).toLowerCase() === low) || null;   // 侧栏里改过显示名的：文件夹名照样认
      }
      if (!p) return { error: `没有叫「${v}」的 Codex 项目：project 填 Codex 项目的 id、名字，或一个文件夹的绝对路径`, code: 'project' };
    } else {
      const dir = String(cwd || ctx.cwd || '');
      if (!dir) return { error: '不知道开在哪个目录：给 project（Codex 项目 id 或文件夹绝对路径）', code: 'project' };
      p = createProject(ctx.codexProjects, ctx, { path: dir });
    }
    return { project: { ...p, path: authorizeProjectPath(ctx, p.path) } };
  } catch (e) {
    return { error: '项目路径不可用：' + (e?.message || e), code: 'project' };
  }
}

const EFFORTS = new Set((CAPABILITIES.codex.efforts || []).map((e) => e.id));
// 静态表 + 各号目录里出现的档（新模型会带新档，如 GPT-6.3 Astra 的 persistent）
function knownEfforts() {
  const s = new Set(EFFORTS);
  try { for (const m of mergedModels() || []) for (const e of m.supportedReasoningEfforts || []) if (e?.effort) s.add(e.effort); } catch {}
  return s;
}
const titleCase = (id) => String(id).replace(/(^|[_-])([a-z])/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
// 模型：静态表、任一号拉到的目录、这个身份能用的模型中心模型（<服务>/<模型>）
function modelOk(ctx, m) {
  if (CODEX_MODELS.has(m)) return true;
  try { if (knownModel(m)) return true; } catch {}
  try { return m.includes('/') && !!resolveHubModel(m, ctx); } catch { return false; }
}

// —— 改线程的运行设置（12-13）——
// Codex 线程用什么模型 / 档位记在会话侧车（codex-history 的 model / effort = 这个线程往后按它跑的）：每轮收尾写上这一轮实际用的；
// 前端发话带自己选择器里的值，选择器打开线程时按侧车恢复（GET 会话的 last）；没带的轮（转来的消息无头开的、bridge 操作发的）
// 沿用侧车（agents/codex.mjs runCodexChat、tools/deliver.mjs）。所以改设置 = 按这个线程所在号的目录夹紧后写进侧车。
// app-server 没有给正在跑的一轮换模型 / 档位的口（turn/steer 只收 input；turn/start 的 model / effort 是「这一轮及以后」），
// 在跑时另记到 gen.nextConfig，这一轮收尾写完它自己用的之后再盖上（agents/codex.mjs）→ 一律 applied:'next'。
// 线程钉在号上：号池的线程换不到模型中心的模型，模型中心的线程也换不回号池（要开新会话）。
// 开着这个线程的设备：总线 codex.config { sessionId, model, effort }（只带改了的键；前端接上后按它恢复选择器）。
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
const isHubModel = (ctx, m) => { try { return String(m).includes('/') && !!resolveHubModel(m, ctx); } catch { return false; } };
function effortsOf(acct, model) {
  try {
    const hit = (cachedModels(acct) || []).find((x) => x.model === model || x.id === model);
    if (hit) return hit.supportedReasoningEfforts.map((e) => e.effort);
  } catch {}
  return (CAPABILITIES.codex.models || []).find((m) => m.id === model)?.efforts || [];
}

/** 算出要写进侧车的 { patch, model, effort, notes } 或 { error }。opts 的 model / effort：undefined = 不改，null = 回默认。 */
export function planConfigure(ctx, sid, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const wantM = hasKey(o, 'model');
  const wantE = hasKey(o, 'effort');
  if (!wantM && !wantE) return { error: '没有要改的：给 model 或 effort 至少一项。' };
  const reqModel = wantM ? (String(o.model ?? '').trim() || null) : undefined;
  const reqEffort = wantE ? (String(o.effort ?? '').trim() || null) : undefined;
  const cur = codexHist.readThreadMeta(sid, ctx?.codexHist) || {};
  const acct = threadAccount(sid) || cur.accountId || LOCAL_ID;
  const notes = [];
  let model, effort;
  if (acct === HUB_ID) {
    // 模型中心的线程：模型由 hubRoute 按 <服务>/<模型> 认，档位原样交过去（同 runCodexChat）
    if (reqModel === null) return { error: '这个 Codex 会话走模型中心，没有可回的默认模型：model 写具体的 <服务>/<模型>。什么都没改。' };
    if (reqModel && !isHubModel(ctx, reqModel)) return { error: `这个 Codex 会话走模型中心，只能换成模型中心里的模型（<服务>/<模型>），「${clip(reqModel, 80)}」不是；要用 Codex 号上的模型就开新会话。什么都没改。` };
    model = reqModel || cur.model || null;
    effort = reqEffort !== undefined ? reqEffort : (cur.effort || null);
  } else {
    if (reqModel && isHubModel(ctx, reqModel)) return { error: `这个 Codex 会话在 Codex 号上，换不到模型中心的「${clip(reqModel, 80)}」；要用它就开新会话。什么都没改。` };
    // 同 runCodexChat：没记模型的按默认模型，再按这个号的目录夹紧（目录没拉到按静态表）
    const baseModel = reqModel !== undefined ? (reqModel || CODEX_MODEL_DEFAULT) : (cur.model || CODEX_MODEL_DEFAULT);
    const baseEffort = reqEffort !== undefined ? (reqEffort || undefined) : (cur.effort || undefined);
    const c = clampTurn(acct, { model: baseModel, effort: baseEffort, serviceTier: null });
    if (reqModel && c.model !== reqModel && !(cachedModels(acct) || []).some((x) => x.id === reqModel && x.model === c.model)) {
      return { error: `这个 Codex 会话所在的号没有模型「${clip(reqModel, 80)}」（collab.agents 列出能用的）。什么都没改。` };
    }
    if (reqEffort && c.effort !== reqEffort) {
      const list = effortsOf(acct, c.model);
      return { error: `模型 ${c.model} 没有「${clip(reqEffort, 40)}」这一档${list.length ? `（可选：${list.join(' / ')}）` : ''}。什么都没改。` };
    }
    if (reqEffort === undefined && cur.effort && c.effort !== cur.effort) notes.push(`原来的推理强度「${cur.effort}」${c.model} 不认，改回它的默认档 ${c.effort}。`);
    model = c.model;
    effort = c.effort || null;
  }
  const patch = {};
  if (wantM) patch.model = model;
  if (wantE || (effort || null) !== (cur.effort || null)) patch.effort = effort;
  return { patch, notes };
}

// 开会话的第一轮：发起端写清来自谁（每轮的协作说明会说「这一轮是派你干活的那个会话开的（…）」）
function spawnOrigin(req) {
  const p = req?.parent || {};
  const label = labelOf(p.agent || 'claude');
  const who = clip(p.title || p.name || (p.sid ? String(p.sid).slice(0, 8) : ''), 60);
  return { kind: 'session', detail: who ? `来自 ${label} 会话「${who}」` : `来自 ${label} 会话`, ...(p.sid ? { from: String(p.sid) } : {}) };
}
function deliverOrigin(src) {
  if (!src) return null;
  const who = clip(src.title || src.name || (src.sessionId ? String(src.sessionId).slice(0, 8) : ''), 60);
  return { kind: 'session', detail: `来自 ${labelOf(src.agent || 'claude')} 会话${who ? `「${who}」` : ''}`, source: src };
}

// 转来消息的首条：RELAY_NOTE + 措辞改写。spawn 与 bridge 操作 chat.send 新开会话共用（集成修补 E5）
function relayText(text) { return `${RELAY_NOTE}\n\n${codexWording(String(text || ''))}`; }

export const codexCollabDriver = {
  agent: 'codex',
  label: 'Codex',
  live(ctx) {
    if (!ctx?.allowCodex) return [];
    return getLiveGens(codexGenKey(ctx.key || 'admin')).map((g) => codexCollabRun(ctx, g));
  },
  projects(ctx) {
    if (!ctx?.allowCodex || !ctx.codexProjects) return [];
    return listProjects(ctx.codexProjects).map((p) => ({ id: p.id, name: p.name, path: p.path }));
  },
  sessionCwd(ctx, sid) {
    const g = genOf(ctx, sid);
    if (g?.cwd) return g.cwd;
    const pid = threadMeta(ctx?.codexHist, sid)?.projectId;
    if (!pid || !ctx?.codexProjects) return '';
    try { return getProject(ctx.codexProjects, pid)?.path || ''; } catch { return ''; }
  },

  // —— 写侧（第 3 期）——
  caps: { steer: true, stop: true, ownInbox: false, idRe: UUID_RE },
  relayText,
  // 约定 ①：这一家确实有这个线程、而且属于这个身份（ownership.mjs ownsThread：本地有这个线程、台账记的主人是他）
  exists(ctx, sid) {
    try { return ownsThread(ctx, sid); } catch { return false; }
  },
  available(ctx) { return !!ctx?.allowCodex && installed(); },
  // 同步、不发请求：这一轮在 gen 表里没收尾就是在跑
  state(ctx, sid) {
    const g = genOf(ctx, sid);
    return g && !g.done ? 'working' : 'idle';
  },
  title(ctx, sid) { return codexTitleOf(ctx, sid); },
  report(ctx, sid, max = 6000) {
    try { return codexLastReply(ctx, sid, max); } catch { return ''; }
  },
  async read(ctx, sid, { limit = 20 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 20));
    if (!ownsThread(ctx, sid)) return { title: '', running: false, messages: [] };
    let msgs = [];
    try { msgs = codexHist.loadConversation(sid, ctx.codexHist, { home: null })?.messages || []; } catch { msgs = []; }
    const g = genOf(ctx, sid);
    return {
      title: codexTitleOf(ctx, sid), running: !!(g && !g.done),
      messages: msgs.slice(-n).map((m) => ({ role: m.role, text: clip(String(m.text || '').trim(), 20_000) })),
    };
  },
  // 可选的模型与档位（collab.agents 用）：各号拉到的 model/list 目录并成一张，一个都没拉到就用静态表；
  // 档位照厂商原名（Light / Medium / High / Extra High / Max / Ultra，id 是 low … ultra）。
  // Codex 没有按难度的档位阶梯（没有 autoTier）：auto:<档> 由内核按默认模型 + 按难度取的档位开（collab/models.mjs）
  models() {
    let list = null;
    try { list = mergedModels(); } catch { list = null; }
    const models = list
      ? list.map((m) => ({ id: m.model, label: m.displayName || m.model, efforts: m.supportedReasoningEfforts.map((e) => e.effort), ...(m.isDefault ? { default: true } : {}) }))
      : (CAPABILITIES.codex.models || []).map((m) => ({ id: m.id, label: m.name || m.id, efforts: m.efforts || [], ...(m.id === CAPABILITIES.codex.defaults?.model ? { default: true } : {}) }));
    const efforts = (CAPABILITIES.codex.efforts || []).map((e) => ({ id: e.id, label: e.name || e.id }));
    for (const id of knownEfforts()) if (!EFFORTS.has(id)) efforts.push({ id, label: titleCase(id) });
    return { models, efforts };
  },
  // 模型 / 档位按 Codex 的口径认：认不出的丢掉（编排再按所选号的目录夹紧一次），在 note 里说一句
  normalize(ctx, { model, effort } = {}) {
    const out = {};
    const notes = [];
    const m = typeof model === 'string' ? model.trim() : '';
    if (m) { if (m.length <= 300 && modelOk(ctx, m)) out.model = m; else notes.push(`model「${clip(m, 80)}」不是 Codex 认的模型，按默认模型开`); }
    const e = typeof effort === 'string' ? effort.trim() : '';
    const efforts = knownEfforts();
    if (e) { if (efforts.has(e)) out.effort = e; else notes.push(`effort「${clip(e, 40)}」不是 Codex 的档位（${[...efforts].join(' / ')}），按默认档位开`); }
    return { ...out, ...(notes.length ? { note: notes.join('；') + '。' } : {}) };
  },
  async spawn(ctx, req = {}) {
    try {
      const pr = spawnProject(ctx, req.project, req.cwd);
      if (pr.error) return { ok: false, code: pr.code || 'project', reason: pr.error };
      const block = quotaReason(ctx);
      if (block) return { ok: false, code: 'quota', reason: block };
      const project = pr.project;
      const title = clip(String(req.title || '').trim(), 60);
      const ackMs = Number(req.ackMs) > 0 ? Number(req.ackMs) : 20_000;
      let gotId = null, answered = false, failedOnce = false, gen = null;
      let answer;
      const answeredP = new Promise((res) => { answer = res; });
      const finish = (r) => { if (answered) return; answered = true; answer(r); };
      const failOnce = (reason) => {
        if (gotId || failedOnce) return;
        failedOnce = true;
        if (answered) { try { req.onFail?.(reason); } catch {} }
        else finish({ ok: false, code: 'start', reason });
      };
      const job = Promise.resolve().then(() => runHeadless({
        message: relayText(req.text),
        sessionId: null, codexProject: project, attachments: [], attachmentMeta: [], ctx,
        ...(req.model ? { codexModel: req.model } : {}), ...(req.effort ? { codexEffort: req.effort } : {}),
        family: req.family || null, titleHint: title || undefined,
        turnOrigin: spawnOrigin(req),
        onGen: (g) => { gen = g; },
        onSession: (tid) => {
          if (gotId || failedOnce) return;
          gotId = String(tid || '');
          try { req.onSession?.(gotId); } catch {}
          finish({ ok: true, id: gotId, title, project: { id: project.id, name: project.name, path: project.path } });
        },
      }));
      job.then(() => {
        if (gotId) return;
        // 这一轮收尾了还没拿到线程 id：开跑失败（原因在这一轮的 error 事件里；拿不到 gen = 没占到槽）
        const err = gen && Array.isArray(gen.events) ? [...gen.events].reverse().find((e) => e && e.type === 'error') : null;
        failOnce(err ? String(err.message || 'Codex 没能开跑') : 'Codex 没能开跑（同时进行的 Codex 任务可能已达上限）');
      }, (e) => {
        if (gotId) return;
        const code = e?.code === 'quota' || e?.status === 429 ? 'quota' : 'start';
        if (answered) failOnce(String(e?.message || e));
        else { failedOnce = true; finish({ ok: false, code, reason: String(e?.message || e) }); }
      });
      // 约定时限内拿不到 id：先回 pending（名额、名字由内核占着），之后经 onSession 补登 / onFail 判失败
      const timer = setTimeout(() => finish({ ok: true, id: null, pending: true, title, project: { id: project.id, name: project.name, path: project.path } }), ackMs);
      if (timer.unref) timer.unref();
      const r = await answeredP;
      clearTimeout(timer);
      return r;
    } catch (e) { return { ok: false, code: 'start', reason: String((e && e.message) || e) }; }
  },
  async deliver(ctx, sid, text, opts = {}) {
    try {
      const g = genOf(ctx, sid);
      const running = !!(g && !g.done);
      // 空闲 = 这次会无头开一轮：成员先过额度
      if (!running) { const block = quotaReason(ctx); if (block) return { ok: false, reason: block }; }
      const src = sourceOf(text);
      const r = await deliverToCodex(ctx, sid, codexWording(String(text || '')), {
        ifBusy: opts?.ifBusy === 'queue' ? 'busy' : 'steer',
        family: opts?.family || null, from: Array.isArray(opts?.from) ? opts.from : null,
        source: src, turnOrigin: deliverOrigin(src),
      });
      if (r && r.ok) return { ok: true, how: r.how === 'inserted' ? 'inserted' : 'woke' };
      if (r && (r.busy || r.reason === 'busy')) return { ok: false, busy: true, reason: '那个 Codex 会话正在跑，这次没插进去' };
      return { ok: false, ...(r?.gone ? { gone: true } : {}), reason: r?.reason || 'Codex 没收下' };
    } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
  },
  // 停：同 /api/codex/stop（abort 这一轮；编排收尾时照常走收工回调）
  async stop(ctx, sid) {
    const g = genOf(ctx, sid);
    if (!g || g.done) return { ok: true, wasRunning: false };
    try { g.abort.abort(); return { ok: true, wasRunning: true }; }
    catch (e) { return { ok: false, wasRunning: true, reason: String((e && e.message) || e) }; }
  },
  // 不发消息改这个线程往后的模型 / 档位（12-13，约定见 src/collab/drivers.mjs）：写进侧车，在跑时另挂 gen.nextConfig（见 planConfigure 上面）
  async configure(ctx, sid, opts = {}) {
    try {
      if (!ctx?.allowCodex) return { ok: false, reason: '这个身份不能用 Codex' };
      if (!sid || !ownsThread(ctx, sid)) return { ok: false, reason: '找不到这个 Codex 会话（可能已删除）' };
      const p = planConfigure(ctx, sid, opts);
      if (p.error) return { ok: false, reason: p.error };
      if (!codexHist.updateThreadMeta(sid, ctx.codexHist, p.patch)) return { ok: false, reason: '没能记下这个 Codex 会话的设置' };
      const notes = [...p.notes];
      const g = genOf(ctx, sid);
      if (g && !g.done) {
        // 这一轮收尾时 runCodexChat 会把它实际用的写回侧车：记在 gen 上，写完再盖上
        g.nextConfig = { ...(g.nextConfig || {}), ...p.patch };
        notes.push('它正在跑：Codex 不能给跑到一半的一轮换模型 / 推理强度，这一轮按原设置跑完。');
      }
      try { busPublish(ctx.key || 'admin', { type: 'codex.config', sessionId: sid, ...p.patch }); } catch {}
      return {
        ok: true, applied: 'next',
        ...(hasKey(p.patch, 'model') ? { model: p.patch.model } : {}), ...(hasKey(p.patch, 'effort') ? { effort: p.patch.effort } : {}),
        ...(notes.length ? { note: notes.join('') } : {}),
      };
    } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
  },
};

export function _resetCodexCollabCache() { metaCache.clear(); installedMemo = { at: 0, v: false }; }
/** 测试用：Codex 装没装（null = 复原成真查）。 */
export function _setCodexInstalledForTest(v) { installedOverride = v == null ? null : !!v; installedMemo = { at: 0, v: false }; }
