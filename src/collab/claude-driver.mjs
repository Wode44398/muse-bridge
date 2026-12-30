// Claude 的协作驱动（核心自带）。导入即登记。
// 写侧：state / title / report / read / stop（与 caps）纯委托；spawn / deliver 委托 session-family 的 claudeStartFor / claudeDeliverText；
// 管会话的 settings / configure / actions / pending 在 ./claude-manage.mjs。
//
// 在跑的轮 = 核心 gen 表里这个身份（ctx.key）的轮。gen 上为在跑表多记了几样（agents/claude/turn-ledger.mjs 的 newGen）：
//   collabCwd   这一轮的工作目录（开轮时的 ctx.cwd，项目 / worktree 已覆写好）
//   collabProbe () => { held, model, bgTasks, cutShells }：本体是不是已经说完、在等后台任务（悬停）、所用型号、后台任务电平
//   collabStep  最近一步（collab/step.mjs recordStep，frames.mjs 生成工具摘要 / 思考中 / 生成回复的地方记；工具那一步带 act / obj）
// 等人的卡取自 sessionQuestions（只看本人的）与跨会话消息扣留（session-peers.mjs）；标题走会话消息通知已解析好的那份，
// 没有（本次开机以后没开跑过，比如被跨会话消息扣着、一直停放着的会话）就回退到现有标题链（session-family.mjs sessionTitleOf），
// 见下面的 titleFor。

import { existsSync, statSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getLiveGens, findGenBySession } from '../runtime/gen.mjs';
import { sessionQuestions } from '../runtime/questions.mjs';
import { peerHoldSessions, peerHoldsOf } from '../runtime/session-peers.mjs';
import { noticeTitle } from '../runtime/notices.mjs';
import { netWaiting } from '../runtime/net-resume.mjs';
import { inBackground } from '../runtime/background-session.mjs';
import { autoResumeWaiting } from '../runtime/auto-resume.mjs';
import { listProjects, locateSessionPaths, identityCtx } from '../claude-projects.mjs';
import { projectsBase } from '../runtime/paths.mjs';
import { ID_RE } from '../jsonfile.mjs';
import { CLAUDE_MODELS, CLAUDE_EFFORTS, ULTRACODE, CAPABILITIES } from '../config/capabilities.mjs';
import { isCustomModelId, isMemberOwner, customOwner, customModelId, customModelsView, listProviders } from '../runtime/claude-providers.mjs';
import { tierOf, resolveAutoFor, claudeAutoPick } from './models.mjs';
import { registerCollabDriver } from './drivers.mjs';
import { pokeCollab } from './step.mjs';
import { userOnlyPending } from '../runtime/claude-pending.mjs';
import { claudeSettings, claudeConfigureAll, claudeActions, claudePendingList, CLAUDE_API_HINT } from './claude-manage.mjs';

// ── 标题回退 ────────────────────────────────────────────────────────────
// 推送路径每秒可能走一次，这里只查内存：缓存里没有 / 过期了就在旁路异步解析一次（走标题链，要读盘），这次先回 ''，
// 解析出非空且和上次不同的标题时说一声在跑表变了。按会话缓存，有上限（TITLE_MAX 条）、会失效（TITLE_TTL_MS），
// 同一会话同时只解析一次。通知那份（开跑时解析好的）始终优先。
const TITLE_TTL_MS = 60_000;
const TITLE_MAX = 300;
const titleCache = new Map();   // `${key}\n${sid}` → { at, title, pending }
let titleResolver = null;       // (ctx, sid) => Promise<string>
async function resolveTitle(ctx, sid) {
  if (!titleResolver) titleResolver = (await import('../runtime/session-family.mjs')).sessionTitleOf;
  return titleResolver(ctx, sid);
}
// 最近一轮的最终回答：委托 session-family 的 lastReport（读 transcript 末尾）。按需加载，免得读侧测试也拖进会话协作那一大串
let reportImpl = null;   // (ctx, sid, max) => string
async function lastReportOf(ctx, sid, max) {
  if (!reportImpl) reportImpl = (await import('../runtime/session-family.mjs')).lastReport;
  return reportImpl(ctx, sid, max);
}
// 写侧的 spawn / deliver 委托 session-family（按需加载，理由同上）
const familyMod = () => import('../runtime/session-family.mjs');
/** 测试用：换掉 report 的实现（null = 复原）。 */
export function _setReportImpl(fn) { reportImpl = typeof fn === 'function' ? fn : null; }

