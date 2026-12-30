// Codex 的协作驱动（见核心 src/collab/drivers.mjs）：入口 index.mjs 导出 collab: { codex: { ...codexCollabDriver, ops } }。
//
// 读侧：在跑的轮 = gen 表里 codex:<ctx.key> 的轮。gen 上已有 cwd（项目目录，codex.mjs / adopt.mjs 开轮时挂上）、projectId；
// 另补：最近一步（agents/codex/stream.mjs 经 collab/step.mjs 记到 gen.collabStep）、型号（gen.collabModel）、
// 标题（会话侧车 codex-history/<id>.json 的 title，按会话缓存）、等人的卡（sessionQuestions 里本人的、Codex 登记的）。
//
// 写侧：state / title / report / read / spawn / deliver / stop / normalize / available，caps.steer / stop。
//   · spawn：项目按 Codex 项目表认 id / 名字 / 路径（没给就开在发起方的目录，没有那个项目就建一个），无头跑第一轮
//     （runCodexChat，gen.family = req.family）。新线程的 id 要等 thread/start：拿到就 onSession；ackMs 内拿不到回 pending，
//     之后照样 onSession 补登；一直没拿到（开跑失败）就 onFail。
//   · deliver：在跑插话（成功 = inserted，from 并进 gen.familyTouched、calls 并进 gen.familyCalls）；插不进回 busy；
//     ifBusy:'queue' 在跑时一律回 busy（不插话，也不用 Codex 自己的排队——那种续跑由 bridge 认领，带不上 family）：
//     内核把条目留在收件箱，这一轮收尾时（familyAgentTurnEnded → scheduleWake）再无头开一轮送进去，等于「排在这一轮之后」。
//     空闲就无头开一轮（gen.family = opts.family）= woke。
//   · 轮边界：tools/groups/sessions.mjs 登记的开工 / 收工 / 认出真人发话三个钩子，调内核的 familyAgentTurnStart / familyAgentTurnEnded。
// 管会话（内核 runtime/session-family/manage.mjs 调）：settings / configure / actions / pending / apiHint 的实现在 collab/manage.mjs。

