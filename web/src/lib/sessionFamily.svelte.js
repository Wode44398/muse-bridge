// 会话派生与会话间消息的前端一侧（服务端 src/runtime/session-family.mjs）。
//  · parseSessionText：用户气泡的正文里认出服务端拼的信封——
//      <session-message from name title relation [kind="brief"]>正文</session-message>   另一个会话发来的话 / 父会话派的任务
//      <side-sessions-event> … <note from name title status>开头 400 字</note> … </side-sessions-event>   子会话汇报
//      <cross-session-message from from-name from-session source>正文</cross-session-message>   官方 Claude Desktop / 终端会话发来的（session-peers.mjs）
//      <session-hint>…</session-hint>   只给模型看的提示，界面上不显示
//      <group-board group rev>…</group-board>   规划者被唤醒时附的工作笔记，界面上不显示（12-06）
//    其余文字（用户自己打的字，攒着的会话消息会附在它后面）照常当气泡。
//    信封里的 agent / call 只在一端不是 Claude 时带；note 带 receipt="1" 的是回执（你发出的消息对方这一轮处理完了）。
//    解析本身在 lib/collab/envelope.js（四个分页共用，四家都认），这里经 ./sessionFamily/envelopes.js 转调。
//  · 会话引用：工具行 / 卡片要跳到「标题叫 X 的子会话」「name 叫 y 的会话」——按侧栏会话列表（ClaudePage 注册进来）
//    与本轮流里的 family_link 事件解析成会话 id。
//    跨 agent（12-06）：链接记下是哪一家；别家的会话一律经 lib/collab/open.js 的 openAgentSession 进那一家的分页，
//    Claude 自己的照旧在本页 openSession（Claude ⇄ Claude 的行为不变）。侧栏挂别家子会话用的数据（GET /api/collab/family）也在这里。
//  · 「Claude 发起新会话」的卡（2026-10-20，对齐官方 Desktop 3.1623；服务端 session-proposals.mjs / routes/session-collab.mjs）：
//    collab.proposals 按 task_xxxxxxxx 记 offer 卡 / 提议卡 / 直接开始档的「已开始」卡，工具行按 toolUseId 对上。
//    三路来源：GET /api/claude/proposals（打开会话时）、总线 {type:'proposal'}（权威，多设备同步）、
//    本轮流里的 offer / offer_answer / proposal / family_link 帧（只往前推状态，attach 重放旧帧不会把卡拨回去）。
//  · 跨会话消息「待你确认」（设置 crossSessionInbound = hold）：collab.holds[会话] = 扣着的消息，总线 {type:'peer_hold'}，
//    hello.peerHolds 重连对账；别的会话里新扣下的给个轻提示，侧栏「等你」小点走服务端顺带推的 question 帧。
import { api } from './api.js';
import { busOn } from './bus.js';
import { session, ui, screenOn } from './state.svelte.js';
import { isProjectView } from './permissions.svelte.js';
import { t } from './i18n.js';
import { parseTarget, linkOfFamily, findLink, autoLinkForTool, spawnLinkForTool } from './sessionFamily/targets.js';

// 信封：hasSessionEnvelope / parseSessionText（看板块认出来、不进卡片）、agentOfPart、openableFrom
export { hasSessionEnvelope, parseSessionText, agentOfPart, openableFrom } from './sessionFamily/envelopes.js';

// 任务说明里的「【背景】/【任务】」小标题拆成段落（父会话派任务时服务端这样拼）
export function briefSections(body) {
  const out = [];
  const re = /【(背景|任务)】\s*([\s\S]*?)(?=【(?:背景|任务)】|$)/g;
  let m;
  while ((m = re.exec(body))) out.push({ label: m[1], text: m[2].trim() });
  return out.length ? out : [{ label: '', text: body }];
}

