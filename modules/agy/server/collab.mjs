// Antigravity 的协作驱动（读侧，见核心 src/collab/drivers.mjs）：入口 index.mjs 导出 collab: { agy: agyCollabDriver }。
//
// 在跑的轮 = gen 表里 agy:<ctx.key> 的轮（presence.mjs runView 已有 cwd / projectId / pending），另补：
//   标题（用户改过的名字 → 派活时起的标题 → agy 生成的标题；sessions 侧车表，sessionTitleOf）、最近一步（agents/agy.mjs 经 collab/step.mjs 记到 gen.collabStep）、
//   型号（gen.collabModel，取不到再看侧车表记的 config.model）、子代理 / 后台任务数（subagent-monitor.mjs 的 collabMonitors）。
// 本体说完了、子代理或后台任务还在跑的会话（监视器 bgActive、此刻没有用户轮）单独成一条，state = 'background'。
//
// 写侧（协作第 3 期 S5a，接口见核心 src/collab/drivers.mjs 文件头与落地方案 1.1–1.3、3.2）：
//   state / title / report / read / stop：gen 表 + 会话侧车表；report 在 gen 表里没有（重启后）时回落读会话历史的最后一条回答。
//   spawn：无头开一个新会话（agents/agy.mjs runAgyChat，带上内核给的 family 与 onSession），ackMs 内拿不到会话 id 就回 pending，
//          之后拿到经 onSession 补登、没开成经 onFail 告诉内核——绝不等这一轮跑完（agy 单次工具调用 180 秒硬上限）。
//   deliver：在跑先插话（inserted），插不进回 busy；ifBusy:'queue'（要排在这一轮之后）在跑时也回 busy——不排进 agy 自己的队
//            （那条队在这一轮出错 / 被停下时会整队退回用户输入框，用户会看到信封原文），由内核等这一轮收尾再送；空闲就无头开一轮（woke）。
//            插话时发的 steer 事件带 relay:true 与结构化的 source（这条是谁发来的），见 mcp/deliver.mjs。
//   轮边界：真人发话 → familyAgentTurnStart(user:true)；内核 / 后台唤醒开的轮（gen.family 有值）拿到会话 id → familyAgentTurnStart；
//          一轮收尾（含出错分支）→ familyAgentTurnEnded；「本体说完、后台在干活」可能停下了 → familyAgentSettled（内核没有这个出口时不调）。
//          钩子在本文件导入时登记到 turn-hooks.mjs。
//   state：'background' 只算「后台真的还在干活」（subagent-monitor.mjs backgroundWorking：口径同 backgroundBusy，加 10 分钟封顶）。
//   configure（12-13）：父会话改它开的这个会话之后几轮的模型 / 思考档（configure_session），见文件末尾 configureAgySession。

import path from 'node:path';
import { getLiveGens, findGenBySession, genEmit } from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { familyAgentTurnStart, familyAgentTurnEnded } from '@bridge/core/runtime/session-family.mjs';
// familyAgentSettled 是内核后加的出口：按命名空间取、可选调用，内核还没有它时不报错
import * as sessionFamily from '@bridge/core/runtime/session-family.mjs';
import { AGY_LABEL, agyGenKey, pendingOf, runView, publishAgySessions } from './presence.mjs';
import { getSessionMeta, readSessionMetaMap, loadAgySessionDetail, noteSessionMeta, sessionTitleOf, rememberSessionConfig } from './sessions.mjs';
import { loadAgySettings } from './settings.mjs';
import { extractConfigSummary } from './events.mjs';
import { retuneQueued } from './queue.mjs';
import { listProjects, authorizeProjectPath } from './projects.mjs';
import { foldAgyPath } from './paths.mjs';
import { collabMonitors, backgroundWorking } from './subagent-monitor.mjs';
import { AGY_SESSION_ID_RE } from './purge-files.mjs';
import { acpFor, acpPrimary } from './acp/index.mjs';
import { resolveByok } from './byok/index.mjs';
import { onAgyUserTurn, onAgyTurnStart, onAgyTurnEnd, onAgyPassiveEnd, onAgyBackgroundSettled } from './turn-hooks.mjs';
import { deliverToAgy, passiveGen, RELAY_NOTE, RELAY_AUTH_NOTE } from './mcp/deliver.mjs';
import { agyWording } from './mcp/wording.mjs';
import { sourceOfEnvelope } from '@bridge/core/runtime/session-family/envelopes.mjs';
import { agyNeedMeta } from './collab-step.mjs';
import { CAPABILITIES } from '@bridge/core/config/capabilities.mjs';

