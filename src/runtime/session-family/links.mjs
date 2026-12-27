// 会话协作内核·父子链接与寻址（从 runtime/session-family.mjs 拆出，纯搬动）：
// 链接的字段与读写（addLink / removeLink / forgetSession）、名字、树与关系（relationOf）、「这个会话是哪家的」（agentOf /
// isClaudeSession）、驱动的取法（driverFor）、协作空间与工作目录（inSpace / dirOf），以及按名字 / id 找对方（resolveTarget*）。
import { existsSync } from 'node:fs';
import { ID_RE } from '../../jsonfile.mjs';
import { findGenBySession } from '../gen.mjs';
import { forgetProposals } from '../session-proposals.mjs';
import * as claudeProjects from '../../claude-projects.mjs';
import { getDriver, driverAvailable } from '../../collab/drivers.mjs';
import { callById, callsOf, peersOf, callAgentOf, markSessionGone, CALL_RE } from '../../collab/calls.mjs';
import { collabPolicy, spaceFor, readSpaces } from '../../collab/spaces.mjs';
import { samePath } from '../../collab/paths.mjs';
import { idc, PARENT_AGENT_RE, K, inbox, streak, LOOSE_SID_RE, persistSoon, load, save, enabled } from './state.mjs';
import { groupGone, groupTarget } from './group-hooks.mjs';

// 10-20 追加的可选字段（旧记录没有）：shared = 与父会话共用目录；branch = 子会话自己的 worktree 分支；
// task / toolUseId = 从哪张卡 / 哪次 start_session 开出来的；auto = 「直接开始」档不弹卡直接开的。
export function linkExtras(l) {
  const o = {};
  if (l.shared === true) o.shared = true;
  if (typeof l.branch === 'string' && l.branch) o.branch = l.branch.slice(0, 120);
  if (typeof l.task === 'string' && /^task_[0-9a-f]{8}$/.test(l.task)) o.task = l.task;
  if (typeof l.toolUseId === 'string' && l.toolUseId) o.toolUseId = l.toolUseId.slice(0, 128);
  if (l.auto === true) o.auto = true;
  // 10-26：开到别的项目里的子会话（start_session project）——记下项目 id 与显示名，给子会话提示词、结果文本用
  if (typeof l.projectId === 'string' && l.projectId) o.projectId = l.projectId.slice(0, 80);
  if (typeof l.projectName === 'string' && l.projectName) o.projectName = l.projectName.slice(0, 80);
  // 11-03：跨 agent——这个子会话是别家的会话（agent）/ 父会话是别家的会话（parentAgent）。12-05 起任意合法 id，是 claude 时不写
  if (typeof l.agent === 'string' && PARENT_AGENT_RE.test(l.agent) && l.agent !== 'claude') o.agent = l.agent;
  if (typeof l.parentAgent === 'string' && PARENT_AGENT_RE.test(l.parentAgent) && l.parentAgent !== 'claude') o.parentAgent = l.parentAgent;
  // 12-05：开出这条父子关系的那次调用（collab/calls.mjs）
  if (typeof l.call === 'string' && CALL_RE.test(l.call)) o.call = l.call;
  // 12-06：对方（harness）报来的层数比这边算的大时，记下这个会话的层数（层数协议，见 depthOf）
  if (Number.isInteger(l.depth) && l.depth >= 1 && l.depth <= 64) o.depth = l.depth;
  // 第 4 期：接任改挂过的子会话记下原父会话（reparent.mjs；别家的 id 也可能，按宽松格式校验）
  if (typeof l.prevParent === 'string' && LOOSE_SID_RE.test(l.prevParent)) o.prevParent = l.prevParent;
  // 12-13：发起时选的汇报方式（start_session 的 report）。只记 'each'；没有 = 'together'（原来的规矩），见 reportModeOf
  if (l.report === 'each') o.report = 'each';
  if (l.joined === true) o.joined = true;   // 本来是独立会话，后来加入工作组的（退组时摘掉这条链接）
  return o;
}

