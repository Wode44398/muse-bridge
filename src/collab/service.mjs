// 协作内核对外的几件事（接口 routes/collab.mjs 与 agent 操作 agent-api/ops/collab.mjs 共用，不各写一份）：
//   collabOverview(ctx)          总览 { rev, agents, workspaces, runs, recent, groups, groupsAllRev }
//   setCollabSpace(ctx, b)       开 / 关 / 改协作空间，变了发总线 collab.space
//   collabSpaces(ctx)            （前端落地方案 S4）协作空间的完整条目 { spaces, defaults, range, builtin, global }
//   setCollabGlobalLimits(ctx, b) （12-13）全局上限 { limits }
//   collabCalls(ctx, q)          （第 3 期 S6）和某个会话有关的调用 / 按 id 取一条全文
//   collabFamily(ctx, agent)     （S6）某一家的父子关系与收件箱条数（agy / Codex 侧栏缩进用）
//   markCollabSeen(ctx, b)       （S6）「看过了」：记下，在跑表重推一次（最近结局的 unread 变了）
//   （第 4 期 G3，工作组：设计《全agent协作-第4期落地方案》第 3、8 节）
//   collabGroups(ctx, q)         组表 { groups }（含不 active 的；active 按此刻的在跑表补）
//   collabBoard(ctx, id, o)      一个组的看板全文 { group, board }
//   collabBoardSet(ctx, b, by)   写看板（by = 'user' 或 { agent, sid }；权限由组模块按第 2.2 节判）
//   collabGroupNew(ctx, b, env)  「＋新目标」：建组、以用户身份开规划者会话（env = 真实请求的 env，带 identity）
//   collabGroupSet / collabHandover   用户改组、接任
//   collabAgents / collabAgentsSet    擅长表（第 5 节）；12-09 起 collabAgents 每家另带可选模型 / 档位 / auto:<档> 的落法
// 出错一律抛带 status 的 Error（400 / 403 / 404 / 409 / 501 …），两边各自翻成 HTTP 状态 / OpError。
// 导入本文件即登记 Claude 驱动（核心自带的那份）与工作组的内核钩子（groups.mjs 导入时 setGroupHooks，并旁听总线推 collab.groups）。

import './claude-driver.mjs';
import './groups.mjs';
import {
  overviewGroups, listGroups, markActive, boardOf, setBoard, createGroup, updateGroup, handover, pauseGroup, resumeGroup, joinGroup, leaveGroup, groupOfSession, rememberGroupsCtx, noteGroupsChanged, GROUP_RE,
} from './groups.mjs';
import { groupsAllRev } from './groups/push.mjs';
import { agentHints, setHints } from './strengths.mjs';
import { agentModels } from './models.mjs';
import { getDriver, labelOf } from './drivers.mjs';
import { samePath } from './paths.mjs';
import { pathRoots } from './workspaces.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { moduleAgentOps } from '../modules/registry.mjs';
import { collabDrivers } from './drivers.mjs';
import { readSpaces, setSpace, LIMIT_RANGE, builtinLimits, globalLimits, readGlobalLimits, setGlobalLimits } from './spaces.mjs';
import { wsKey } from './paths.mjs';
import { refreshWorkspaces } from './workspaces.mjs';
import { currentRuns, rememberCtx, noteSpaceChanged, markDirty, snapshot } from './presence.mjs';
import { callById, callsOf, callView, CALL_RE } from './calls.mjs';
import { markSeen, REF_RE } from './seen.mjs';
import { readQuick } from '../claude-quick-unread.mjs';
import { onSpaceChanged, memorySummary } from './memory/index.mjs';
import { familySnapshot, rootOfFamily, agentOf } from '../runtime/session-family.mjs';

const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