// —— 会话引用 ——
// 本端看到过的链接（统一形状见 ./sessionFamily/targets.js）：{ parent, child, title, name, agent, toolUseId?, auto?, task? }。
// 两路来源，先后不定：本轮流里的 family_link 帧（spawn 返回后才发，带 toolUseId / auto / task）与总线 family 事件
//（spawn 里登记时同步发，所以通常先到；新服务端带 toolUseId）。同一条链接后到的字段合并进去，不另起一条。
// 别家的会话 id 晚到（pending）时，帧先记一条没有 child 的，等总线事件补：先按 toolUseId 精确对，
// 对不上（老服务端没带）才按「父会话 + 那一家 + 标题」，而且只在恰好一条候选时才补——同标题的两条宁可等帧，不猜。
const store = $state({ links: [] });
let source = () => [];
export function setSessionSource(fn) { source = typeof fn === 'function' ? fn : () => []; }
const foreignAgent = (a) => !!a && a !== 'claude';
const LINK_KEYS = ['parent', 'title', 'name', 'toolUseId', 'task'];
function mergeLink(l, rec) {
  for (const k of LINK_KEYS) if (!l[k] && rec[k]) l[k] = rec[k];
  if (!l.child && rec.child) l.child = rec.child;
  if (rec.auto) l.auto = true;
  if (!l.agent && rec.agent) l.agent = rec.agent;
  // 同一次调用先记下的那条 pending（没有 child）已经并进来了：摘掉，免得按 toolUseId 找到两条
  if (l.toolUseId && l.child) {
    const dup = store.links.findIndex((x) => x !== l && !x.child && x.toolUseId === l.toolUseId);
    if (dup >= 0) store.links.splice(dup, 1);
  }
}
function upsertLink(rec) {
  let hit = rec.child ? store.links.find((l) => l.child === rec.child) : null;
  if (!hit && rec.toolUseId) hit = store.links.find((l) => l.toolUseId === rec.toolUseId && (!l.child || !rec.child || l.child === rec.child));
  if (!hit && foreignAgent(rec.agent) && rec.title) {
    // 按标题退回：一边有 child、一边没有，同父会话、同一家、同标题，而且恰好一条
    const cands = store.links.filter((l) => l.parent === rec.parent && l.agent === rec.agent && l.title === rec.title
      && (rec.child ? !l.child && (!rec.toolUseId || !l.toolUseId) : l.child && !l.toolUseId));
    if (cands.length === 1) hit = cands[0];
  }
  if (hit) { mergeLink(hit, rec); return; }
  if (!rec.child && !(foreignAgent(rec.agent) && rec.toolUseId)) return;   // 没有 id 的只记别家的、带调用号的
  store.links.push(rec);
}
const linkRec = (ev, parent) => ({
  parent: parent || '', child: ev.child || '', title: ev.title || '', name: ev.name || '',
  ...(foreignAgent(ev.agent) ? { agent: ev.agent } : {}),
  ...(ev.toolUseId ? { toolUseId: ev.toolUseId } : {}), ...(ev.auto ? { auto: true } : {}), ...(ev.task ? { task: ev.task } : {}),
});
export function noteFamilyLink(ev) {
  if (!ev) return;
  // 从卡片 / 直接开始档开出来的：卡片当场切到「已开始」（总线那帧稍后到，权威值以它为准）
  if (ev.child && ev.task) noteProposal({ id: ev.task, status: 'started', child: ev.child, ...(ev.toolUseId ? { toolUseId: ev.toolUseId } : {}), ...(ev.auto ? { auto: true } : {}) }, { weak: true });
  upsertLink(linkRec(ev, ev.parent));
}
// 总线 family 事件里的子会话：{ sessionId: 父会话, child, title, agent?, toolUseId? }。别家的一直记；Claude ⇄ Claude 的（不带 agent）
// 也记——不是本页发起的那一轮（规划者被回报唤醒后再派活、别的客户端发的）没有 family_link 帧，派出卡要靠这一条按 toolUseId
// 认出开出来的是哪条会话，否则那一项要等刷新才并进卡。「被别家派活开出来的 Claude 会话」自己登记的那一帧（sessionId 就是 child）不算父子。
// 带 gone 的是移出（会话删了、或用户移出会话树）：不是新开的，不记；已有的那条留着，对话里的派出卡是历史，照样要点得开。
function noteBusFamily(ev) {
  if (!ev.child || !ev.sessionId || ev.child === ev.sessionId) return;
  if (ev.agent && !foreignAgent(ev.agent)) return;
  if (ev.gone) return;
  upsertLink(linkRec({ ...ev, name: '' }, ev.sessionId));
}