// —— 汇报方式（12-13，维护者：同时发起多个子会话时由发起者决定分开汇报还是一起汇报）——
// 'together'（缺省）：只有汇报时，等所有「一起汇报」的子会话都停下再一起送（官方同款，原来的唯一规矩）；
// 'each'：这个子会话一收工就送，父会话空闲就唤醒它，不等别的子会话；它在跑也不拦别人的「一起汇报」。判定在 wake.mjs。
export const reportModeOf = (v) => (v === 'each' ? 'each' : v === 'together' ? 'together' : undefined);
export const isEachReport = (ctx, child) => { try { return familyLink(ctx, child)?.report === 'each'; } catch { return false; } };
export const REPORT_PARAM_DESC = 'Only matters when you have several sessions running: how this one\'s report comes back. "together" (default) = held until every session you started with "together" has stopped, then all delivered to you in one batch; "each" = delivered as soon as this one finishes (you are woken if idle), without waiting for the others. Choose per session when you start several at once: "each" when you can act on its result alone, "together" when the next step needs all of them.';
export const linkAgent = (a) => (typeof a === 'string' && PARENT_AGENT_RE.test(a) ? a : 'claude');
// 会话 id 的格式按那一家的 caps.idRe 认：Claude 仍是十六进制 UUID（ID_RE，与原来一字不差）；别家取驱动给的，取不到用宽松的
export function idReOf(agent) {
  if (!agent || agent === 'claude') return ID_RE;
  try { const re = driverFor(agent)?.caps?.idRe; if (re instanceof RegExp) return re; } catch {}
  return LOOSE_SID_RE;
}

export function familyLink(ctx, sid) { return enabled(ctx) && sid ? load(ctx).links[sid] || null : null; }

export function childrenOf(ctx, sid) {
  if (!enabled(ctx) || !sid) return [];
  return Object.entries(load(ctx).links).filter(([, l]) => l.parent === sid).map(([id, l]) => ({ id, ...l })).sort((a, b) => a.at - b.at);
}

export function rootOfFamily(ctx, sid) {
  const links = enabled(ctx) ? load(ctx).links : {};
  let cur = sid;
  const seen = new Set([cur]);
  for (let i = 0; i < 32 && links[cur]; i++) {
    const p = links[cur].parent;
    if (seen.has(p)) break;
    seen.add(p); cur = p;
  }
  return cur;
}

/**
 * 父子表与收件箱的只读快照（GET /api/collab/family 用，S6）：links = [{ id, ...链接 }]（副本），inbox = { sid: 攒着的条数 }。
 * 按身份（ctx.key / ctx.dataDir）隔离；收件箱只数这个身份的。
 */
export function familySnapshot(ctx) {
  if (!enabled(ctx)) return { links: [], inbox: {} };
  const links = Object.entries(load(ctx).links).map(([id, l]) => ({ id, ...l }));
  const pre = ctx.key + '|';
  const counts = {};
  for (const [k, list] of inbox) if (k.startsWith(pre) && list && list.length) counts[k.slice(pre.length)] = list.length;
  return { links, inbox: counts };
}

// 会话列表用：子 → 顶层祖先 / 直接父 / 派生时起的标题
export function familyMaps(ctx) {
  const rootOf = new Map(), parentOf = new Map(), titles = new Map();
  if (!enabled(ctx)) return { rootOf, parentOf, titles };
  for (const [id, l] of Object.entries(load(ctx).links)) {
    parentOf.set(id, l.parent);
    if (l.title) titles.set(id, l.title);
    const r = rootOfFamily(ctx, id);
    if (r !== id) rootOf.set(id, r);
  }
  return { rootOf, parentOf, titles };
}

function slugName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
}
// 开别家会话、会话 id 还没到（pending）时先占的名字：key -> Set(name)，到 onSession / onFail / 超时为止（openForeign）
export const reservedNames = new Map();
export function reserveName(key, name) { if (!reservedNames.has(key)) reservedNames.set(key, new Set()); reservedNames.get(key).add(name); }
export function releaseName(key, name) { const set = reservedNames.get(key); if (set) { set.delete(name); if (!set.size) reservedNames.delete(key); } }
export function uniqueName(ctx, want, id) {
  const used = new Set(Object.values(load(ctx).links).map((l) => l.name).filter(Boolean));
  const held = reservedNames.get(ctx.key);
  if (held) for (const nm of held) used.add(nm);
  let base = slugName(want);
  if (!base || base.length < 2) base = 's-' + id.slice(0, 6);
  let n = base, k = 2;
  while (used.has(n)) n = (base.slice(0, 21) + '-' + k++);
  return n;
}

export function addLink(ctx, child, { parent, parentTitle, title, name, kind, ...extra }) {
  const d = load(ctx);
  d.links[child] = { parent, parentTitle: String(parentTitle || '').slice(0, 120), title: String(title || '').slice(0, 120), name: uniqueName(ctx, name || title, child), kind: kind === 'fork' ? 'fork' : 'fresh', at: Date.now(), ...linkExtras(extra) };
  save(ctx);
  return d.links[child];
}