// 会话元数据（侧车表 sessions-meta.json）。scope = 协作内核一次汇总的记忆化作用域（presence.mjs summaryScope，可无）：
// 有就整张表只读一次、这次汇总里的各个会话都查它；没有就照旧逐个读。作用域只活在这一次汇总里，不会过期不更新。
function metaOf(ctx, sid, scope) {
  if (!sid) return null;
  try {
    if (scope instanceof Map) {
      const dir = ctx?.agyDir || '';
      const slot = `meta:${dir}`;
      let map = scope.get(slot);
      if (map === undefined) { map = dir ? readSessionMetaMap(dir) : {}; scope.set(slot, map); }
      return (map && map[String(sid)]) || null;
    }
    return getSessionMeta(ctx?.agyDir, sid);
  } catch { return null; }
}

// 眼下排在最前的那张审批卡（同 presence.mjs pendingOf 的取法）
function firstPermission(gen) {
  if (Array.isArray(gen?.pendingPermissions) && gen.pendingPermissions.length) return gen.pendingPermissions[0];
  return gen?.pendingPermission || null;
}

/** 一个 agy gen → 在跑记录（原始形状，核心 presence.mjs normRun 再规整）。mon = 该会话监视器概况（可无）。 */
export function agyCollabRun(ctx, gen, mon = null, scope = null) {
  const v = runView(gen);
  const pend = pendingOf(gen);
  const meta = metaOf(ctx, v.sessionId, scope);
  return {
    sessionId: v.sessionId,
    title: sessionTitleOf(meta),
    userText: gen.userText || '',
    cwd: v.cwd || meta?.cwd || '',
    startedAt: v.startedAt,
    state: 'running',
    // obj / tool：审批卡要批的命令或路径原文、工具名（collab-step.mjs agyNeedMeta；提问卡不带）
    need: pend ? { kind: pend.kind === 'permission' ? 'permission' : 'question', text: pend.text, ...(pend.kind === 'permission' ? agyNeedMeta(firstPermission(gen)) : {}) } : null,
    step: gen.collabStep || null,
    bg: mon?.bg || 0,
    subagents: mon?.subagents || 0,
    // 后台兜底唤醒（子代理回报把主会话叫醒）：没人发话的续接
    source: gen.backgroundWake || gen.internalWake ? 'wake' : null,
    model: gen.collabModel || meta?.config?.model || null,
  };
}

export const agyCollabDriver = {
  agent: 'agy',
  label: AGY_LABEL,
  live(ctx, scope) {
    if (!ctx?.allowAgy) return [];
    // 没给作用域（单独调）也在这一次 live 里只读一遍元数据表
    const sc = scope instanceof Map ? scope : new Map();
    const key = ctx.key || 'admin';
    const mons = new Map();
    try { for (const m of collabMonitors(key)) mons.set(m.sessionId, m); } catch {}
    const out = [];
    const seen = new Set();
    for (const g of getLiveGens(agyGenKey(key))) {
      out.push(agyCollabRun(ctx, g, g.sessionId ? mons.get(g.sessionId) : null, sc));
      if (g.sessionId) seen.add(g.sessionId);
    }
    for (const m of mons.values()) {
      if (!m.bgActive || m.activeTurn || seen.has(m.sessionId)) continue;
      const meta = metaOf(ctx, m.sessionId, sc);
      const last = findGenBySession(agyGenKey(key), m.sessionId);
      out.push({
        sessionId: m.sessionId, title: sessionTitleOf(meta), userText: last?.userText || '',
        cwd: last?.cwd || meta?.cwd || '', startedAt: m.since || 0, state: 'background', need: null, step: null,
        bg: m.bg, subagents: m.subagents, source: null, model: meta?.config?.model || null,
      });
    }
    return out;
  },
  projects(ctx) {
    if (!ctx?.allowAgy) return [];
    return listProjects(ctx.agyProjects).map((p) => ({ id: p.id, name: p.name, path: p.path }));
  },
  sessionCwd(ctx, sid, scope) {
    const g = findGenBySession(agyGenKey(ctx?.key || 'admin'), sid);
    return g?.cwd || metaOf(ctx, sid, scope)?.cwd || '';
  },
  // 写侧见下面 agyCollabWrite（文件末尾并进来：它用到的常量在后面才定义）
};

