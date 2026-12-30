// 会话协作内核·外部入口（从 runtime/session-family.mjs 拆出，纯搬动）：
// 老扩展兼容口 registerFamilyAgent、别家会话里真人发话（familyForeignUserTurn）、dimensio 等别家调进来的
// spawnFromForeign / deliverFromForeign / foreignState / foreignInfo，以及批量问会话（infoFor）。
import { driverAvailable } from '../../collab/drivers.mjs';
import { newCall, updateCall, callById, callsOf, peersOf, callAgentOf, isCollecting, CALL_RE } from '../../collab/calls.mjs';
import { NOTE_CHARS, REPORT_CHARS, withArtifacts, MAX_MSG, PARENT_AGENT_RE, LOOSE_SID_RE, load, enabled } from './state.mjs';
import { idReOf, familyLink, relationOf, agentOf, driverFor, resolveTargetEx } from './links.mjs';
import { stateOf, titleOf, reportOf, rowState, linkedSessions } from './status.mjs';
import { needOf, needLine } from '../../collab/need.mjs';
import { familyAgentTurnStart } from './turn.mjs';
import { watchTurn } from './needs.mjs';
import { insertRunning, push, RETRY_MS, scheduleWake, wake } from './wake.mjs';
import { depthIn } from './limits.mjs';
import { openSessionFor } from './spawn.mjs';
import { deliverLocal } from './send.mjs';
import { noteTargetAfterReparent } from './reparent.mjs';

// —— 别家 agent 的会话（12-05 起统一经协作驱动，见文件头）——
// 老扩展兼容口（整分支审查 N）：装在数据目录的老版 agy / Codex 扩展在模块顶层调 registerFamilyAgent('<agent>', adapter)，
// 新核心已改走协作驱动（collab/drivers.mjs registerCollabDriver）。这里只留个空壳让老扩展照常加载：不登记、不抛错，
// 记一行日志说明它的跨 agent 协作在新核心上不生效（等扩展升级到带 collab.mjs 驱动的版本）。返回值同老口（注销函数）。
const legacyFamilyAgents = new Set();
export function registerFamilyAgent(name, _adapter) {
  const n = String(name || '');
  if (!legacyFamilyAgents.has(n)) {
    legacyFamilyAgents.add(n);
    console.log(`[family] 扩展「${n}」还在用老接口 registerFamilyAgent：新核心改走协作驱动，这个扩展的跨 agent 协作先不生效（升级扩展即可）`);
  }
  return () => {};
}
/** 那个 agent 的会话里真人发了一条（老名）：= familyAgentTurnStart(ctx, <它是哪家的>, sid, { user: true })。 */
export function familyForeignUserTurn(ctx, sid) {
  if (!enabled(ctx) || !sid) return;
  familyAgentTurnStart(ctx, agentOf(ctx, sid), sid, { user: true });
}

/** 这一家是不是 dimensio（老名，session-tools 用）= agentOf(ctx, sid) === 'dimensio'。 */
export function isDimensio(ctx, sid) {
  return enabled(ctx) && !!sid && agentOf(ctx, sid) === 'dimensio';
}
/** 这个身份现在能不能碰 dimensio 会话（老名）= dimensio 的驱动登记着、而且这个身份能用。 */
export function dimensioAvailable(ctx) {
  return driverAvailable(ctx, driverFor('dimensio'));
}

// 以下四个由 dimensio 扩展的 /agent/family/* 调（modules/dimensio/server/routes/family.mjs）：ctx / identity 是那个 dimensio 实例的身份
// （成员实例只能是那个成员本人：碰得到的只有他自己的会话）。12-05 起「哪方是外部」按 agentOf 判，对方可以是 bridge 这边任意一家。

/**
 * dimensio 会话开一个 bridge 这边的会话（老名）。agent = 目标那一家（缺省 claude）；model / effort / cwd 可选
 *（model 路由已按 Claude 认的模型 id 校验过；开别家时交给那家的 normalize）。
 */