/** 测试用：换掉标题链（null = 复原），并清空缓存。 */
export function _setTitleResolver(fn) { titleResolver = typeof fn === 'function' ? fn : null; titleCache.clear(); }

// settled = 要侧栏上那个标题（改过的、自动生成的）：通知那份是开跑时记下的，新会话第一轮还没有标题，记的是首句原文。
export function titleFor(ctx, sid, { settled = false } = {}) {
  const key = ctx && ctx.key;
  if (!key || !sid) return '';
  const known = noticeTitle(key, sid);
  if (known && !settled) return known;
  try {
    if (ctx.snap) return '';
    const k = `${key}\n${sid}`;
    const c = titleCache.get(k);
    if (c && (c.pending || Date.now() - c.at < TITLE_TTL_MS)) return c.title || known;
    const slot = c || { at: 0, title: '', pending: false };
    slot.pending = true;
    titleCache.delete(k);
    titleCache.set(k, slot);
    while (titleCache.size > TITLE_MAX) titleCache.delete(titleCache.keys().next().value);
    Promise.resolve().then(() => resolveTitle(ctx, sid)).then((v) => {
      const t = String(v || '').trim();
      const changed = !!t && t !== slot.title;
      slot.title = t;
      if (changed) pokeCollab(key);
    }, () => {}).finally(() => { slot.at = Date.now(); slot.pending = false; });
    return slot.title || known;
  } catch { return known || ''; }
}

// 会话最近 limit 条用户 / 助手的正文（只读 transcript 末尾 1MB；侧链、只有工具结果的用户消息、没正文的跳过）
function transcriptTail(ctx, sid, limit) {
  const p = locateSessionPaths(ctx.claudeProjects, identityCtx(ctx), sid);
  if (!p) return null;
  const size = statSync(p.file).size;
  const len = Math.min(size, 1024 * 1024);
  const fd = openSync(p.file, 'r');
  const buf = Buffer.alloc(len);
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  const out = [];
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i];
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta) continue;
    const c = o.message && o.message.content;
    const text = typeof c === 'string' ? c
      : (Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');
    if (!String(text).trim()) continue;
    out.unshift({ role: o.type, text: String(text).trim().slice(0, 20_000) });
  }
  return out;
}

const NEED_OF = { question: 'question', refusal: 'question', offer: 'offer', permission: 'permission', plan: 'plan' };
const AGENTISH = new Set(['local_agent', 'remote_agent', 'in_process_teammate', 'local_workflow']);
const visibleTo = (e, key) => (e && e.ownerKey ? e.ownerKey === key : key === 'admin');

function needOf(key, sid) {
  if (!sid) return null;
  const mine = sessionQuestions.list(sid).filter((e) => visibleTo(e, key) && (!e.agent || e.agent === 'claude'));
  // 同时挂着几张：取最早一张要用户处理才能往下走的，处理掉再轮到下一张；新会话建议不拦住那一轮，只在没有别的卡时才算
  const e = mine.find((x) => x.kind !== 'offer') || mine[mine.length - 1];
  if (e) {
    const q = Array.isArray(e.questions) ? e.questions[0] || {} : {};
    // S3：登记卡片时记下的工具名与命令 / 路径原文（runtime/permissions.mjs needExtra）；没有就不带
    return {
      kind: NEED_OF[e.kind] || 'question', text: String(q.question || q.header || ''),
      ...(e.obj ? { obj: String(e.obj) } : {}), ...(e.tool ? { tool: String(e.tool) } : {}),
      ...(e.userOnly ? { userOnly: true } : {}), ...(e.qid ? { id: String(e.qid) } : {}),
    };
  }
  const held = peerHoldsOf(key, sid);
  if (held.length) {
    const last = held[held.length - 1] || {};
    // 只进在跑表 / 界面（主页通览「待批准」后面那一句），措辞中性
    return { kind: 'peer', text: held.length > 1 ? `${held.length} 条跨会话消息待确认` : `来自「${last.name || '另一个会话'}」的消息待确认` };
  }
  return null;
}

function sourceOf(g) {
  if (g.source === 'capsule') return 'capsule';
  const k = g.family && g.family.origin && g.family.origin.kind;
  if (k === 'routine') return 'routine';
  if (k === 'inbox' || k === 'task-notification' || k === 'idle-compact' || g.autoTurn) return 'wake';
  return null;
}