const list = () => { try { return source() || []; } catch { return []; } };
const claudeLinks = () => store.links.filter((l) => l.child && !foreignAgent(l.agent));
export function sessionById(id) { return id ? list().find((s) => s.id === id) || null : null; }
/** 项目对话（运行档位 › 项目）：会话列表带 shape，当前会话再看权限视图 / 刚开出来时转记的草稿形态。它的子会话叫讨论串。 */
export function projectSession(id) { return !!id && (sessionById(id)?.shape === 'project' || isProjectView(id)); }
export function sessionTitle(id, fallback = '') {
  const s = sessionById(id);
  if (s && s.title) return s.title;
  const l = store.links.find((x) => x.child && x.child === id) || peerFamily.links.find((x) => x.child === id);
  return (l && l.title) || fallback;
}

// 父会话里「标题叫 title 的 Claude 子会话」：先看本端流里的 family_link，再按会话列表的 spawnedBy + 标题
export function childByTitle(parentId, title) {
  if (!title) return '';
  const l = claudeLinks().filter((x) => x.title === title && (!parentId || x.parent === parentId)).at(-1);
  if (l) return l.child;
  const hit = list().filter((s) => s.title === title && (!parentId || s.spawnedBy === parentId));
  return hit.length ? hit[0].id : '';
}

// send_message / read_session 的 to：id / name / "parent"（只认 Claude 自己的会话）
export function resolveSessionRef(currentId, to) {
  const v = String(to || '').trim();
  if (!v) return '';
  const all = list();
  if (v === 'parent') { const me = all.find((s) => s.id === currentId); return (me && me.spawnedBy) || ''; }
  if (all.some((s) => s.id === v)) return v;
  const l = claudeLinks().find((x) => x.name === v);
  if (l) return l.child;
  if (v.length >= 8) { const p = all.find((s) => s.id.startsWith(v)); if (p) return p.id; }
  return '';
}

/**
 * 工具行上的会话引用 → 点了去哪（跨 agent，12-06）：
 *   { agent, id }（agent 为四家之一）| { group }（'grp_…'：显示组的目标，不可点）| { call }（'call_…'：只显示）| null
 * ref = toolVerbs 给的 sessionRef：{ title, agent? }（start_session）或 { to }（send_message 等）；toolUseId = 这一行工具调用的 id。
 * 开出来的别家会话先按 toolUseId 精确对（本端链接、再 /api/collab/family 的链接——重开历史后靠它）；
 * 按标题回退只在同一家里找：没写 agent / 写的 claude 只认 Claude 自己的会话，写了别家只认那一家的。
 */
export function sessionTarget(currentId, ref, toolUseId = '') {
  if (!ref) return null;
  const peers = peerFamily.links;
  if (ref.title) {
    if (toolUseId) {
      const byCall = (x) => x.child && x.toolUseId === toolUseId && foreignAgent(x.agent);
      const l = store.links.find(byCall) || peers.find(byCall);
      if (l) return { agent: l.agent, id: l.child };
    }
    const want = ref.agent || '';
    if (!foreignAgent(want)) { const id = childByTitle('', ref.title); return id ? { agent: 'claude', id } : null; }
    const l = findLink(store.links.filter((x) => x.child && x.agent === want), { title: ref.title, parent: currentId, agent: want })
      || findLink(peers.filter((x) => x.agent === want), { title: ref.title, parent: currentId, agent: want });
    return l ? { agent: l.agent, id: l.child } : null;
  }
  const tg = parseTarget(ref.to);
  if (!tg) return null;
  if (tg.kind === 'group') return { group: tg.id };
  if (tg.kind === 'call') return { call: tg.id };
  if (tg.kind === 'session') return { agent: tg.agent, id: tg.agent === 'claude' ? (resolveSessionRef(currentId, tg.id) || tg.id) : tg.id };
  const id = resolveSessionRef(currentId, ref.to);
  if (id) return { agent: 'claude', id };
  if (tg.kind !== 'name') return null;
  const l = findLink(store.links.filter((x) => x.child && foreignAgent(x.agent)), { name: tg.value, parent: currentId })
    || findLink(peers.filter((x) => foreignAgent(x.agent)), { name: tg.value, parent: currentId });
  return l ? { agent: l.agent, id: l.child } : null;
}