export async function collabOverview(ctx) {
  rememberCtx(ctx);
  rememberGroupsCtx(ctx);   // 总线 collab.groups 按账号重推时要用这份 ctx
  const drivers = collabDrivers(ctx);
  // 总览要最新的工作空间表（推送用的是缓存那份）
  try { await refreshWorkspaces(ctx, drivers, readSpaces(ctx)); } catch (e) { console.warn('[collab] 刷新工作空间表出错：', e?.message || e); }
  const cur = currentRuns(ctx, drivers);
  let roots = null;
  try { roots = pathRoots(ctx); } catch {}
  // 第 4 期：只含 active 且没归档的组（overviewGroups 出错回 []）；协作空间外恒为 []
  // 前端第二批 S1：全部未归档的组只推导一遍，active 的那份和全量签名的号都从这一份出。
  // groupsAllRev = 总线 collab.groups 里的 allRev（同一个号）：前端拿它当基线，之后推送里的 allRev 和它不一样就重取 GET /api/collab/groups
  const all = listGroups(ctx);
  const groups = overviewGroups(ctx, { runs: cur.runs, recent: cur.recent, workspaces: cur.workspaces, roots, all });
  return {
    rev: cur.rev,
    agents: agentHints(ctx, drivers).map((a) => ({ id: a.id, label: a.label, hint: a.hint })),
    workspaces: withMemory(ctx, cur.workspaces),
    runs: cur.runs,
    recent: cur.recent,
    groups,
    groupsAllRev: groupsAllRev(ctx, all),
  };
}

export function setCollabSpace(ctx, body = {}) {
  const r = setSpace(ctx, body);
  if (r.changed) noteSpaceChanged(ctx, { path: r.space ? r.space.path : String(body.path || ''), on: !!r.space });
  onSpaceChanged(ctx, r);   // 第 5 期：记忆目录补算、监听对齐（不等、不抛）
  // setSpace 回的 space 是定记忆目录之前的样子（onSpaceChanged 当场判定、写回了 memoryDir / memorySource）：再读一次回最新的
  let space = r.space, spaces = r.spaces;
  try {
    const fresh = readSpaces(ctx);
    spaces = fresh;
    if (space) space = fresh.find((s) => samePath(s.path, space.path)) || space;
  } catch {}
  return { ok: true, changed: r.changed, space, spaces };
}

/**
 * 协作空间的完整条目（前端落地方案 S4，设置页的前置）：
 *   { spaces: [{ path, key, since, askFirst, debug, agents, memoryDir, memorySource, limits }], defaults, range, builtin, global }
 * limits = 存着的那几项（null = 全跟随全局）；实际生效 = { ...defaults, ...limits }。agents = null 表示这个人能用的全部。
 * 12-13：defaults = 全局生效的上限（builtin 内置默认叠上 global 存着的全局设置）；0 = 不限（range 只给有限值的上下限）。
 * key = 工作空间键（同总览 workspaces[].key）。只读这个账号自己的登记（登记时已过路径授权）。
 */
export function collabSpaces(ctx) {
  let roots = null;
  try { roots = pathRoots(ctx); } catch {}
  const spaces = readSpaces(ctx).map((s) => {
    let key = '';
    try { key = wsKey(s.path, roots) || ''; } catch { key = ''; }
    return {
      path: s.path, key, since: s.since || 0, askFirst: !!s.askFirst, debug: !!s.debug, agents: Array.isArray(s.agents) ? s.agents : null,
      memoryDir: s.memoryDir || '', memorySource: s.memorySource || '', limits: s.limits || null,
    };
  });
  const range = {};
  for (const [k, [lo, hi]] of Object.entries(LIMIT_RANGE)) range[k] = [lo, hi];
  return { spaces, defaults: globalLimits(ctx), range, builtin: { ...builtinLimits() }, global: readGlobalLimits(ctx) };
}

/** 12-13 全局上限：整份替换（null / {} = 全部回内置默认）。变了发总线 collab.space（前端重拉；开场说明随之更新）。 */
export function setCollabGlobalLimits(ctx, body = {}) {
  const r = setGlobalLimits(ctx, body.limits === undefined ? undefined : body.limits);
  if (r.changed) noteSpaceChanged(ctx, { path: '', on: true, global: true });
  return { ok: true, changed: r.changed, global: r.limits, defaults: globalLimits(ctx) };
}