// depth：发起会话在 harness 看来的层数（层数协议，1–64，其余当没给）；waitFinal：开别家时不回 pending、等最终结果（路由用，
// 最多 WAIT_FINAL_MS = 120 秒，harness 那边的请求时限 150 秒；见 openForeign）
export function spawnFromForeign(ctx, identity, { parent, parentTitle = '', parentName = '', title, prompt, background = '', project, name, model, effort, agent = 'claude', cwd = '', depth = 0, waitFinal = false }) {
  return openSessionFor(ctx, identity, { agent: 'dimensio', sid: parent, cwd, title: parentTitle, name: parentName, depth: depthIn(depth) }, { agent: agent || 'claude', title, prompt, background, project, name, model, effort, waitFinal: waitFinal === true });
}

// 收件箱在自己那边的那一家（dimensio），它的轮收尾不经 turn.mjs 的 closeCalls：调用在它的汇报 / 回执 / 「只结案」到达时在这里结。
// 口径同 closeCalls：轮数加一、记结局与收尾时刻；用户中途插过话的记 userTouched。
const OPEN_STATES = ['starting', 'running', 'held'];
function closeForeignCall(ctx, c, { status, text, user = false }) {
  try {
    updateCall(ctx, c.id, { state: status, turns: (c.turns || 0) + 1, endedAt: Date.now(), result: String(text).slice(0, NOTE_CHARS), ...(user ? { userTouched: true } : {}) });
  } catch (e) { console.log('[family] 结案调用出错：', e && e.message); }
}
// parent 发给 child、还开着的最新一条消息调用的 id；没有回 ''
function openFromParent(ctx, parent, child) {
  try {
    for (const c of callsOf(ctx, { sid: child })) {   // 新的在前
      if (c.kind === 'message' && c.from && c.from.sid === parent && c.to && c.to.sid === child && OPEN_STATES.includes(c.state)) return c.id;
    }
  } catch {}
  return '';
}
// to 发给 from、要回执、还开着的那条调用：回执、「只结案」、汇报另带的调用号都按这一条认。对不上回 null
function openReceiptCall(ctx, call, from, to) {
  if (!CALL_RE.test(String(call || ''))) return null;
  const c = callById(ctx, call);
  return c && c.receipt && c.from.sid === to && c.to.sid === from && OPEN_STATES.includes(c.state) ? c : null;
}

// 子会话在跑时被移出会话树：它收尾的汇报要拒收，但开它的那次调用只有这一次机会结案，不结就一直显示在运行。
// 只认 to 开出 from 的那一次；消息调用另有回执与「只结案」两条路
function closeSpawnOf(ctx, fa, call, from, to, { status, text, user }) {
  const c = CALL_RE.test(String(call || '')) ? callById(ctx, call) : null;
  if (c && !c.receipt && c.from.sid === to && c.to.sid === from && c.to.agent === fa && OPEN_STATES.includes(c.state)) closeForeignCall(ctx, c, { status, text, user });
}

/**
 * 外部 agent（缺省 dimensio）的会话发来的消息 / 汇报 / 回执。只认有关系的：父子、兄弟，或调用台账里有往来的。
 * note 的放行条件：来自我的子会话（汇报）；或者台账里有一条从 to 发给 from、还开着的回执调用（call 给了那条的 id = 回执）。
 * 子会话的汇报另可带（S5c）：driver = 'user'（那一轮用户插过手）；notice = 用户自己在子会话里聊的一轮（安静通报：不唤醒、同一个子会话只留最新一条）。
 * settle（12-06）= 只结案：对方这一轮处理掉了 to 发给它的那条消息（call），但不另发回执——发信方是它的父会话（汇报 / 通报已经带到），
 * 或者它这一轮主动回过话。只记台账，不进收件箱、不唤醒。cover = 'report'：harness 注明这条是被「它给父会话的汇报」覆盖的。
 * 子会话的汇报另带一个调用号（不是开它的那次）时：它这一轮答的是 to 发给它的那条消息，照汇报送、那条调用一并结掉。
 */
