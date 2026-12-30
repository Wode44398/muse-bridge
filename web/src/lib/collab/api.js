// /api/collab/* 的薄封装：一个函数一条接口，出错原样抛（lib/api.js 的 Error：.status、.body）。
// 形状与取值见服务端 src/routes/collab.mjs、src/routes/collab-memory.mjs、src/collab/service.mjs。
// 只有用户本人能改（会话里经 agent 接口调写接口一律被服务端拒），界面不用另做判断。
import { api } from '../api.js';

const qs = (o) => {
  const p = Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false);
  return p.length ? '?' + p.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v === true ? '1' : String(v))).join('&') : '';
};

// —— 读 ——
/** 总览：{ rev, agents, workspaces, runs, recent, groups }。每次现读各家项目表（dimensio 要问一次实例），不要轮询。 */
export const getOverview = () => api.get('/api/collab/overview');
/** 协作空间的完整条目（服务端补丁 S4）：{ spaces: [{ path, key, since, askFirst, agents, memoryDir, memorySource, limits }], defaults, range }。没有这条接口时抛 404。 */
export const getSpaces = () => api.get('/api/collab/spaces');
/** 工作组（含没动静的）：{ groups }。path = 只要这个协作空间的；archived = 连归档的也要。 */
export const getGroups = ({ path = '', archived = false } = {}) => api.get('/api/collab/groups' + qs({ path, archived }));
/** 一个组的看板全文：{ group, board: { goal, goalBy, plan, decisions, suggestions, rev, updatedAt, updatedBy, history, roster, instructions? } }。 */
export const getBoard = (group) => api.get('/api/collab/board' + qs({ group }));
/** 擅长表：{ agents: [{ id, label, hint, hintBy: 'user' | 'driver' | 'default' }] }。 */
export const getAgents = () => api.get('/api/collab/agents');
/** 某一家的父子关系与收件箱条数：{ links: [{ id, agent, parent, parentAgent, root, title, name, kind, at, call? }], inbox: { <sid>: n } }。 */
export const getFamily = (agent) => api.get('/api/collab/family' + qs({ agent }));
/** 和某个会话有关的调用：{ calls: [精简视图 + dir], more? }。 */
export const getCalls = ({ session, agent = '', limit = 0 } = {}) => api.get('/api/collab/calls' + qs({ session, agent, limit: limit || '' }));
/** 一条调用的全文：{ call }。 */
export const getCall = (id) => api.get('/api/collab/calls' + qs({ id }));
/** 共用记忆：{ on: true, space, dir, source, exists, inGit, graph, latest, audit, rev } 或 { on: false, reason, space? }。ws = 任一家会话的工作目录。 */
export const getMemory = (ws) => api.get('/api/collab/memory' + qs({ ws }));
/** 记忆的改动历史：{ on: true, dir, entries, more }。 */
export const getMemoryLog = ({ ws, file = '', limit = 0, before = '' } = {}) => api.get('/api/collab/memory/log' + qs({ ws, file, limit: limit || '', before }));
/** 记忆体检：{ on: true, at, dir, files, errors, warnings, items: [{ level, code, file?, msg }] }。 */
export const getMemoryAudit = ({ ws, fresh = false } = {}) => api.get('/api/collab/memory/audit' + qs({ ws, fresh }));

// —— 写 ——
/** 标已读。items = [{ ref, at }]（一次最多 100 条，多了分批）。回最后一批的 { ok, changed, seen }。 */
export async function postSeen(items) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && x.ref);
  let last = { ok: true, changed: 0 };
  for (let i = 0; i < list.length; i += 100) last = await api.post('/api/collab/seen', { refs: list.slice(i, i + 100).map((x) => (x.at ? { ref: x.ref, at: x.at } : x.ref)) });
  return last;
}
/** 开 / 关 / 改协作空间：{ path, on, askFirst?, agents?, limits?, memoryDir? } → { ok, changed, space, spaces }。 */
export const setSpace = (body) => api.post('/api/collab/space', body);
/** 全局上限（12-13）：limits 整份替换，null 回内置默认；回 { ok, changed, global, defaults }。 */
export const setGlobalLimits = (limits) => api.post('/api/collab/limits', { limits });
/** 新建目标：{ path, goal, agent = 'claude', model?, effort?, strict? } → { ok, group, planner: { agent, sessionId, status } }。规划者是 dimensio 时回 501。 */
export const createGroup = (body) => api.post('/api/collab/group', body);
/** 改组：{ group, goal?, strict?, archived? } → { ok, group }。规划者不是 Claude 时开严格回 409。 */
export const setGroup = (body) => api.post('/api/collab/group/set', body);
/** 全组暂停：立即停下组里在跑的会话 → { ok, group, already?, members: [{ ref, name, title, was, stopped, reason? }] }。最长约 6 秒。 */
export const pauseGroup = (group) => api.post('/api/collab/group/pause', { group });
/** 全组继续 → { ok, group, members: [{ ref, name, ok, reason? }], idle: [没叫起来的名字] }。没有暂停着回 409。 */
export const resumeGroup = (group) => api.post('/api/collab/group/resume', { group });
/** 已有会话入组 / 退组：session = '<agent>:<会话 id>' → { ok, group }。 */
export const setGroupMember = (group, session, on) => api.post('/api/collab/group/member', { group, session, on: !!on });
/** 接任：{ group, to: '<agent>:<sid>' } → { ok, group, moved, notified }。 */
export const handoverGroup = (body) => api.post('/api/collab/group/handover', body);
/** 把一个会话移出会话树：id = 子会话 id（不用带是哪一家）→ { ok }。只摘掉它挂在谁下面，会话本身与它名下的不动；不在树里回 404。 */
export const removeFromTree = (id) => api.post('/api/collab/family/remove', { id });
/** 写看板：{ group, goal?, plan?, decide?, suggest?, resolveSuggestion?, ifRev? }。 */
export const setBoard = (body) => api.post('/api/collab/board', body);
/** 改擅长表：hints = { <agent>: string | null }（≤120 字，null 回默认）→ { ok, changed, agents }。 */
export const setAgentHints = (hints) => api.post('/api/collab/agents', { hints });

// —— 出错怎么读 ——
/** 这套接口对这个身份不存在（老服务端 404、没登录 401、403）：当作没有这个功能。 */
export const isGone = (e) => !!e && (e.status === 401 || e.status === 403 || e.status === 404);
/** 服务端给的那句说明（接口出错回 { error }）；没有就回 ''，调用方自己给一句兜底。显示前过 tr()。 */
export function errorText(e) {
  const b = e && e.body;
  if (b && typeof b === 'object' && typeof b.error === 'string') return b.error;
  return typeof b === 'string' ? b : '';
}