// ── 写侧 ────────────────────────────────────────────────────────────────────

const ACK_MS = 20_000;          // spawn 等会话 id 的缺省时限（内核会传 ackMs）
const READ_MS = 15_000;         // report 回落 / read 读会话历史最多等这么久（历史一般读盘，毫秒级；回落到 session/load 时要几秒）
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
const within = (p, ms) => Promise.race([Promise.resolve(p), sleep(ms).then(() => { throw new Error('读会话历史超时'); })]);

// 和 deliver.mjs 一致：agy 只开给管理员（落地方案 1.1：ctx.kind==='admin' && ctx.allowAgy !== false）
const available = (ctx) => !!ctx && ctx.kind === 'admin' && ctx.allowAgy !== false;
const liveGen = (ctx, sid) => { const g = sid ? findGenBySession(agyGenKey(ctx?.key || 'admin'), sid) : null; return g && !g.done ? g : null; };
const titleOf = (ctx, sid) => sessionTitleOf(sid ? getSessionMeta(ctx?.agyDir, sid) : null).slice(0, 120);

// 派活时起的标题记进这个会话的元数据（前端第二批 S2）：被别的会话派活开出来的 Antigravity 会话，标题不再跟着 agy 每轮自己起的名字变，
// 列表、详情、驱动的 title()、在跑表、通知标题都是「用户改的名字 > 这个标题 > agy 自己起的」（sessions.mjs sessionTitleOf / noteSessionMeta）。
// 记完说一声列表变了：会话 id 一到，agy.run 已经先发出去了，各设备的侧栏可能已经拿过一次没有这个标题的列表。出错只记日志，不影响开会话。
function noteFamilyTitle(ctx, sid, title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  if (!t || !ctx?.agyDir) return;
  try {
    noteSessionMeta(ctx.agyDir, sid, { familyTitle: t });
    publishAgySessions(ctx, { sessionId: sid, why: 'title' });
  } catch (e) { console.error('[agy] 记派活标题出错：', e?.message || e); }
}

// gen 表里这个会话最近一轮的最终回答（同步；重启后 gen 表空了就没有）
function reportFromGen(g, max) {
  const evs = Array.isArray(g?.events) ? g.events : [];
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e && (e.type === 'done' || e.type === 'interrupted') && typeof e.result === 'string' && e.result.trim()) return e.result.slice(0, max);
  }
  return '';
}
// 读会话历史（同一会话几秒内只读一次：list 一次会对同一行先同步、再异步各问一遍 report）
const HIST_TTL_MS = 3000;
const HIST_MAX = 50;
const histCache = new Map();   // key|sid → { at, p }
function historyOf(ctx, sid) {
  const k = (ctx?.key || 'admin') + '|' + sid;
  const hit = histCache.get(k);
  if (hit && Date.now() - hit.at < HIST_TTL_MS) return hit.p;
  const p = within(loadAgySessionDetail(ctx, sid), READ_MS);
  p.catch(() => {});
  histCache.delete(k);
  histCache.set(k, { at: Date.now(), p });
  while (histCache.size > HIST_MAX) histCache.delete(histCache.keys().next().value);
  return p;
}

// 信封开标签里的属性 → 结构化来源：内核的共用解析（runtime/session-family/envelopes.mjs sourceOfEnvelope，四家同一个形状）。
// 老名字留着（测试与别处在用）
export const relaySourceOf = sourceOfEnvelope;

// 项目：名字 / id / 文件夹路径（落地方案 3.2）。返回 { project, cwd } / { error }
function pickProject(ctx, want) {
  const v = String(want || '').trim();
  const list = listProjects(ctx?.agyProjects);
  const hit = list.find((p) => p.id === v) || list.find((p) => String(p.name || '').trim().toLowerCase() === v.toLowerCase())
    || (/[\\/]/.test(v) ? list.find((p) => foldAgyPath(p.path) === foldAgyPath(v)) : null);
  if (hit) return { project: { id: hit.id, name: hit.name || path.basename(hit.path), path: hit.path }, cwd: hit.path };
  if (path.isAbsolute(v)) return { project: null, cwd: v };
  return { error: `找不到 Antigravity 项目「${v.slice(0, 80)}」：填项目名、项目 id 或文件夹的绝对路径（Antigravity 分页顶栏的文件夹列表里有）` };
}