export function removeLink(ctx, child) {
  const d = load(ctx);
  if (!d.links[child]) return;
  delete d.links[child];
  save(ctx);
}

// 会话被删：它的父子关系一并清掉——它派生的子会话升为顶层（官方「移到顶层」）。
export function forgetSession(ctx, sid) {
  groupGone(ctx, sid);   // 第 4 期：改写链接之前告诉组模块（它可能先把子会话改挂走；下面按那之后的链接接着做）
  if (ctx && sid) claudeOwn.delete(ctx.key + '|' + sid);   // isClaudeSession 的缓存：会话没了不再当它在
  if (!enabled(ctx) || !sid) return;
  const d = load(ctx);
  let changed = false;
  if (d.links[sid]) { delete d.links[sid]; changed = true; }
  for (const l of Object.values(d.links)) if (l.parent === sid) { l.parent = ''; changed = true; }
  for (const [id, l] of Object.entries(d.links)) if (!l.parent) delete d.links[id];
  if (changed) save(ctx);
  inbox.delete(K(ctx.key, sid));
  streak.delete(K(ctx.key, sid));   // 落盘的连续计数一并清（会话没了，计数留着没用）
  persistSoon(ctx.key);
  try { forgetProposals(ctx, sid); } catch {}   // 它名下的 offer / 提议卡（session-proposals.mjs）
  try { markSessionGone(ctx, sid); } catch {}   // 调用台账里它那一端不再可寻址（call_xxx、有往来的会话都不再认它）
}

// 同一棵树（同一顶层祖先）里的会话才互相认得：父、子、兄弟、更深的后代
function treeMembers(ctx, sid) {
  const root = rootOfFamily(ctx, sid);
  const out = new Set([root]);
  const links = load(ctx).links;
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, l] of Object.entries(links)) if (out.has(l.parent) && !out.has(id)) { out.add(id); grew = true; }
  }
  return out;
}

export function relationOf(ctx, me, other) {
  const lm = familyLink(ctx, me), lo = familyLink(ctx, other);
  if (lm && lm.parent === other) return 'parent';
  if (lo && lo.parent === me) return 'child';
  if (lm && lo && lm.parent === lo.parent) return 'sibling';
  return 'linked';
}

// —— 这个会话是哪一家的（12-05，替换 foreignAgentOf / isDimensio 两条特例）——
// 链接上标着 agent（它是别家的子会话）→ 那一家；有子会话的链接标着 parentAgent（它是别家的父会话）→ 那一家；
// 都没有就看调用台账里记的；再没有就是 Claude。
// 台账说是别家时先核对一下是不是 Claude 自己的会话（gen 表里有，或本账号有这个会话文件）——一次填错 agent 的 chat.send 不能把
// Claude 会话永久记成别家（审查 K1）。只在台账说「别家」时才去核对，结论按会话缓存（有上界、会过期），热路径上不读盘。
export function agentOf(ctx, sid) {
  if (!enabled(ctx) || !sid) return 'claude';
  const links = load(ctx).links;
  const own = links[sid];
  if (own) return own.agent || 'claude';
  for (const l of Object.values(links)) if (l.parent === sid && l.parentAgent) return l.parentAgent;
  let la = '';
  try { la = callAgentOf(ctx, sid) || ''; } catch { la = ''; }
  if (!la || la === 'claude') return 'claude';
  return isClaudeSession(ctx, sid) ? 'claude' : la;
}
// 这个 id 是不是本账号的 Claude 会话：gen 表里有，或者能找到它的会话文件（transcript）。读盘的结论按会话缓存
export const claudeOwn = new Map();   // key|sid -> { at, yes }
const CLAUDE_OWN_TTL_MS = 10 * 60_000;
const CLAUDE_OWN_MAX = 2000;
/** 测试用：isClaudeSession 对这个会话有没有缓存的读盘结论。 */
export function _claudeOwnCached(key, sid) { return claudeOwn.has(key + '|' + sid); }
export function isClaudeSession(ctx, sid) {
  try {
    if (!ctx || !sid || !ID_RE.test(String(sid))) return false;
    if (findGenBySession(ctx.key, sid)) return true;
    const ck = ctx.key + '|' + sid;
    const hit = claudeOwn.get(ck);
    if (hit && Date.now() - hit.at < CLAUDE_OWN_TTL_MS) return hit.yes;
    let yes = false;
    try { yes = !!(ctx.claudeProjects && existsSync(ctx.claudeProjects) && claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid)); } catch { yes = false; }
    claudeOwn.delete(ck);
    claudeOwn.set(ck, { at: Date.now(), yes });
    while (claudeOwn.size > CLAUDE_OWN_MAX) claudeOwn.delete(claudeOwn.keys().next().value);
    return yes;
  } catch { return false; }
}
// 驱动：测试可以按家顶替（_setDriverForTest），否则取协作驱动登记表（核心优先、扩展其次）
export const driverOverride = new Map();
export function driverFor(agent) {
  if (!agent) return null;
  if (driverOverride.has(agent)) return driverOverride.get(agent);
  try { return getDriver(agent); } catch { return null; }
}
export const ownInboxOf = (agent) => !!(agent && agent !== 'claude' && driverFor(agent)?.caps?.ownInbox);
export const isThenable = (v) => !!v && typeof v.then === 'function';
/** 测试用：按家顶替驱动（null = 撤掉）。 */
export function _setDriverForTest(agent, driver) { if (driver) driverOverride.set(agent, driver); else driverOverride.delete(agent); }