// 第 5 期 M1：总览里开了协作的工作空间，collab 多一个 memory（memorySummary：同步、只读内存，记忆目录没定下 / 冲突时为 null）。
// 工作空间表是按账号缓存的那份，复制一层再加，不改缓存；没开协作的条目原样（协作空间外逐字不变）。
function withMemory(ctx, workspaces) {
  if (!Array.isArray(workspaces) || !workspaces.some((w) => w && w.collab)) return workspaces;
  let spaces = [];
  try { spaces = readSpaces(ctx); } catch { spaces = []; }
  return workspaces.map((w) => {
    if (!w || !w.collab) return w;
    const sp = spaces.find((s) => samePath(s.path, w.path)) || null;
    return { ...w, collab: { ...w.collab, memory: sp ? memorySummary(ctx, sp) : null } };
  });
}

/**
 * 调用台账（collab/calls.mjs）按账号隔离（台账文件在 ctx.dataDir 下）。
 *   { id }                 → { call }：那一条全文（含 brief.text 与 nonces）；没有 404
 *   { session, agent?, limit? } → { calls: [精简视图 + dir] }：这个会话发出（dir:'out'）与收到（dir:'in'）的，新的在前；
 *                            agent 给了就只认那一家的那个会话（会话 id 在各家不是一个命名空间）
 */
export function collabCalls(ctx, { id, session, agent, limit } = {}) {
  if (id !== undefined && id !== null && id !== '') {
    if (!CALL_RE.test(String(id))) throw fail(400, 'id 不对：形如 call_xxxxxxxx');
    const c = callById(ctx, String(id));
    if (!c) throw fail(404, '没有这条调用（30 天以前的、或不是你的）');
    return { call: c };
  }
  if (!SID_RE.test(String(session || ''))) throw fail(400, '要给 session（会话 id）或 id（call_xxxxxxxx）');
  if (agent && !AGENT_RE.test(String(agent))) throw fail(400, 'agent 不对');
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
  const sid = String(session);
  const list = callsOf(ctx, { sid, ...(agent ? { agent: String(agent) } : {}) });
  const mine = (e) => e.sid === sid && (!agent || e.agent === agent);
  return {
    calls: list.slice(0, n).map((c) => ({ ...callView(c), dir: mine(c.from) ? 'out' : 'in' })),
    ...(list.length > n ? { more: true } : {}),
  };
}

/**
 * 某一家的会话协作结构（agy / Codex 侧栏做父子缩进用；Claude 侧栏有它自己的那份，见 routes/sessions.mjs）：
 *   links = 一端是这一家的父子关系 [{ id, agent, parent, parentAgent, parentTitle?, root, title, name, kind, at, call?, toolUseId?, auto?, task? }]
 *          （agent / parentAgent 缺省 'claude'；root = 顶层祖先）；
 *   inbox = { 这一家的会话 id: 攒着没送进去的条数 }。
 * 这一家要对这个身份开着（ctx.agents），否则 403。
 */
export function collabFamily(ctx, agent) {
  const a = String(agent || '');
  if (!AGENT_RE.test(a)) throw fail(400, '要给 agent（如 agy、codex）');
  if (!Array.isArray(ctx.agents) || !ctx.agents.includes(a)) throw fail(403, `${a} 未启用，或你的账号没有使用权限`);
  const snap = familySnapshot(ctx);
  const links = [];
  for (const l of snap.links) {
    const ca = l.agent || 'claude', pa = l.parentAgent || 'claude';
    if (ca !== a && pa !== a) continue;
    links.push({
      id: l.id, agent: ca, parent: l.parent, parentAgent: pa, root: rootOfFamily(ctx, l.id),
      title: l.title || '', name: l.name || '', kind: l.kind || 'fresh', at: l.at || 0, ...(l.call ? { call: l.call } : {}),
      // 开出它的那次工具调用 / 「直接开始」档自动开的 / 卡片台账号（「已开始」卡按它们复原；没有就不带）
      ...(l.toolUseId ? { toolUseId: String(l.toolUseId) } : {}), ...(l.auto === true ? { auto: true } : {}), ...(l.task ? { task: String(l.task) } : {}),
      // 父会话的标题（前端画「谁开的」时用；别家的父会话在本页的会话表里查不到标题）
      ...(l.parentTitle ? { parentTitle: l.parentTitle } : {}),
    });
  }
  const inbox = {};
  for (const [sid, n] of Object.entries(snap.inbox)) {
    let who = 'claude';
    try { who = agentOf(ctx, sid); } catch {}
    if (who === a) inbox[sid] = n;
  }
  return { links, inbox };
}