/**
 * 「直接开始」档自动开的别家会话（family_link 带 auto、没有卡片台账号）：给 start_session 工具行一张「已开始」卡。
 * 不进提议台账，形状照卡片：{ id, kind: 'peer', status: 'started' | 'starting', child, title, agent, toolUseId }。
 */
export function autoStartForTool(toolUseId) {
  // 本轮流里没有（重开历史）：从侧栏那份别家链接里按 toolUseId 补（服务端带了 toolUseId / auto 才有；老服务端照旧退成工具行）
  const l = autoLinkForTool(store.links, toolUseId) || autoLinkForTool(peerFamily.links, toolUseId);
  if (!l) return null;
  return { id: 'peer:' + toolUseId, kind: 'peer', status: l.child ? 'started' : 'starting', child: l.child, title: l.title, agent: l.agent, toolUseId };
}

/**
 * 没有卡的 start_session（用户明说的那种）开出来的会话：按 toolUseId 对本轮流里的 family_link、再对 /api/collab/family 的链接
 *（重开历史后靠它）。对上了 → { agent, child, title }，派出卡里多一行；对不上（老服务端没带 toolUseId）回 null，照旧是工具行。
 */
export function spawnedForTool(toolUseId) {
  const l = spawnLinkForTool(store.links, toolUseId) || spawnLinkForTool(peerFamily.links, toolUseId);
  return l ? { agent: l.agent || 'claude', child: l.child, title: l.title || '' } : null;
}

// —— 跨 agent ——
// 信封 / 相关会话卡 / 工具行上别家的会话：一律进那一家的分页的那条会话（lib/collab/open.js 的 openAgentSession；
// 12-06 定：Antigravity 也不再开本页的预览栏）。Claude 自己的照旧在本页 openSession。
// 反方向（dimensio 里点了 Claude 会话）由 HarnessPage 接 dimensio:open-session 事件。
export async function openDimensioSession(id) {
  if (!id) return;
  if (!screenOn('harness')) { showToast(t('此分页未向你开放')); return; }
  ui.hxOpenSession = id;
  const { goto } = await import('./pageMorph.js');
  await goto('harness');
}
export async function openClaudeSession(id) {
  if (!id) return;
  if (!screenOn('claude')) { showToast(t('此分页未向你开放')); return; }
  const { goto } = await import('./pageMorph.js');
  await goto('claude');
  const { openSession } = await import('./chat.svelte.js');
  await openSession(id);
}
/** 打开相关会话：agent 为 ''（同一家）/ 'claude' 的在本页打开，别家的进那一家的分页。 */
export function openFamilySession(id, agent) {
  if (!id) return Promise.resolve();
  if (foreignAgent(agent)) return import('./collab/open.js').then((m) => m.openAgentSession({ agent, sessionId: id }));
  return import('./chat.svelte.js').then((m) => m.openSession(id));
}