export async function deliverFromForeign(ctx, identity, { from, fromName = '', fromTitle = '', to, kind = 'message', text = '', status = 'done', call = '', agent = 'dimensio', notice = false, driver = '', settle = false, cover = '' }) {
  const fa = PARENT_AGENT_RE.test(String(agent || '')) && agent !== 'claude' ? agent : 'dimensio';
  if (kind === 'note') to = noteTargetAfterReparent(ctx, fa, from, to, call);   // 第 4 期：接任改挂过的子会话，对方仍发给原父会话
  if (!enabled(ctx) || !idReOf(fa).test(String(from || '')) || !LOOSE_SID_RE.test(String(to || ''))) return { ok: false, reason: '会话 id 不对' };
  const toAgent = agentOf(ctx, to);
  if (toAgent === fa || !idReOf(toAgent).test(String(to))) return { ok: false, reason: '会话 id 不对' };
  const links = load(ctx).links;
  const lt = links[to], lf = links[from];
  const childNote = !!(lf && lf.agent === fa && lf.parent === to);
  const peer = () => { try { return peersOf(ctx, to).some((p) => p.sid === from && p.agent === fa); } catch { return false; } };
  const related = (lt && lt.parent === from && lt.parentAgent === fa) || childNote || (lt && lf && lf.agent === fa && lt.parent === lf.parent) || peer();
  const st = status === 'failed' || status === 'stopped' ? status : 'done';
  if (kind === 'note' && !childNote && settle !== true && notice !== true) closeSpawnOf(ctx, fa, call, from, to, { status: st, text, user: driver === 'user' });
  if (!related) return { ok: false, reason: '这两个会话没有父子 / 兄弟关系' };
  if (kind === 'note') {
    const asked = openReceiptCall(ctx, call, from, to);   // 这条 note 答的是 to 发给它的哪条消息（没带调用号 / 对不上是 null）
    if (settle === true) {
      if (!asked) return { ok: false, reason: '没有这条待结案的调用' };
      // 例外：harness 说这条是被它给父会话的汇报覆盖的（cover），而发信方是接任改挂过的组员、to 不是它现在的父会话——
      // 那条汇报其实改送了现在的父会话（noteTargetAfterReparent），发消息的这一方什么都没收到：不静默结案，往下照普通回执送给它。
      // 它这一轮主动回过话的、用户自己发起那一轮的（都不带 cover）照旧静默；发消息的那一方已经被删了也照旧静默
      const moved = cover === 'report' && !asked.from.gone && !!(lf && lf.agent === fa && lf.prevParent && lf.parent && lf.parent !== to);
      if (!moved) {
        closeForeignCall(ctx, asked, { status: st, text, user: driver === 'user' });
        return { ok: true, target: to, how: 'settled' };
      }
    }
    const rc = childNote ? null : asked;
    if (!childNote && !rc) return { ok: false, reason: '只有子会话能给父会话汇报' };
    if (childNote) {
      try { const d = driverFor(fa); if (typeof d?.noteState === 'function') d.noteState(ctx, from, false); } catch {}
      // 信封上的调用号 = 这条汇报答的那次（12-09 协作反馈第 1 条）：另带的调用号对得上就是它；否则父会话发给它、还开着的最新一条消息
      //（harness 的汇报只带开它的那次，追问的那条随后由「只结案」结掉）；都没有才是开它的那次
      const ans = (asked && asked.id) || (notice === true ? '' : openFromParent(ctx, to, from)) || lf.call || '';
      // 汇报正文：通报照旧 NOTE_CHARS；汇报给规划者的长一些、补后文提到的文件（harness 给多长就用多长，老 harness 只给 400）
      const body = notice === true ? String(text).slice(0, NOTE_CHARS) : withArtifacts(String(text), REPORT_CHARS);
      const item = { kind: 'note', from, fromAgent: fa, name: lf.name, title: fromTitle || lf.title, status: st, text: body, quiet: st === 'stopped', at: Date.now(), ...(ans ? { call: ans } : {}), ...(driver === 'user' ? { driver: 'user' } : {}) };
      if (notice === true) { push(ctx, to, { ...item, quiet: true, driver: 'user', notice: true }); return { ok: true, target: to, how: 'queued' }; }
      // 开它的那次调用还开着：这条汇报就是它的结局（之后的汇报不再动它，同 Antigravity / Codex 只在头一轮收尾时结）。
      // 不看是谁开的：接任改挂过的组员，开它的是原规划者，汇报送的是现在的父会话，调用照样该结
      if (lf.call) {
        const c = callById(ctx, lf.call);
        if (c && OPEN_STATES.includes(c.state) && c.to.sid === from) closeForeignCall(ctx, c, { status: st, text, user: driver === 'user' });
      }
      // 汇报另带着的调用号（不是开它的那次）：它这一轮答的是 to 发给它的那条消息。两种来历——接任之后现在的父会话追问它
      //（harness 不知道父会话换了人，发来的是带调用号的普通回执）；追问上一轮没来得及送进模型、这一轮才处理（这一轮不算父会话派的，
      // harness 没有汇报可以覆盖它，也发普通回执）。都照汇报送给父会话，同时把那条调用结掉
      if (asked && asked.id !== lf.call) closeForeignCall(ctx, asked, { status: st, text, user: driver === 'user' });
      push(ctx, to, item);
      scheduleWake(ctx, to);
      insertRunning(ctx, to);   // 父会话此刻正在跑：插进它当前这一轮（跨 agent 的汇报都插，同 turnEndedCore ⑤）
      return { ok: true, target: to, how: 'queued' };
    }
    // 有人正等着这条调用的结果（chat.send 带 wait）：只结案——等的人自己拿到了，不再往它这一轮里插一条回执；
    // 发消息的那一方已经被删了（台账里标着 gone）：也只结案，不往一个不在了的会话里投回执、不替它开轮。口径同 closeCalls
    const waited = isCollecting(ctx, rc.id) || rc.from.gone === true;
    updateCall(ctx, rc.id, { state: st === 'done' ? 'done' : st, endedAt: Date.now(), result: String(text).slice(0, NOTE_CHARS), turns: (rc.turns || 0) + 1 });
    if (waited) return { ok: true, target: to, how: 'settled' };
    push(ctx, to, { kind: 'receipt', from, fromAgent: fa, name: fromName || '', title: fromTitle || '', status: st, text: String(text).slice(0, NOTE_CHARS), call: rc.id, at: Date.now() });
    if (!insertRunning(ctx, to)) scheduleWake(ctx, to);
    return { ok: true, target: to, how: 'queued' };
  }
  // 消息：记一条调用（跨 agent，要回执：对方这一轮收尾时经 driver.note 回过去）
  let c = null;
  try { c = newCall(ctx, { kind: 'message', from: { agent: fa, sid: from, title: fromTitle || (lf && lf.title) || '', name: fromName || (lf && lf.name) || '' }, to: { agent: toAgent, sid: to, title: (lt && lt.title) || '', name: (lt && lt.name) || '' }, brief: { title: '', text: String(text).slice(0, MAX_MSG) }, receipt: true, state: 'running' }); } catch {}
  const item = { kind: 'message', from, fromAgent: fa, fromName: fromName || (lf && lf.name) || '', fromTitle: fromTitle || (lf && lf.title) || (lt && lt.parentTitle) || '', relation: relationOf(ctx, to, from), text: String(text).slice(0, MAX_MSG), at: Date.now(), ...(c ? { call: c.id } : {}) };
  let r;
  if (toAgent === 'claude') r = await deliverLocal(ctx, from, to, item);
  else {
    push(ctx, to, item);
    const w = await wake(ctx, to, { force: false });
    if (!w.ok && w.reason === 'live') scheduleWake(ctx, to, 0, RETRY_MS);
    r = w.ok ? { ok: true, target: to, how: w.how === 'queued' ? 'queued' : w.how === 'inserted' ? 'inserted' : 'woke' }
      : w.reason === 'streak' ? { ok: true, target: to, how: 'held' }
      : w.reason === 'busy' || w.reason === 'live' ? { ok: true, target: to, how: 'queued' } : { ok: false, target: to, reason: w.reason };
  }
  // 对方停在等用户的卡片上：卡片处理之后才读得到这条消息，回执里照实说
  const need = r.ok && (r.how === 'inserted' || r.how === 'queued') ? needOf(ctx, toAgent, to) : null;
  if (need) r = { ...r, waiting: needLine(need) };
  if (c) { try { updateCall(ctx, c.id, r.ok ? (r.how === 'held' ? { state: 'held' } : {}) : { state: 'failed', result: r.reason || '' }); } catch {} }
  return r;
}