// 模型 / 思考档按 agy 报过的配置项认（进程缓存的目录；还没拿到就原样交给 agy——认不出的值它那边设置时也会跳过）
function configValues(opts, key) {
  const opt = (Array.isArray(opts) ? opts : []).find((c) => c && (c.id === key || c.category === key));
  const out = [];
  for (const item of (opt?.options || [])) {
    for (const x of (Array.isArray(item?.options) ? item.options : [item])) {
      if (x && x.value !== undefined) out.push({ value: String(x.value), name: String(x.name || '') });
    }
  }
  return out;
}
function pickValue(list, want) {
  const v = String(want || '').trim();
  if (!v) return { value: undefined };
  if (!list.length) return { value: v.slice(0, 120) };
  const low = v.toLowerCase();
  const hit = list.find((x) => x.value === v) || list.find((x) => x.value.toLowerCase() === low || x.name.toLowerCase() === low);
  return hit ? { value: hit.value } : { value: undefined, miss: v.slice(0, 60) };
}

function agyCollabWrite() {
  return {
    caps: { steer: true, stop: true, ownInbox: false, idRe: AGY_SESSION_ID_RE },
    // 约定 ①：这一家确实有这个会话、而且属于这个身份（这个身份的会话元数据里有、没被删；或正在跑）
    exists(ctx, sid) {
      try {
        if (!available(ctx) || !AGY_SESSION_ID_RE.test(String(sid || ''))) return false;
        if (liveGen(ctx, sid)) return true;
        const m = getSessionMeta(ctx?.agyDir, sid);
        return !!(m && !m.deleted);
      } catch { return false; }
    },
    available,
    // 同步、不发请求：这一轮在 gen 表里没收尾就是在跑（working）。本体已经说完、后台（子代理 / 后台任务）还在跑——后台监视挂着被动轮，
    // 或监视器说后台在跑、此刻没有主轮——是 'background'（集成修补 E1）：内核等「子会话都停下」时把它算进去，
    // 但给它送东西会无头开新一轮，所以它不是能插话的在跑轮，要照常过连续上限与同时在跑的上限（mcp/deliver.mjs passiveGen）
    state(ctx, sid) {
      try {
        const g = liveGen(ctx, sid);
        if (g && !passiveGen(ctx, sid, g)) return 'working';
        // 被动轮挂着、监视器说后台在跑，都要过「真的还在干活」这道口径与封顶（整分支审查 M1）
        if (backgroundWorking(ctx?.key || 'admin', sid)) return 'background';
        return 'idle';
      } catch { return 'idle'; }
    },
    title(ctx, sid) {
      try { return titleOf(ctx, sid); } catch { return ''; }
    },
    // gen 表里有这个会话就同步回（内核的 lastReport 只认同步的；收尾的热路径上不去读盘）；
    // gen 表里根本没有（重启后）才回落读会话历史里最后一条助手回答（异步）
    report(ctx, sid, max = 6000) {
      let g = null;
      try { g = sid ? findGenBySession(agyGenKey(ctx?.key || 'admin'), sid) : null; } catch { g = null; }
      if (g) { try { return reportFromGen(g, max); } catch { return ''; } }
      if (!available(ctx) || !AGY_SESSION_ID_RE.test(String(sid || ''))) return '';
      return historyOf(ctx, sid).then((d) => {
        const msgs = Array.isArray(d?.messages) ? d.messages : [];
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i];
          if (m && m.role === 'assistant' && String(m.text || '').trim()) return String(m.text).trim().slice(0, max);
        }
        return '';
      }, () => '');
    },
    async read(ctx, sid, { limit = 20 } = {}) {
      const n = Math.max(1, Math.min(200, Number(limit) || 20));
      let messages = [];
      let title = '';
      try {
        const d = await historyOf(ctx, sid);
        title = String(d?.title || '');
        messages = (Array.isArray(d?.messages) ? d.messages : [])
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.text || '').trim())
          .slice(-n).map((m) => ({ role: m.role, text: String(m.text).trim().slice(0, 20_000) }));
      } catch { messages = []; }
      return { title: titleOf(ctx, sid) || title, running: !!liveGen(ctx, sid), messages };
    },
    // 可选的模型与思考档（collab.agents 用）：agy 报过的配置项（进程缓存的目录），还没拿到就用静态表。
    // agy 没有按难度的档位阶梯（没有 autoTier）：auto:<档> 由内核按默认模型 + 按难度取的思考档开（collab/models.mjs）
    models(ctx) {
      let opts = [];
      try { opts = acpPrimary(ctx)?.lastCatalog?.configOptions || []; } catch { opts = []; }
      // 外接模型的速度档别名（byok/catalog.mjs）在 agy 的模型选项里，但只是同一型号换个发法：不列给别的 agent
      const ms = configValues(opts, 'model').filter((x) => !resolveByok(x.value, 'host')?.speed);
      const es = configValues(opts, 'thought_level');
      const cap = CAPABILITIES.agy || {};
      return {
        models: ms.length ? ms.map((x) => ({ id: x.value, label: x.name || x.value }))
          : (cap.models || []).map((m) => ({ id: m.id, label: m.name || m.id, ...(Array.isArray(m.efforts) && m.efforts.length ? { efforts: m.efforts } : {}) })),
        efforts: es.length ? es.map((x) => ({ id: x.value, label: x.name || x.value })) : (cap.efforts || []).map((e) => ({ id: e.id, label: e.name || e.id })),
      };
    },
    // 模型 / 档位按 agy 的口径认：认不出的丢掉、在 note 里说一声。
    // 思考档的可选集随模型变，目录里那份只是最近碰过的那个会话的模型的（12-13：给 Carbon 的目录认 xhigh 会把「换成 Hydrogen + xhigh」整个拒掉）：
    // 再并上静态表里的全部档位；目标模型到底给不给这一档，由开会话 / configure 时按那个会话自己的配置项把关
    normalize(ctx, { model, effort } = {}) {
      let opts = [];
      try { opts = acpPrimary(ctx)?.lastCatalog?.configOptions || []; } catch { opts = []; }
      const m = pickValue(configValues(opts, 'model'), model);
      const levels = configValues(opts, 'thought_level');
      const known = levels.length ? [...levels, ...((CAPABILITIES.agy || {}).efforts || []).map((x) => ({ value: String(x.id), name: String(x.name || '') }))] : levels;
      const e = pickValue(known, effort);
      const notes = [];
      if (m.miss) notes.push(`Antigravity 不认 model「${m.miss}」，按它的默认模型开。`);
      if (e.miss) notes.push(`Antigravity 不认 effort「${e.miss}」，按模型自己的思考档开。`);
      return { model: m.value, effort: e.value, ...(notes.length ? { note: notes.join('') } : {}) };
    },
    async spawn(ctx, req = {}) {
      if (!available(ctx)) return { ok: false, code: 'unavailable', reason: 'Antigravity 没开（或你的账号没有 Antigravity），开不了 Antigravity 会话' };
      let project = null;
      let dir = String(req.cwd || '');
      if (String(req.project || '').trim()) {
        const p = pickProject(ctx, req.project);
        if (p.error) return { ok: false, code: 'project', reason: p.error };
        project = p.project;
        dir = p.cwd;
      }
      let cwd;
      try { cwd = authorizeProjectPath(ctx, dir); } catch (e) { return { ok: false, code: 'project', reason: `工作目录不可用：${e?.message || e}` }; }
      const family = req.family && typeof req.family === 'object' ? req.family : { origin: { kind: 'spawn', from: [] } };
      const message = agyCollabDriver.relayText(req.text);
      let gotId = '';
      let resolveId = null;
      const idP = new Promise((r) => { resolveId = r; });
      // 一拿到 id 就交给内核（可以早于这里 resolve：内核登记父子关系是幂等的）
      const onSession = (id) => {
        if (gotId || !AGY_SESSION_ID_RE.test(String(id || ''))) return;
        gotId = String(id);
        noteFamilyTitle(ctx, gotId, req.title);
        try { req.onSession?.(gotId); } catch (e) { console.error('[agy] 会话协作补登出错：', e?.message || e); }
        resolveId(gotId);
      };
      let runP;
      try {
        const { runAgyChat } = await import('./agents/agy.mjs');
        runP = runAgyChat(null, null, {
          message, sessionId: null, cwd, projectId: project ? project.id : null,
          ...(req.model ? { model: String(req.model).slice(0, 120) } : {}),
          ...(req.effort ? { thoughtLevel: String(req.effort).slice(0, 40) } : {}),
          ctx, family, onSession,
        });
      } catch (e) { return { ok: false, code: 'start', reason: `Antigravity 没开成：${e?.message || e}` }; }
      // runAgyChat 在第一个 await 之前就登记好了这一轮（gen.family 就是这次给的那个对象）：没开成时从它的事件里取原因
      const gen = getLiveGens(agyGenKey(ctx.key || 'admin')).find((g) => g && g.family === family) || null;
      const failReason = () => {
        const evs = Array.isArray(gen?.events) ? gen.events : [];
        for (let i = evs.length - 1; i >= 0; i--) if (evs[i] && evs[i].type === 'error' && evs[i].message) return String(evs[i].message).slice(0, 300);
        return gen ? 'Antigravity 没开成会话（没拿到会话 id）' : 'Antigravity 暂时不可用';
      };
      const ended = Promise.resolve(runP).then(() => 'ended', () => 'ended');
      const ackMs = Number(req.ackMs) > 0 ? Number(req.ackMs) : ACK_MS;
      let timer = null;
      const tick = new Promise((r) => { timer = setTimeout(() => r('timeout'), ackMs); timer.unref?.(); });
      await Promise.race([idP, ended, tick]);
      clearTimeout(timer);
      const base = { title: String(req.title || ''), ...(project ? { project } : {}) };
      if (gotId) return { ok: true, id: gotId, ...base };
      if (!gen || gen.done) return { ok: false, code: 'start', reason: failReason() };
      // 时限到了还在挂载：先回 pending，之后拿到 id 经 onSession 补登（上面已接好），没开成再报 onFail
      ended.then(() => { if (!gotId) { try { req.onFail?.(failReason()); } catch {} } });
      return { ok: true, id: null, pending: true, ...base };
    },
    // 转来消息的首条：两句前缀（RELAY_NOTE + RELAY_AUTH_NOTE，前端 relay.js 认它）+ 措辞改写。spawn 与 bridge 操作 chat.send 新开会话共用（集成修补 E5）
    relayText(text) {
      return `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${agyWording(String(text || ''))}`;
    },
    // 送一段内核拼好的文本：在跑先插话、插不进回 busy（ifBusy:'queue' 时在跑直接回 busy）；空闲无头开一轮（gen.family = opts.family）
    async deliver(ctx, sid, text, opts = {}) {
      if (!available(ctx)) return { ok: false, reason: 'Antigravity 没开（或你的账号没有 Antigravity），送不到那个会话' };
      const src = relaySourceOf(text);
      try {
        return await deliverToAgy(ctx, sid, agyWording(text), {
          // 要排在这一轮之后（queue）：在跑就回 busy，不进 agy 自己的队（见文件头）
          ifBusy: opts.ifBusy === 'queue' ? 'busy' : 'steer',
          from: Array.isArray(opts.from) ? opts.from : (opts.from ? [opts.from] : []),
          family: opts.family && typeof opts.family === 'object' ? opts.family : null,
          event: { relay: true, ...(src ? { source: src } : {}) },
        });
      } catch (e) { return { ok: false, reason: String(e?.message || e) }; }
    },
    // 停：同 /api/agy/stop——在跑就停这一轮，没在跑也让 agy 取消一下这个会话（可能是后台监视挂的轮）
    async stop(ctx, sid) {
      if (!available(ctx)) return { ok: false, wasRunning: false, reason: 'Antigravity 没开' };
      const g = liveGen(ctx, sid);
      try {
        if (g) { g.abort.abort(); return { ok: true, wasRunning: true }; }
        acpFor(ctx, sid).cancelSession?.(sid);
        return { ok: true, wasRunning: false };
      } catch (e) { return { ok: false, wasRunning: !!g, reason: String(e?.message || e) }; }
    },
    configure: (ctx, sid, opts) => configureAgySession(ctx, sid, opts),
  };
}