// —— 侧栏挂别家的子会话：GET /api/collab/family?agent=claude（一端是 Claude 的父子关系）——
// 侧栏挂着时才拉（usePeerFamily 计数），总线 family 事件到了去抖重拉，重连（hello）也重拉。
// 老服务端没有这个接口、或这个身份没开协作（401 / 403 / 404）：先不问，等下一次 hello（重连、换账号）再试
//（同 lib/collabFamily.svelte.js 的口径）。
export const peerFamily = $state({ links: [] });
let peerUsers = 0, peerOff = false, peerTimer = 0, peerSeq = 0;
async function loadPeerFamily() {
  if (peerOff || !peerUsers) return;
  const seq = ++peerSeq;
  try {
    const r = await api.get('/api/collab/family?agent=claude');
    if (seq !== peerSeq) return;
    const links = ((r && r.links) || []).map(linkOfFamily).filter(Boolean);
    peerFamily.links = links;
  } catch (e) {
    if (e && [400, 401, 403, 404].includes(e.status)) { peerOff = true; peerFamily.links = []; }
  }
}
function peerSoon() {
  if (!peerUsers || peerOff) return;
  clearTimeout(peerTimer);
  peerTimer = setTimeout(loadPeerFamily, 400);
}
/** 当场重拉一次（刚在侧栏移出了一条：不等总线事件，事件流断着时那一行也得消失）。 */
export const reloadPeerFamily = () => loadPeerFamily();
/** 侧栏挂载时调一次，返回撤销函数。 */
export function usePeerFamily() {
  peerUsers++;
  if (peerUsers === 1) loadPeerFamily();
  let done = false;
  return () => { if (done) return; done = true; peerUsers = Math.max(0, peerUsers - 1); if (!peerUsers) clearTimeout(peerTimer); };
}

// 会话信息面板：同一棵树里的会话（来自 /api/claude/session-rail 的 family）。值是字典键，显示处 t(REL_LABEL[x]) 再翻
export const REL_LABEL = { parent: '父会话', child: '子会话', sibling: '兄弟会话', linked: '相关会话' }; // i18n-ignore

// —— 「Claude 发起新会话」的卡 ——
// live：哪些会话此刻在跑（总线 hello.runs / run.start / run.end）——「已开始」卡判子会话在不在干活。
// 侧栏列表（setSessionSource）在分屏格 / 独立窗口里没有，不能只靠它。
export const collab = $state({ proposals: {}, holds: {}, live: {} });
const TASK_RE = /^task_[0-9a-f]{8}$/;
// 状态只往前走（流里的旧帧重放时不拨回去）；start_failed / unanswered 之后用户还能再点开始，由权威来源改回 starting
const RANK = { pending: 0, accepted: 1, starting: 2 };
const rank = (st) => (st in RANK ? RANK[st] : 3);
const LIVE = new Set(Object.keys(RANK));   // 还没结局的卡

/** 合并一张卡。weak = 来自本轮流里的帧：只补没有的字段、状态只往前推；否则（接口 / 总线）照单全收。 */
export function noteProposal(p, { weak = false } = {}) {
  if (!p || !TASK_RE.test(String(p.id || ''))) return;
  const cur = collab.proposals[p.id];
  if (!cur) { collab.proposals[p.id] = { status: 'pending', ...p }; return; }
  if (!weak) { Object.assign(cur, p); if (!('qid' in p)) delete cur.qid; return; }
  for (const [k, v] of Object.entries(p)) {
    if (k === 'status') { if (rank(v) > rank(cur.status)) cur.status = v; }
    else if (cur[k] === undefined || cur[k] === '' || cur[k] === null) cur[k] = v;
  }
}

/** 本轮流里的卡片帧（chat.svelte.js 转来）。 */
export function noteCollabEvent(ev) {
  if (!ev) return;
  if (ev.type === 'offer') {
    noteProposal({ id: ev.taskId, kind: 'offer', status: 'pending', qid: ev.qid, title: ev.title || '', toolUseId: ev.toolUseId || '', parent: ev.sessionId || '', asked: ev.asked || '' }, { weak: true });
  } else if (ev.type === 'offer_answer') {
    noteProposal({ id: ev.taskId, status: ev.status || 'dismissed' }, { weak: true });
  } else if (ev.type === 'proposal' && ev.proposal) {
    noteProposal({ ...ev.proposal, kind: ev.proposal.kind === 'offer' ? 'offer' : 'own' }, { weak: true });
  }
}