// 这条往来要不要开新行为（回执、用户插手通报、在跑插入、层数上限）：一端不是 Claude，或发起方的工作目录在协作空间里
export function inSpace(ctx, agent, cwd) {
  if (!cwd) return false;
  try { return collabPolicy(ctx, cwd, agent || 'claude').on === true; } catch { return false; }
}
// 这个身份有没有协作空间（readSpaces 按文件 mtime 缓存）：没有就不必去找会话的目录
export function anySpace(ctx) {
  try { return readSpaces(ctx).length > 0; } catch { return false; }
}
// 会话的工作目录（判它在不在协作空间用）：先看内存（cwdOf），取不到再回落——Claude 看会话所在项目的路径，
// 别家问驱动的 sessionCwd，都没有就看调用台账里它自己发起调用时记的 ws、再看开它的那次调用的 ws。按会话缓存（有上界、会过期）。
export const dirCache = new Map();      // key|agent|sid -> { at, dir }
const DIR_TTL_MS = 5 * 60_000;
const DIR_MAX = 1000;
export function dirOf(ctx, agent, sid, link = undefined) {
  const live = cwdOf(ctx, agent, sid);
  if (live) return live;
  const ck = ctx.key + '|' + (agent || 'claude') + '|' + sid;
  const hit = dirCache.get(ck);
  if (hit && Date.now() - hit.at < DIR_TTL_MS) return hit.dir;
  let dir = '';
  try {
    // Claude：只认真找到 transcript 的那个项目（locateSessionProject 找不到时会回默认项目，不能当它的目录）；没有项目文件就不碰（不替人建）
    if ((!agent || agent === 'claude') && ctx.claudeProjects && existsSync(ctx.claudeProjects)) dir = claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid)?.project?.path || '';
    if (!dir) { const mine = callsOf(ctx, { sid }).find((c) => c.from.sid === sid && c.ws); dir = mine ? mine.ws : ''; }
    if (!dir) { const l = link === undefined ? familyLink(ctx, sid) : link; if (l && l.call) dir = callById(ctx, l.call)?.ws || ''; }
  } catch { dir = ''; }
  dirCache.delete(ck);
  dirCache.set(ck, { at: Date.now(), dir });
  while (dirCache.size > DIR_MAX) dirCache.delete(dirCache.keys().next().value);
  return dir;
}
// 一个会话此刻的工作目录（只查内存：Claude 看 gen 表，别家问驱动的 sessionCwd）；拿不到 ''
export function cwdOf(ctx, agent, sid) {
  if (!sid) return '';
  try {
    if (!agent || agent === 'claude') { const g = findGenBySession(ctx.key, sid); return (g && g.collabCwd) || ''; }
    const d = driverFor(agent);
    return typeof d?.sessionCwd === 'function' ? String(d.sessionCwd(ctx, sid) || '') : '';
  } catch { return ''; }
}
// 父子链接的 collabExtra：链接跨了 agent，或父会话（发起方）的工作目录在协作空间里（目录先看内存，再看开它的那次调用记下的）
export function linkExtra(ctx, link, childAgent) {
  if (!link) return false;
  const pa = link.parentAgent || 'claude';
  if (pa !== 'claude' || (childAgent || 'claude') !== 'claude' || (link.agent && link.agent !== 'claude')) return true;
  if (!anySpace(ctx)) return false;
  let cwd = cwdOf(ctx, pa, link.parent);
  if (!cwd && link.call) { try { cwd = callById(ctx, link.call)?.ws || ''; } catch {} }
  if (!cwd) cwd = dirOf(ctx, pa, link.parent, null);
  return inSpace(ctx, pa, cwd);
}