/**
 * 「看过了」：body = { ref, at? } 或 { refs: [ref | { ref, at? }] }。记下后在跑表重推一次（unread 变了的那几条），
 * 这个账号的其他设备经总线 collab.runs 同步。返回 { ok, changed, seen: { ref: 记下的时刻 } }。
 */
export function markCollabSeen(ctx, body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  let items;
  if (Array.isArray(body.refs)) items = body.refs.map((x) => (typeof x === 'string' ? { ref: x } : x && typeof x === 'object' ? { ref: x.ref, at: x.at } : { ref: '' }));
  else if (body.ref !== undefined) items = [{ ref: body.ref, at: body.at }];
  else throw fail(400, '要给 ref（形如 claude:<会话 id>）或 refs 数组');
  for (const it of items) if (!REF_RE.test(String(it.ref || ''))) throw fail(400, `ref 不对：「${String(it.ref || '').slice(0, 80)}」——形如 <agent>:<会话 id>`);
  const r = markSeen(ctx, items);
  if (r.changed) { rememberCtx(ctx); markDirty(ctx.key); }
  // 在主页通览里看过 / 标过已读的，Claude 侧栏的临时对话也跟着算看过
  readQuick(ctx, Object.entries(r.seen).filter(([ref]) => ref.startsWith('claude:')).map(([ref, at]) => ({ id: ref.slice(7), at })));
  return { ok: true, changed: r.changed, seen: r.seen };
}

// —— 第 4 期 G3：工作组 ——

/**
 * 组表：{ groups: GroupView[] }（含不 active 的；active 按此刻的在跑表补）。path 给了只列那个协作空间的；archived 为真才列归档的。
 */
export function collabGroups(ctx, { path = '', archived = false } = {}) {
  rememberGroupsCtx(ctx);
  const views = listGroups(ctx, { path: String(path || ''), archived: archived === true });
  try { const s = snapshot(ctx); markActive(views, { runs: s.runs, recent: s.recent }); } catch (e) { console.warn('[collab] 给组表补 active 出错：', e?.message || e); }
  return { groups: views };
}

/** 一个组的看板全文：{ group, board }。forSession = 交给会话看的（正文都过信封改写）。没有这个组 404。 */
export function collabBoard(ctx, id, { forSession = false } = {}) {
  if (!GROUP_RE.test(String(id || ''))) throw fail(400, 'group 不对：形如 grp_xxxxxxxx');
  rememberGroupsCtx(ctx);
  const r = boardOf(ctx, String(id), { forSession });
  if (!r) throw fail(404, `没有工作组 ${id}`);
  return r;
}