function probeOf(g) {
  try { return typeof g.collabProbe === 'function' ? g.collabProbe() || {} : {}; } catch { return {}; }
}

/** 一个 Claude gen → 在跑记录（原始形状，presence.mjs normRun 再规整）。 */
export function claudeRunView(key, g, ctx = null) {
  const p = probeOf(g);
  const cut = p.cutShells instanceof Set ? p.cutShells : new Set();
  const live = (Array.isArray(p.bgTasks) ? p.bgTasks : []).filter((t) => t && t.task_id && !t.ambient && !cut.has(t.task_id));
  const subagents = live.filter((t) => AGENTISH.has(t.task_type)).length;
  const sid = g.sessionId || null;
  return {
    sessionId: sid,
    title: sid ? (ctx ? titleFor(ctx, sid) : noticeTitle(key, sid)) : '',
    userText: g.userText || '',
    cwd: g.collabCwd || '',
    startedAt: g.startedAt || 0,
    state: p.held ? 'background' : 'running',
    ...(p.held && g.bgWait ? { bgSince: g.bgWait.since, bgStalled: g.bgWait.stalled } : {}),
    need: needOf(key, sid),
    step: g.collabStep || null,
    bg: live.length - subagents,
    subagents,
    source: sourceOf(g),
    model: p.model || null,
  };
}