// 一次 start_session 正常只对应一张卡（服务端保证）；旧数据里万一有两条，取最新的那条
export function proposalForTool(toolUseId) {
  if (!toolUseId) return null;
  let hit = null;
  for (const p of Object.values(collab.proposals)) if (p.toolUseId === toolUseId && (!hit || (p.createdAt || 0) >= (hit.createdAt || 0))) hit = p;
  return hit;
}

// 打开会话时拉一次它名下的卡（历史重开、别的设备上答过的都靠这里对上）
const loaded = new Map();   // 会话 id -> Promise
export function loadProposals(sid, { force = false } = {}) {
  if (!sid) return Promise.resolve();
  if (!force && loaded.has(sid)) return loaded.get(sid);
  const pr = api.get('/api/claude/proposals?session=' + encodeURIComponent(sid))
    .then((r) => { for (const p of (r && r.items) || []) noteProposal(p); })
    .catch(() => { loaded.delete(sid); });   // 没权限（普通注册用户）/ 离线：不缓存失败，下次再试
  loaded.set(sid, pr);
  return pr;
}

const errText = (e) => (e?.body && typeof e.body === 'object' ? (e.body.error || e.body.message) : '') || e?.message || '';

/** offer 卡上的选择：new_session / here / always_new / always_here（走 /api/answer，服务端 waitForAnswer 在等）。 */
export async function answerOffer(p, choice) {
  if (!p || !p.qid || p.busy) return { ok: false };
  p.busy = true;
  try { await api.answer(p.qid, { choice }); return { ok: true }; }
  catch (e) { p.error = errText(e); return { ok: false, error: p.error }; }
  finally { p.busy = false; }
}

/** 卡片上点「开始」（一张或「全部开始」）。useWorktree 只对单张生效（「选项」里改的）。 */
export async function startProposals(ids, { useWorktree } = {}) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => TASK_RE.test(String(id)));
  if (!list.length) return { ok: false };
  for (const id of list) { const p = collab.proposals[id]; if (p) { p.busy = true; p.error = ''; } }
  try {
    const r = await api.post('/api/claude/proposal/start', {
      ...(list.length === 1 ? { taskId: list[0] } : { ids: list }),
      ...(list.length === 1 && typeof useWorktree === 'boolean' ? { useWorktree } : {}),
    });
    for (const x of (r && r.results) || []) {
      if (x.proposal) noteProposal(x.proposal);
      const p = collab.proposals[x.id];
      if (p && !x.ok && x.error) p.error = x.error;
    }
    return r || { ok: false };
  } catch (e) {
    const err = errText(e);
    for (const x of (e?.body && e.body.results) || []) if (x.proposal) noteProposal(x.proposal);
    for (const id of list) { const p = collab.proposals[id]; if (p) p.error = err; }
    return { ok: false, error: err };
  } finally {
    for (const id of list) { const p = collab.proposals[id]; if (p) p.busy = false; }
  }
}

/** 卡片右上 X：忽略这条建议。 */
export async function dismissProposal(id) {
  const p = collab.proposals[id];
  if (!p || p.busy) return;
  p.busy = true;
  try { const r = await api.post('/api/claude/proposal/dismiss', { taskId: id }); if (r && r.proposal) noteProposal(r.proposal); }
  catch (e) { if (e?.body && e.body.proposal) noteProposal(e.body.proposal); else p.error = errText(e); }
  finally { p.busy = false; }
}

// —— 跨会话消息「待你确认」——
let holdsOff = false;   // 不是主机管理员（接口 401/403）：这条通道没有，别每切一个会话都问一次
export function loadPeerHolds(sid) {
  if (!sid || holdsOff) return;
  api.get('/api/claude/peer-hold?session=' + encodeURIComponent(sid))
    .then((r) => { collab.holds[sid] = Array.isArray(r && r.items) ? r.items : []; })
    .catch((e) => { if (e && (e.status === 401 || e.status === 403)) holdsOff = true; });
}
/** action：accept = 投递给这个会话；refuse = 拒收（整批）。 */
export async function resolvePeerHolds(sid, action) {
  try { await api.post('/api/claude/peer-hold', { session: sid, action }); collab.holds[sid] = []; return { ok: true }; }
  catch (e) { return { ok: false, error: errText(e) }; }
}