const BOARD_KEYS = ['group', 'goal', 'plan', 'phase', 'decide', 'suggest', 'resolveSuggestion', 'ifRev'];
const CLEARABLE = new Set(['phase']);   // 空串有意义（= 清掉）的字段
/** 写看板。by = 'user'（界面 / 外部调用）或 { agent, sid }（会话里调，调用方认出来的）。返回组模块 setBoard 的结果。 */
// verified = 调用方已经用 verifySessionCaller 核实过会话里来的调用方（以它为规划者建记录时要，审查 A6）；不从请求体里取
export function collabBoardSet(ctx, body = {}, by = 'user', { verified = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  rememberGroupsCtx(ctx);
  const input = { by, ...(verified === true ? { verified: true } : {}) };
  for (const k of BOARD_KEYS) if (body[k] !== undefined && body[k] !== null && (body[k] !== '' || CLEARABLE.has(k))) input[k] = body[k];
  const r = setBoard(ctx, input);
  noteGroupsChanged(ctx);
  return r;
}

// 「＋新目标」开规划者会话时 chat.send 的 project 参数（核实过各家 chat.send 怎么认「开在这个文件夹」）：
//   · Claude：只认项目 id（/api/chat 的 claudeProjectId），不认路径 → 这个文件夹有项目就用它的 id，没有就按路径登记一个（claude-projects
//     的 createProject：路径过授权、同路径不重复建；第 14 节 #17）；
//   · Antigravity：认项目 id 或文件夹绝对路径（agent-ops 的 projectFilter → cwd）→ 有项目给 id，没有给路径；
//   · Codex：认项目 id 或文件夹绝对路径（agent-ops 的 projectIdOf，路径会登记成 Codex 项目）→ 同上；
//   · dimensio（以及别的没有会话操作的那几家）：bridge 操作 chat.send 开不了它的新会话 → 501，如实说，不悄悄开到别处。
async function projectForGroup(ctx, agent, dir) {
  if (agent !== 'claude') {
    let ops = null;
    try { ops = moduleAgentOps(agent); } catch { ops = null; }
    if (!ops || typeof ops.send !== 'function') {
      throw fail(501, `${labelOf(agent)} 还不能从这里直接开新会话（bridge 没有开它新会话的操作）：在它自己的分页里开，或选别家当规划者`);
    }
  }
  const d = getDriver(agent);
  let list = [];
  try { list = typeof d?.projects === 'function' ? await d.projects(ctx) : []; } catch { list = []; }
  const hit = (Array.isArray(list) ? list : []).find((p) => p && !p.temp && p.id && samePath(p.path, dir));
  if (hit) return String(hit.id);
  if (agent === 'claude') {
    if (!ctx.claudeProjects) throw fail(403, '这个身份没有 Claude 项目表');
    const cp = await import('../claude-projects.mjs');
    const p = cp.createProject(ctx.claudeProjects, cp.identityCtx(ctx), { path: dir });
    return String(p.id);
  }
  return dir;
}

/**
 * 「＋新目标」。body = { path, goal, agent = 'claude', model?, effort?, strict? }；env = 真实请求的 env（带 identity；
 * 规划者会话以这个身份经 bridge 操作 chat.send 开出来，和用户自己在那一家分页里开的一样）。
 * 返回 { ok, group: GroupView | null, planner: { agent, sessionId, status } }。
 */
export async function collabGroupNew(ctx, body = {}, env = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  rememberGroupsCtx(ctx);
  const input = {
    path: body.path, goal: body.goal, agent: body.agent || 'claude', strict: body.strict === true,
    ...(body.model ? { model: String(body.model) } : {}), ...(body.effort ? { effort: String(body.effort) } : {}),
  };
  const r = await createGroup(ctx, input, { env: await kernelEnv(ctx, env), projectFor: projectForGroup });
  noteGroupsChanged(ctx);
  return r;
}

// 建组 / 接任经 chat.send 发的那条消息是内核自己拼的（接任那条带真的 <group-board> 看板块）：env 标 kernelText，
// chat.send 不把它当外部调用方的文字去改写（ops/chat.mjs、caller-origin.mjs unboundSendMode）。env 是服务端现拼的，HTTP 请求伪造不了这个字段。
// env 没给时按 ctx 现拼用户身份（同 groups/lifecycle.mjs 的缺省）。
async function kernelEnv(ctx, env) {
  if (env) return { ...env, kernelText: true };
  const { identityOfCtx } = await import('../runtime/identity.mjs');
  return { via: 'http', origin: '', identity: identityOfCtx(ctx), kernelText: true };
}

/** 用户改组：{ group, goal?, strict?, archived? } → { ok, group }。 */
export function collabGroupSet(ctx, body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  rememberGroupsCtx(ctx);
  const patch = {};
  for (const k of ['goal', 'strict', 'archived']) if (body[k] !== undefined && body[k] !== null) patch[k] = body[k];
  const group = updateGroup(ctx, String(body.group || ''), patch);
  noteGroupsChanged(ctx);
  return { ok: true, group };
}

// 整组操作的公共部分：组 id 不给时取调用方自己所在的组。by = 'user' 或 { agent, sid }
function groupIdOf(ctx, body, by) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  rememberGroupsCtx(ctx);
  if (body.group) return String(body.group);
  const g = by && by !== 'user' ? groupOfSession(ctx, by.agent, by.sid, { sync: true }) : null;
  if (!g) throw fail(400, '要给 group（形如 grp_xxxxxxxx）');
  return g.id;
}
/** 全组暂停：{ group? }。 */
export async function collabGroupPause(ctx, body = {}, by = 'user') {
  try { return await pauseGroup(ctx, groupIdOf(ctx, body, by), { by }); } finally { noteGroupsChanged(ctx); }
}
/** 全组继续：{ group?, text?, notes? }。env 同 collabGroupNew（规划者也被停下时，以用户身份告诉它）。 */
export async function collabGroupResume(ctx, body = {}, by = 'user', env = null) {
  const id = groupIdOf(ctx, body, by);
  const tellPlanner = async (p, message) => {
    const { callOp } = await import('../agent-api/registry.mjs');
    return callOp(ctx, 'chat.send', { agent: p.agent, sessionId: p.sid, message }, await kernelEnv(ctx, by === 'user' ? env : null));
  };
  try { return await resumeGroup(ctx, id, { by, text: body.text, notes: body.notes }, { tellPlanner }); } finally { noteGroupsChanged(ctx); }
}
/** 已有会话入组 / 退组：{ group?, session: '<agent>:<sid>', on, name? }。 */
export async function collabGroupMember(ctx, body = {}, by = 'user') {
  const id = groupIdOf(ctx, body, by);
  if (typeof body.on !== 'boolean') throw fail(400, 'on 要是 true / false');
  try { return body.on ? await joinGroup(ctx, id, body.session, { by, name: String(body.name || '') }) : leaveGroup(ctx, id, String(body.session || ''), { by }); } finally { noteGroupsChanged(ctx); }
}