// ── 改运行设置（父会话的 configure_session，12-13）──────────────────────────────
// 内核 session-family/control.mjs configureFor 认过写法后交过来（约定见核心 collab/drivers.mjs 文件头）：不发消息、不停这一轮，
// 让这个会话之后的轮按新的 model / thought_level 跑。opts.model / opts.effort 已按上面的 normalize 认过；
// null = 回到 Antigravity 设置里的默认模型 / 默认思考档；没给的键不改。
//   · 会话挂在 agy 进程里（空闲挂着、或正在跑）：经 ACP session/set_config_option 当场对这个会话设——和用户在 agy 页的选择器里换
//     走同一个口（acp/client.mjs setConfigOption，/api/agy/config）。ACP 没规定在跑的那一轮剩下的步骤换不换（agy 也不回报），
//     所以在跑时照实回 'next'，note 里说清；
//   · 没挂着：不为改设置去挂载（session/resume 要现起 worker，好几秒），只记下来，下一轮开跑时 runAgyChat 按它补发（applyDesiredConfig）；
//   · 两种都写进会话侧车表 meta.config（下一轮的 desiredConfig 从这里来），排着的消息一并改（queue.mjs retuneQueued）。
// 只换模型时：原来的思考档新模型还提供就设回去（agy 换模型会把思考档重置成那一组的默认档；同前端 setAgySpeed）。
// 开着这个会话的设备：在跑 → 往这一轮的流里补一帧 config（前端 syncConfigFromSnapshot，选择器跟上）；
// 空闲 → 总线 agy.bg_update（why:'config'），开着它的那一页静默对账（会话详情的指纹含侧车表，取回来的就是新设置）。
// agy 没有专门的「会话设置变了」总线事件（用户在选择器里换也不广播），这里借后台收尾的那个对账口。
async function configureAgySession(ctx, sid, opts = {}) {
  if (!available(ctx)) return { ok: false, reason: 'Antigravity 没开（或你的账号没有 Antigravity），改不了那个会话' };
  const id = String(sid || '');
  if (!AGY_SESSION_ID_RE.test(id)) return { ok: false, reason: '不是 Antigravity 的会话 id' };
  const wantModel = opts.model !== undefined;
  const wantEffort = opts.effort !== undefined;
  const settings = loadAgySettings(ctx.agyDir);
  const model = wantModel ? String(opts.model || settings.defaultModel || '').trim().slice(0, 120) : '';
  const thought = wantEffort ? String(opts.effort || settings.defaultThoughtLevel || '').trim().slice(0, 40) : '';
  if (!model && !thought) return { ok: false, reason: '没有要改的：给 model 或 effort 至少一项。' };
  const meta = getSessionMeta(ctx.agyDir, id);
  if (meta?.deleted) return { ok: false, reason: '这个 Antigravity 会话已经删除' };
  const g = liveGen(ctx, id);
  let client = null;
  try { client = acpFor(ctx, id); } catch { client = null; }
  const mounted = client?.getMountedSnapshot?.(id) || null;
  if (!meta && !g && !mounted) return { ok: false, reason: '找不到这个 Antigravity 会话（可能已删除）' };

  const notes = [];
  if (wantModel && !opts.model) notes.push(`model 回到默认：Antigravity 设置里的默认模型 ${model}。`);
  if (wantEffort && !opts.effort) notes.push(`effort 回到默认：Antigravity 设置里的默认思考档 ${thought}。`);
  let final = { model: model || null, thoughtLevel: thought || null };
  let liveOpts = null;
  if (mounted) {
    try {
      const before = extractConfigSummary(mounted.configOptions || [], mounted.modes, mounted.models);
      let res = null;
      if (model && model !== before.model) res = await client.setConfigOption(id, 'model', model);
      const cur = () => res?.configOptions || client.getMountedSnapshot?.(id)?.configOptions || mounted.configOptions || [];
      // 要设的思考档：给了就用给的；只换了模型就设回原来的
      const keep = thought || (model ? before.thoughtLevel || '' : '');
      if (keep) {
        const offered = configValues(cur(), 'thought_level').map((x) => x.value);
        const now = extractConfigSummary(cur()).thoughtLevel || '';
        const which = model || before.model || '';
        if (!offered.length) {
          if (thought) notes.push(`模型 ${which} 没有思考档，effort 没有设。`);
        } else if (!offered.includes(keep)) {
          notes.push(thought ? `模型 ${which} 不提供思考档「${keep}」，按它眼下的「${now}」。` : `新模型不提供原来的思考档「${keep}」，按它的「${now}」。`);
        } else if (now !== keep) {
          // 模型已经换上了：思考档设不上只照实说，不把整次说成没改
          try { res = await client.setConfigOption(id, 'thought_level', keep); }
          catch (e) { if (!res) throw e; notes.push(`思考档「${keep}」没设上（${String(e?.message || e).slice(0, 120)}），按它眼下的「${now}」。`); }
        }
      }
      liveOpts = cur();
      const s = extractConfigSummary(liveOpts);
      final = { model: s.model || final.model, thoughtLevel: s.thoughtLevel || null };
    } catch (e) {
      return { ok: false, reason: `Antigravity 没接受这次设置：${String(e?.message || e).slice(0, 200)}` };
    }
  } else if (client?.knownSessions?.has?.(id)) {
    // 这个进程认得它（挂过、被收起了）：下次挂载时补发的那份也换成新的
    try { client.rememberSession(id, { desiredConfig: { ...(model ? { model } : {}), ...(thought ? { thought_level: thought } : {}) } }); } catch {}
  }

  // 下一轮的 desiredConfig 从侧车表来：写进去（没设上的思考档不写）
  try {
    rememberSessionConfig(ctx.agyDir, id, {
      ...(final.model ? { model: final.model } : {}),
      ...(final.thoughtLevel ? { thought_level: final.thoughtLevel } : {}),
    });
  } catch (e) { return { ok: false, reason: `记不下这个会话的设置：${e?.message || e}` }; }
  try {
    retuneQueued(agyGenKey(ctx.key || 'admin'), id, {
      ...(model && final.model ? { model: final.model } : {}),
      ...(thought && final.thoughtLevel ? { thoughtLevel: final.thoughtLevel } : {}),
    });
  } catch {}

  // 开着这个会话的设备跟上
  if (g) {
    if (final.model) g.collabModel = final.model;
    if (liveOpts) {
      try { genEmit(g, { type: 'config', sessionId: id, configOptions: liveOpts, model: final.model, thoughtLevel: final.thoughtLevel }); } catch {}
      notes.push('它正在跑：新设置已经交给 Antigravity，这一轮余下的步骤换不换由 Antigravity 决定，下一轮一定按新的跑。');
    } else {
      notes.push('它这一轮正在开跑（会话还在挂载）：这一轮按开跑时的设置，下一轮按新的跑。');
    }
  } else {
    try { busPublish(ctx.key, { type: 'agy.bg_update', sessionId: id, why: 'config' }); } catch {}
  }
  return {
    ok: true,
    applied: 'next',
    ...(wantModel ? { model: final.model } : {}),
    // 只换了模型、会话挂着：新模型落到的思考档也报回去（agy 换模型会动它）
    ...(wantEffort || (wantModel && mounted && final.thoughtLevel) ? { effort: final.thoughtLevel } : {}),
    ...(notes.length ? { note: notes.join('') } : {}),
  };
}