// 别的会话里刚扣下一条（当前打开的会话有横条，不用提醒）：轻提示一下——停放的 CLI 15 分钟到点退出，扣着的就作废了。
// 侧栏那个会话的「等你」小点由服务端顺带推的 question 帧点亮。
const showToast = (text) => { import('./toast.svelte.js').then((m) => m.showToast(text)).catch(() => {}); };
const notifyKind = (kind, opts) => { import('./notify.js').then((m) => m.notifyKind(kind, opts)).catch(() => {}); };
const srcLabel = (x) => (x.source === 'desktop' ? t('Claude Desktop 会话') : x.source === 'terminal' ? t('终端会话') : t('另一个 Claude 会话'));
function noteHolds(sid, items) {
  const prev = new Set((collab.holds[sid] || []).map((x) => x.uuid));
  collab.holds[sid] = items;
  const fresh = items.filter((x) => !prev.has(x.uuid));
  if (fresh.length) {
    const x = fresh[fresh.length - 1];
    const body = t('来自 {name}（{src}）的消息待确认', { name: x.name || t('未命名会话'), src: srcLabel(x) });
    if (sid !== session.id) showToast(body);
    // 人不在页面上（标签页藏着 / 窗口最小化）也得知道：走「Claude 提问」那一类系统通知，按消息去重；正看着这个会话时不弹
    notifyKind('question', { body, watching: sid === session.id && ui.screen === 'claude' && !document.hidden, tag: 'peer:' + x.uuid, force: true });
  }
}

busOn((ev) => {
  if (!ev || !ev.type) return;
  if (ev.type === 'proposal' && ev.proposal) noteProposal(ev.proposal);
  else if (ev.type === 'peer_hold' && ev.sessionId) noteHolds(ev.sessionId, Array.isArray(ev.items) ? ev.items : []);
  else if (ev.type === 'run.start' && ev.sessionId) collab.live[ev.sessionId] = true;
  else if (ev.type === 'run.end' && ev.sessionId) delete collab.live[ev.sessionId];
  // 只有带 agent 的（跨 agent 的登记、接任改挂）才可能改动别家的父子关系；Claude ⇄ Claude 的派生不带它，侧栏列表自己会重拉
  else if (ev.type === 'family') { noteBusFamily(ev); if (ev.agent && ev.child) peerSoon(); }
  if (ev.type === 'hello') {
    peerOff = false;
    peerSoon();
    collab.live = Object.fromEntries((ev.runs || []).filter((r) => r && r.sessionId).map((r) => [r.sessionId, true]));
    // 重连：断开期间的卡片变化补一遍——只当场重拉当前会话和还有卡没结局的会话（只有它们可能在断线期间变）；
    // 其余打开过的标成过期、下次打开时再拉（手机一页里来回切过几十个会话，每次切回前台不再一齐打出几十个请求）
    const busy = new Set(Object.values(collab.proposals).filter((p) => p.parent && LIVE.has(p.status)).map((p) => p.parent));
    for (const sid of [...loaded.keys()]) {
      if (sid === session.id || busy.has(sid)) loadProposals(sid, { force: true });
      else loaded.delete(sid);
    }
    // 「待你确认」：hello 带了快照（新服务端、领头实例）就整份对账；没带（同源跟随实例拿到的是缓存的 hello）就把看过的会话重拉一遍
    if (ev.peerHolds && typeof ev.peerHolds === 'object') {
      for (const sid of Object.keys(collab.holds)) if (!ev.peerHolds[sid]) collab.holds[sid] = [];
      for (const [sid, items] of Object.entries(ev.peerHolds)) collab.holds[sid] = Array.isArray(items) ? items : [];
    } else {
      for (const sid of Object.keys(collab.holds)) loadPeerHolds(sid);
    }
  }
});