export const claudeDriver = {
  agent: 'claude',
  label: 'Claude',
  live(ctx) {
    const key = ctx.key;
    const out = [];
    const seen = new Set();
    for (const g of getLiveGens(key)) {
      out.push(claudeRunView(key, g, ctx));
      if (g.sessionId) seen.add(g.sessionId);
    }
    // 跨会话消息扣着等你确认、CLI 却停放着（不在跑）的会话：也是「在等你」
    for (const sid of peerHoldSessions(key)) {
      if (seen.has(sid)) continue;
      const g = findGenBySession(key, sid);
      const held = peerHoldsOf(key, sid);
      out.push({
        sessionId: sid, title: titleFor(ctx, sid), userText: g ? g.userText || '' : '', cwd: g ? g.collabCwd || '' : '',
        startedAt: Number(held[held.length - 1]?.at) || 0, state: 'needs-you', need: needOf(key, sid), step: null, bg: 0, subagents: 0, source: null, model: null,
      });
    }
    return out;
  },
  // 项目表（含临时对话桶，标 temp）。这个身份还没有项目文件就不建——总览不该替人开出默认项目
  projects(ctx) {
    if (!ctx.claudeProjects || !existsSync(ctx.claudeProjects)) return [];
    return listProjects(ctx.claudeProjects, ctx).map((p) => ({ id: p.id, name: p.name, path: p.path, ...(p.quick ? { temp: true } : {}) }));
  },
  // 「最近结局」归工作空间：收尾的轮在 gen 表里长保留（同会话下一轮开跑才替换）
  sessionCwd(ctx, sid) {
    const g = findGenBySession(ctx.key, sid);
    return g ? g.collabCwd || '' : '';
  },

  // —— 写侧 ——
  caps: { steer: true, stop: true, ownInbox: false, idRe: ID_RE },
  // 约定 ①：这一家确实有这个会话、而且属于这个身份（gen 表里有，或本账号能找到它的会话文件）。同步
  exists(ctx, sid) {
    try {
      if (!ctx || !ID_RE.test(String(sid || ''))) return false;
      if (findGenBySession(ctx.key, sid)) return true;
      return !!(ctx.claudeProjects && existsSync(ctx.claudeProjects) && locateSessionPaths(ctx.claudeProjects, identityCtx(ctx), sid));
    } catch { return false; }
  },
  // 按项目找不到、对话记录却还在盘上：项目被移除、项目表读坏或读坏后被重写、临时对话进了回收站。目录读不了就抛（没有结论）
  traces(ctx, sid) {
    if (!ID_RE.test(String(sid || ''))) return false;
    const base = projectsBase(ctx.configDir);
    return readdirSync(base).some((d) => existsSync(path.join(base, d, `${sid}.jsonl`)));
  },
  // 可选的模型与档位（collab.agents 用）：官方清单 + 这个身份能用的自定义服务（自己的 + 管理员共享的）里开着的对话模型
  models(ctx) {
    const models = CAPABILITIES.claude.models.map((m) => ({ id: m.id, label: m.name, ...(m.id === CAPABILITIES.claude.defaults.model ? { default: true } : {}) }));
    try {
      const owner = customOwner(ctx);
      // 成员的和他的模型菜单同一份：自己模型中心里的也在，停用了的、并进模型中心的原件不在
      if (owner && isMemberOwner(owner)) for (const x of customModelsView(owner)) { if (!x.hidden) models.push({ id: x.id, label: `${x.name}（${x.providerName}）` }); }
      else if (owner) {
        for (const p of listProviders(owner)) {
          if (!p || p.enabled === false) continue;
          for (const x of p.models || []) {
            if (x && x.id && (x.enabled === undefined || x.enabled) && (x.kind === undefined || x.kind === 'chat')) models.push({ id: customModelId(p.id, x.id), label: `${x.label || x.id}（${p.name || p.id}）` });
          }
        }
      }
    } catch {}
    return { models, efforts: CAPABILITIES.claude.efforts.map((e) => ({ id: e.id, label: e.name })) };
  },
  // auto:<档> 的阶梯：Claude 的子 agent 调用策略（「发起新会话」范围开着才有）
  autoTier(ctx, tier) { return claudeAutoPick(ctx, 'auto:' + tier); },
  // 模型 / 档位按 Claude 的口径认：模型 = Claude 的模型清单或自定义模型（模型中心 / 自建服务的前缀写法），
  // 档位 = Claude 的推理档（不含 ultracode——它是开关，不是档位）。认不出的丢掉，在 note 里说一声。同步、只查内存。
  // model 写 auto:<档> 先按 Claude 的调用策略（「发起新会话」范围）落到具体模型与档位；范围没开 → 默认模型、思考档按难度取（collab/models.mjs）
  normalize(ctx, { model, effort } = {}) {
    const notes = [];
    let picked = false;   // 阶梯落的档位（自定义模型自己档位表里的也算）claudeAutoPick 已经认过
    if (tierOf(model)) {
      const a = resolveAutoFor(ctx, 'claude', { model, effort }, claudeDriver);
      picked = a.auto?.mode === 'ladder' && a.effort !== undefined && a.effort !== effort;
      model = a.model; effort = a.effort;
      if (a.note) notes.push(a.note);
    }
    const m = typeof model === 'string' && model && (CLAUDE_MODELS.has(model) || isCustomModelId(model)) ? model : undefined;
    const e = typeof effort === 'string' && effort && effort !== ULTRACODE && (CLAUDE_EFFORTS.has(effort) || picked) ? effort : undefined;
    if (model && !m) notes.push(`Claude 不认 model「${String(model).slice(0, 60)}」，按默认模型开。`);
    if (effort && !e) notes.push(`Claude 不认 effort「${String(effort).slice(0, 60)}」，按默认档位开。`);
    return { model: m, effort: e, ...(notes.length ? { note: notes.join('') } : {}) };
  },
  // —— 管会话（collab/claude-manage.mjs；内核 runtime/session-family/manage.mjs）——
  settings(ctx, sid) { return claudeSettings(ctx, sid, claudeDriver.models(ctx).models || []); },
  configure(ctx, sid, patch = {}) { return claudeConfigureAll(ctx, sid, patch); },
  actions: claudeActions,
  pending(ctx, sid) { return claudePendingList(ctx, sid); },
  userOnlyPending(ctx, sid) { return userOnlyPending(ctx, sid); },
  apiHint: CLAUDE_API_HINT,
  // 同步、不发请求：这一轮在 gen 表里没收尾就是在跑（同 session-family stateOf 的 Claude 分支）
  state(ctx, sid) {
    try { const g = sid ? findGenBySession(ctx?.key, sid) : null; return g && !g.done ? (g.bgWait && probeOf(g).held ? 'background' : 'working') : 'idle'; } catch { return 'idle'; }
  },
  waitInfo(ctx, sid) {
    const g = findGenBySession(ctx.key, sid), w = g?.bgWait;
    if (!w || !w.canRelease() || needOf(ctx.key, sid)) return null;
    return { group: w.group, waitId: w.id, count: w.count, since: w.since, lastProgressAt: w.lastAt, stalled: w.stalled };
  },
  // 结束不了等待时说清是哪一种（collab.release_wait 的报错用）
  waitBlock(ctx, sid, group, waitId) {
    const g = findGenBySession(ctx.key, sid);
    if (!g || g.done) return '它这一轮已经结束，没有在等的后台任务';
    if (needOf(ctx.key, sid)) return '它有提问或审批在等人处理';
    const w = g.bgWait;
    if (!w) return '它没有在干等：正在处理后台结果或刚收到的消息';
    if (w.group !== group) return '这次等待属于另一个工作组';
    if (w.id !== waitId) return `等待号已经换了（后台任务有过新进展），现在是 ${w.id}；重新核实后用新的`;
    return w.canRelease() ? '状态刚刚变化，请重试' : '它刚收到新消息或后台通知，马上要开始处理';
  },
  releaseWait(ctx, sid, group, waitId) {
    const info = claudeDriver.waitInfo(ctx, sid);
    if (!info || info.group !== group || info.waitId !== waitId) return false;
    return findGenBySession(ctx.key, sid)?.releaseHold?.() === true;
  },
  // 同步：通知那份或旁路缓存的标题链（同在跑表），拿不到 ''
  title(ctx, sid, opts) {
    try { return titleFor(ctx, sid, opts) || ''; } catch { return ''; }
  },
  // 最近一轮的最终回答（transcript 末尾最后一条有正文的助手消息）
  async report(ctx, sid, max = 6000) {
    try { return String((await lastReportOf(ctx, sid, max)) || '').slice(0, max); } catch { return ''; }
  },
  async read(ctx, sid, { limit = 20 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 20));
    let messages = [];
    try { messages = transcriptTail(ctx, sid, n) || []; } catch { messages = []; }
    const g = sid ? findGenBySession(ctx?.key, sid) : null;
    return { title: claudeDriver.title(ctx, sid), running: !!(g && !g.done), messages };
  },
  // 开会话（S4）：先生成 UUID、立刻 onSession(id) 让内核登记父子关系（子会话首轮的 childNudge 要读到它），再开第一轮
  //（session-family 的 claudeStartFor：重放 /api/chat，最多等 20 秒开跑）。req 的形状见 drivers.mjs 文件头。
  // 注：内核自己的「开 Claude 会话」（openSessionFor 目标是 Claude）不经这里，走原来的 spawnChild / spawnFromAgent 函数体。
  async spawn(ctx, req = {}) {
    try {
      const { claudeStartFor } = await familyMod();
      const id = randomUUID();
      try { req.onSession?.(id); } catch {}
      const r = await claudeStartFor(ctx, id, { text: req.text, cwd: req.cwd, project: req.project, model: req.model, effort: req.effort, family: req.family });
      if (!r || !r.ok) return { ok: false, code: r?.code === 'project' ? 'project' : 'start', reason: r?.reason || '启动失败' };
      return { ok: true, id, title: req.title || '' };
    } catch (e) { return { ok: false, code: 'start', reason: String((e && e.message) || e) }; }
  },
  // 送一段拼好的文本（S4）：在跑就插话（inserted），插不进回 busy；空闲就开一轮（woke，gen.family = opts.family）
  async deliver(ctx, sid, text, opts = {}) {
    try {
      const { claudeDeliverText } = await familyMod();
      return await claudeDeliverText(ctx, sid, text, opts);
    } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
  },
  // 因断网停下、在等恢复后自动继续：{ since, attempt }；没有 null
  netWaiting(ctx, sid) { return netWaiting(ctx.key, sid); },
  inBackground(ctx, sid) { return inBackground(ctx, sid); },
  // 没在跑、但排着自动继续（额度重置、服务重启、网络恢复）
  autoResuming(ctx, sid) { return autoResumeWaiting(ctx.key, sid); },
  // 此刻挂着的后台任务（停下时一起结束，管会话那边据此回话）
  backgroundTasks(ctx, sid) {
    const g = sid ? findGenBySession(ctx?.key, sid) : null;
    if (!g || g.done) return [];
    const p = probeOf(g);
    return (p.bgTasks || []).filter((t) => t && t.task_id && !t.ambient && !p.cutShells?.has(t.task_id)).map((t) => String(t.description || t.task_type || t.task_id).replace(/\s+/g, ' ').slice(0, 80));
  },
  // 停：连后台任务一起停（hardStop 能连 CLI 一起停，没有就 abort）
  async stop(ctx, sid) {
    const g = sid ? findGenBySession(ctx?.key, sid) : null;
    if (!g || g.done) return { ok: true, wasRunning: false };
    try {
      if (typeof g.hardStop === 'function') g.hardStop(); else g.abort.abort();
      return { ok: true, wasRunning: true };
    } catch (e) { return { ok: false, wasRunning: true, reason: String((e && e.message) || e) }; }
  },
};

registerCollabDriver(claudeDriver);