Object.assign(agyCollabDriver, agyCollabWrite());

// ── 轮边界（替换原来登记在 registerFamilyAgent 垫片上的两个钩子）────────────────
// agy 一轮的结局 → 内核的口径
const STATUS = { completed: 'done', interrupted: 'stopped', failed: 'failed', timed_out: 'failed' };
onAgyUserTurn((ctx, sid) => familyAgentTurnStart(ctx, 'agy', sid, { user: true }));
// 不是真人发起的轮（内核开的 / 后台唤醒）：开工时告诉内核（父会话那边收件箱自己管的那家要知道「它开工了」）
onAgyTurnStart((ctx, gen) => { if (gen?.family) familyAgentTurnStart(ctx, 'agy', gen.sessionId, { user: false }); });
onAgyTurnEnd((ctx, gen, info = {}) => {
  familyAgentTurnEnded(ctx, 'agy', gen, { status: STATUS[info?.status] || 'done', text: String(info?.text || '') });
});
// 后台监视挂的被动轮收尾：它是 agy 自己接着干的那一段，按自动续跑交给内核（内核接上这个会话上一轮内核挂的 family，见 familyAgentTurnEnded）
onAgyPassiveEnd((ctx, gen, info = {}) => {
  familyAgentTurnEnded(ctx, 'agy', { ...gen, family: gen?.family || { origin: { kind: 'auto' } } }, { status: STATUS[info?.status] || 'done', text: String(info?.text || '') });
});

// 「本体说完、后台在干活」可能停下了（subagent-monitor.mjs：后台真停了、被动轮收尾、监视器撤了、到了封顶）：
// 告诉内核一声，让等它的那方（等「子会话都停下」的父会话）重新判一次。不产生汇报；内核没有这个出口时什么都不做
let settledImpl = null;
/** 测试用：换掉内核的 familyAgentSettled（null = 复原）。 */
export function _setSettledForTest(fn) { settledImpl = typeof fn === 'function' ? fn : null; }
onAgyBackgroundSettled((ctx, sid) => {
  try {
    const fn = settledImpl || (typeof sessionFamily.familyAgentSettled === 'function' ? sessionFamily.familyAgentSettled : null);
    if (fn) fn(ctx, 'agy', sid);
  } catch {}
});