/** 接任：{ group, to: '<agent>:<sid>' } → { ok, group, moved, notified }。env 同 collabGroupNew（告诉接任者的那条消息以用户身份发）。 */
export async function collabHandover(ctx, body = {}, env = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  rememberGroupsCtx(ctx);
  const r = await handover(ctx, String(body.group || ''), String(body.to || ''), { env: await kernelEnv(ctx, env) });
  noteGroupsChanged(ctx);
  return r;
}

/** 擅长表：{ agents: [{ id, label, hint, hintBy: 'user' | 'driver' | 'default' }] }（只含这个身份能用的几家）。 */
// 12-09：每家另带可选的模型与档位、auto:<档> 怎么落（collab/models.mjs agentModels）——规划者给别家开会话时不用猜型号名
export function collabAgents(ctx) {
  const drivers = collabDrivers(ctx);
  const byId = new Map(drivers.map((d) => [d.agent, getDriver(d.agent) || d]));
  return {
    agents: agentHints(ctx, drivers).map((a) => {
      let m = {};
      try { m = agentModels(ctx, byId.get(a.id)); } catch (e) { console.warn('[collab] 取可选模型出错：', e?.message || e); }
      return { ...a, ...m };
    }),
  };
}

/** 改擅长表：{ hints: { <agent>: string | null } }（null / 空串 = 回默认）。变了发总线 collab.agents。返回同 collabAgents，多 changed。 */
export function collabAgentsSet(ctx, body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '请求体必须是 JSON 对象');
  const r = setHints(ctx, body.hints);
  if (r.changed) { try { busPublish(ctx.key, { type: 'collab.agents' }); } catch {} }
  return { ok: true, changed: r.changed, ...collabAgents(ctx) };
}