// to = 会话 id 或派生时起的 name；只认同一棵树里的
export function resolveTarget(ctx, me, to, opts = {}) {
  const r = resolveTargetEx(ctx, me, to, opts);
  return r ? r.sid : null;
}
// 树内（原逻辑原样）都不中时再试：① call_xxxxxxxx（按调用记录找到对方）；② 和我有过调用往来的会话；
// ③ 发起方在协作空间里时，<agent>:<id> 写法的同一协作空间里的会话。①② 只在往来跨了 agent 或发起方在协作空间里时认
//（不在协作空间的 Claude ⇄ Claude 原来返回 null 的，仍返回 null）。返回 { sid, agent } 或 null。
export function resolveTargetEx(ctx, me, to, { agent: meAgent, cwd } = {}) {
  const grp = groupTarget(ctx, me, to, meAgent, cwd); if (grp) { if (grp.reason) return { sid: '', agent: '', reason: grp.reason }; to = grp.to; }   // 第 4 期 grp_ 寻址
  const v = String(to || '').trim();
  if (!v || !me) return null;
  const members = treeMembers(ctx, me);
  members.delete(me);
  const hit = (id) => ({ sid: id, agent: agentOf(ctx, id) });
  if (members.has(v)) return hit(v);
  const links = load(ctx).links;
  for (const id of members) if (links[id] && links[id].name === v) return hit(id);
  for (const id of members) if (id.startsWith(v) && v.length >= 8) return hit(id);
  try {
    const myAgent = meAgent || agentOf(ctx, me);
    const myCwd = cwd !== undefined ? cwd : (ctx.cwd || '');
    let spaceOn = null;
    const mySpace = () => (spaceOn === null ? (spaceOn = inSpace(ctx, myAgent, myCwd)) : spaceOn);
    const extraWith = (otherAgent) => myAgent !== 'claude' || (otherAgent || 'claude') !== 'claude' || mySpace();
    if (CALL_RE.test(v)) {
      const c = callById(ctx, v);
      const other = c ? (c.from.sid === me ? c.to : c.to.sid === me ? c.from : null) : null;
      if (other && other.sid && !other.gone && other.sid !== me && (members.has(other.sid) || extraWith(other.agent))) return { sid: other.sid, agent: other.agent };
      return null;
    }
    const peers = peersOf(ctx, me).filter((p) => extraWith(p.agent));
    const byPeer = peers.find((p) => p.sid === v) || peers.find((p) => p.name && p.name === v) || (v.length >= 8 ? peers.find((p) => p.sid.startsWith(v)) : null);
    if (byPeer) return { sid: byPeer.sid, agent: byPeer.agent };
    const m = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/.exec(v);
    if (m && m[2] !== me && mySpace()) {
      const [, a, sid] = m;
      const d = a === 'claude' ? null : driverFor(a);
      if (a !== 'claude' && !d) return null;
      if (!idReOf(a).test(sid)) return null;
      // 对方那家这个身份得能用（Claude 看 ctx.agents；别家问驱动），而且在这个空间的 agents 名单里（null = 全部）
      if (a === 'claude' ? (Array.isArray(ctx.agents) && !ctx.agents.includes('claude')) : !driverAvailable(ctx, d)) return null;
      const mine = spaceFor(ctx, myCwd);
      if (!mine || (Array.isArray(mine.agents) && !mine.agents.includes(a))) return null;
      let theirCwd = cwdOf(ctx, a, sid);
      // 找不到这个会话就是找不到（locateSessionProject 找不到时会回默认项目，审查 K4）
      if (!theirCwd && a === 'claude') { try { theirCwd = claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid)?.project?.path || ''; } catch {} }
      const theirs = theirCwd ? spaceFor(ctx, theirCwd) : null;
      if (mine && theirs && samePath(mine.path, theirs.path)) return { sid, agent: a };
    }
  } catch (e) { console.log('[family] 解析会话出错：', e && e.message); }
  return null;
}
// 点名的 <agent>:<id>（sendFor 的 direct，S6 的 chat.send 用）：格式对、不是自己、那一家这个身份能用就认；会话存不存在由调用方先查
export function directTarget(ctx, me, to) {
  const m = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/.exec(String(to || '').trim());
  if (!m || m[2] === me) return null;
  const [, a, sid] = m;
  if (!idReOf(a).test(sid)) return null;
  if (a === 'claude') return Array.isArray(ctx.agents) && !ctx.agents.includes('claude') ? null : { sid, agent: a };
  const d = driverFor(a);
  return d && driverAvailable(ctx, d) ? { sid, agent: a } : null;
}