import { chatWorkspace, PROJECTLESS } from './projectless.mjs';
import path from 'node:path';
import { getLiveGens, findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { ID_RE as UUID_RE } from '@bridge/core/jsonfile.mjs';
import { CODEX_MODELS, CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { billingUser, quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { noteTurnStart } from '@bridge/core/users.mjs';
import { labelOf } from '@bridge/core/collab/drivers.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { listProjects, getProject, createProject, authorizeProjectPath } from './codex-projects.mjs';
import * as codexHist from './codex-history.mjs';
import { ownsThread, threadTraces } from './ownership.mjs';
import { codexInstalled } from './runtime/binary.mjs';
import { knownModel, mergedModels } from './models/catalog.mjs';
import { resolveHubModel } from './hub/provider.mjs';
import { deliverToCodex, runHeadless, RELAY_NOTE, sourceOf } from './tools/deliver.mjs';
import { codexWording } from './tools/wording.mjs';
import { codexAutoTier } from './dispatch.mjs';
import { cardNeedOf } from './approvals/need-meta.mjs';
import { paysSelfAt } from './member/place.mjs';
import { codexSettings, configureCodex, codexActions, codexPending, codexUserOnlyPending, CODEX_API_HINT } from './collab/manage.mjs';

// 改线程设置的规划（会话管理与老调用点、测试共用）在 collab/manage.mjs
export { planConfigure } from './collab/manage.mjs';
// 标题与项目的侧车缓存在 collab/thread-meta.mjs（工具组也要，放这里会成环）
import { threadMeta, codexTitleOf, _resetThreadMetaCache } from './collab/thread-meta.mjs';
export { codexTitleOf };

function needOf(key, sid) {
  if (!sid) return null;
  const mine = sessionQuestions.list(sid).filter((e) => e && (e.ownerKey ? e.ownerKey === key : key === 'admin'));
  const e = mine[0];   // 同时挂着几张：取最早一张，处理掉再轮到下一张
  if (!e) return null;
  const q = Array.isArray(e.questions) ? e.questions[0] || {} : {};
  // obj / tool：卡片登记时记下的命令或路径原文、工具名（approvals/need-meta.mjs；只带有值的）
  return { kind: e.kind === 'permission' ? 'permission' : 'question', text: String(q.question || q.header || ''), ...(cardNeedOf(e) || {}), ...(e.userOnly ? { userOnly: true } : {}), ...(e.qid ? { id: String(e.qid) } : {}) };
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

// 成员：无头开的轮同样过额度这道闸（同 /api/chat 与会话操作的 admitRun）。reason = 被挡的原因；billed = 花的是服主的、已经记了一轮。
// sid = 接在哪个会话上，model = 新会话点名的型号
function admit(ctx, { sid = null, model = null } = {}) {
  try {
    const billTo = paysSelfAt(ctx, sid, model) ? '' : billingUser(ctx);
    if (!billTo) return { billed: false };
    const block = quotaBlock(billTo);
    if (block) return { reason: block.message || block.title || '额度用完了' };
    try { noteTurnStart(billTo); } catch {}
    return { billed: true };
  } catch { return { billed: false }; }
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
function knownEfforts(ctx) {
  const s = new Set(EFFORTS);
  try { for (const m of mergedModels(ctx) || []) for (const e of m.supportedReasoningEfforts || []) if (e?.effort) s.add(e.effort); } catch {}
  return s;
}
const titleCase = (id) => String(id).replace(/(^|[_-])([a-z])/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
// 模型：静态表、任一号拉到的目录、这个身份能用的模型中心模型（<服务>/<模型>）
function modelOk(ctx, m) {
  if (CODEX_MODELS.has(m)) return true;
  try { if (knownModel(m, ctx)) return true; } catch {}
  try { return m.includes('/') && !!resolveHubModel(m, ctx); } catch { return false; }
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

// 转来消息的首条：RELAY_NOTE + 措辞改写。spawn 与 bridge 操作 chat.send 新开会话共用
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
    const meta = threadMeta(ctx?.codexHist, sid);
    const pid = meta?.projectId;
    if (pid === PROJECTLESS) {
      try { return chatWorkspace(ctx, meta).path; } catch { return ''; }
    }
    if (!pid || !ctx?.codexProjects) return '';
    try { return getProject(ctx.codexProjects, pid)?.path || ''; } catch { return ''; }
  },

  // —— 写侧 ——
  caps: { steer: true, stop: true, ownInbox: false, idRe: UUID_RE },
  relayText,
  // 约定 ①：这一家确实有这个线程、而且属于这个身份（ownership.mjs ownsThread：本地有这个线程、台账记的主人是他）
  exists(ctx, sid) {
    try { return ownsThread(ctx, sid); } catch { return false; }
  },
  traces: (ctx, sid) => threadTraces(ctx, sid),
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
  models(ctx) {
    let list = null;
    try { list = mergedModels(ctx); } catch { list = null; }
    const models = list
      ? list.map((m) => ({ id: m.model, label: m.displayName || m.model, efforts: m.supportedReasoningEfforts.map((e) => e.effort), ...(m.isDefault ? { default: true } : {}) }))
      : (CAPABILITIES.codex.models || []).map((m) => ({ id: m.id, label: m.name || m.id, efforts: m.efforts || [], ...(m.id === CAPABILITIES.codex.defaults?.model ? { default: true } : {}) }));
    const efforts = (CAPABILITIES.codex.efforts || []).map((e) => ({ id: e.id, label: e.name || e.id }));
    for (const id of knownEfforts(ctx)) if (!EFFORTS.has(id)) efforts.push({ id, label: titleCase(id) });
    return { models, efforts };
  },
  // auto:<档>：子智能体调用策略的「发起新会话」范围开着才有落点，没开由内核按默认模型 + 按难度取的档位开（collab/models.mjs）
  autoTier: codexAutoTier,
  // 模型 / 档位按 Codex 的口径认：认不出的丢掉（编排再按所选号的目录夹紧一次），在 note 里说一句
  normalize(ctx, { model, effort } = {}) {
    const out = {};
    const notes = [];
    const m = typeof model === 'string' ? model.trim() : '';
    if (m) { if (m.length <= 300 && modelOk(ctx, m)) out.model = m; else notes.push(`model「${clip(m, 80)}」不是 Codex 认的模型，按默认模型开`); }
    const e = typeof effort === 'string' ? effort.trim() : '';
    const efforts = knownEfforts(ctx);
    if (e) { if (efforts.has(e)) out.effort = e; else notes.push(`effort「${clip(e, 40)}」不是 Codex 的档位（${[...efforts].join(' / ')}），按默认档位开`); }
    return { ...out, ...(notes.length ? { note: notes.join('；') + '。' } : {}) };
  },
  async spawn(ctx, req = {}) {
    try {
      const pr = spawnProject(ctx, req.project, req.cwd);
      if (pr.error) return { ok: false, code: pr.code || 'project', reason: pr.error };
      const { reason: block, billed } = admit(ctx, { model: req.model || null });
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
        family: req.family || null, titleHint: title || undefined, billed,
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
        failOnce(err ? String(err.message || 'Codex 启动失败') : 'Codex 启动失败（并发 Codex 任务可能已达上限）');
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
      const pass = running ? {} : admit(ctx, { sid });
      if (pass.reason) return { ok: false, reason: pass.reason };
      const src = sourceOf(text);
      const r = await deliverToCodex(ctx, sid, codexWording(String(text || '')), {
        ifBusy: opts?.ifBusy === 'queue' ? 'busy' : 'steer',
        family: opts?.family || null, from: Array.isArray(opts?.from) ? opts.from : null,
        source: src, turnOrigin: deliverOrigin(src), billed: pass.billed === true,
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
  // —— 管会话（约定见 src/collab/drivers.mjs；实现在 collab/manage.mjs）——
  // 设置记在会话侧车，下一轮生效（在跑时另挂 gen.nextConfig）；account = 迁号，只能空闲时改
  settings: codexSettings,
  configure: configureCodex,
  actions: codexActions,
  pending: codexPending,
  userOnlyPending: codexUserOnlyPending,
  apiHint: CODEX_API_HINT,
};

export function _resetCodexCollabCache() { _resetThreadMetaCache(); installedMemo = { at: 0, v: false }; }
/** 测试用：Codex 装没装（null = 复原成真查）。 */
export function _setCodexInstalledForTest(v) { installedOverride = v == null ? null : !!v; installedMemo = { at: 0, v: false }; }