/** 外部 agent（缺省 dimensio）告诉这边：它的某个子会话（父会话在 bridge 这边的）开工 / 收工了。 */
export function foreignState(ctx, { sid, working, agent = 'dimensio' }) {
  const l = familyLink(ctx, sid);
  if (!l || !l.agent || l.agent !== agent) return false;
  try { const d = driverFor(l.agent); if (typeof d?.noteState === 'function') d.noteState(ctx, sid, !!working); } catch {}
  if (working) watchTurn(ctx, agent, sid);
  else scheduleWake(ctx, l.parent);
  return true;
}

/**
 * 通用口：问几个会话的情况。caller = { agent, sid?, cwd? }。
 *   · 给了 ids：只答和发起方有关系的——有 sid 时按 resolveTarget 的口径（树内 / 调用往来 / 协作空间里的 <agent>:<id>）；
 *     只给 agent（外部 agent 整体来问，如 dimensio 的 /agent/family/info）时，只答跟那一家的会话有父子关系或调用往来的。
 *     返回 { [id]: { agent, title, state, report } }（最多 20 个）。
 *   · 没给 ids：= linkedSessions(caller.sid)（相关会话列表）。
 */
export async function infoFor(ctx, caller = {}, { ids, reports = true, max = 6000 } = {}) {
  if (!Array.isArray(ids)) return linkedSessions(ctx, caller.sid, { reports });
  if (!enabled(ctx)) return {};
  const out = {};
  const list = ids.slice(0, 20).map((x) => String(x || ''));
  let allowed;
  if (caller.sid) {
    allowed = new Map();
    for (const id of list) { const r = resolveTargetEx(ctx, caller.sid, id, { agent: caller.agent || agentOf(ctx, caller.sid), cwd: caller.cwd }); if (r && r.sid) allowed.set(id, { sid: r.sid, agent: r.agent }); }
  } else {
    const a = caller.agent || 'dimensio';
    const links = load(ctx).links;
    const known = new Set(Object.entries(links).filter(([, l]) => l.parentAgent === a).map(([id]) => id));
    for (const l of Object.values(links)) if (l.agent === a) known.add(l.parent);
    for (const id of list) {
      if (known.has(id)) continue;
      try { if (callAgentOf(ctx, id) && peersOfAgent(ctx, id, a)) known.add(id); } catch {}
    }
    allowed = new Map(list.filter((id) => known.has(id)).map((id) => [id, { sid: id, agent: agentOf(ctx, id) }]));
  }
  for (const [asked, t] of allowed) {
    // 解析时认出的那一家显式带下去（<agent>:<id> 从没往来过的会话，agentOf 会当成 Claude）
    const a = t.agent || agentOf(ctx, t.sid);
    const st = rowState(stateOf(ctx, t.sid, a));
    const need = st.state === 'working' ? needOf(ctx, a, t.sid) : null;
    out[asked] = { agent: a, title: await titleOf(ctx, t.sid, a), ...st, ...(need ? { waiting: needLine(need) } : {}), report: reports ? await reportOf(ctx, t.sid, max, a) : '' };
  }
  return out;
}
const peersOfAgent = (ctx, sid, agent) => peersOf(ctx, sid).some((p) => p.agent === agent);

/** dimensio 来问这边几个会话的标题 / 状态 / 最新回答（老名；只答跟 dimensio 会话有父子关系或调用往来的）。 */
export async function foreignInfo(ctx, ids) {
  const r = await infoFor(ctx, { agent: 'dimensio' }, { ids: Array.isArray(ids) ? ids : [] });
  const out = {};
  for (const [id, v] of Object.entries(r)) out[id] = { title: v.title, state: v.state, report: v.report, ...(v.waiting ? { waiting: v.waiting } : {}) };
  return out;
}
