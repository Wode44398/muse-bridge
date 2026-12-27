// 会话协作内核·改挂（协作第 4 期 G2，接任用，见 design/全agent协作-第4期落地方案.md 第 1.5、9 节）。
// reparentChildren：把一个会话名下的直属子会话改挂到接任者下面（侧栏、汇报、寻址、层数都只认父链接，改挂一处全对）；
// noteTargetAfterReparent：被改挂过的别家子会话，对方（harness）仍按原父会话发来的汇报改送现在的父会话。
import { busPublish } from '../bus.mjs';
import { callById, CALL_RE } from '../../collab/calls.mjs';
import { K, inbox, load, save, enabled } from './state.mjs';
import { idReOf, addLink, ownInboxOf, linkAgent } from './links.mjs';
import { notifyChildState } from './turn.mjs';
import { push } from './wake.mjs';

const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x || '')).filter(Boolean);

/**
 * 接任：把 fromSid 名下的直属子会话改挂到 to = { agent, sid, title } 下面。返回 { ok, moved, adopted, detached, inboxMoved } / { ok:false, reason }。
 *   ① 接任者本来在这棵树里（它的父链往上碰到 fromSid、fromSid 的某个直属子会话、ids 或 orphans 里的会话）：删掉它自己的父链接，
 *      它变成顶层，它的子树原样跟着它；
 *   ② fromSid 名下（给了 ids 就只认 ids 里、确实挂在 fromSid 名下的）除 except 与接任者以外的直属子会话：parent / parentAgent /
 *      parentTitle 换成接任者，记 prevParent = fromSid；title / name / call / depth 不动；
 *      orphans = [{ id, agent?, title?, name?, call?, depth?, kind? }]：原父会话已被删、链接已经没了的，按给的信息重新挂到接任者下面
 *      （同样记 prevParent）；已经有链接的、就是接任者自己的跳过；
 *   ③ moveInbox（缺省开）：fromSid 收件箱里来自这些子会话的汇报、回执搬到接任者的收件箱（消息不搬：那是发给原父会话本人的）；
 *   ④ 原父会话那家收件箱在自己那边（dimensio）：对每个改挂走的子会话补一次 childState(…, false)；
 *   每个改挂的会话发一条 family 总线事件。层数按新位置现算（depthOf 沿父链），链接上记的 depth 照留。
 * 接任者那家收件箱在自己那边（dimensio）本期不支持（harness 收不到不是它自己开的子会话的汇报），直接拒。
 */
export function reparentChildren(ctx, fromSid, to, { ids, except, moveInbox = true, orphans } = {}) {
  if (!enabled(ctx) || !fromSid) return { ok: false, reason: '原父会话无效' };
  const toAgent = linkAgent(to && to.agent);
  const toSid = String((to && to.sid) || '');
  if (!toSid || !idReOf(toAgent).test(toSid) || toSid === fromSid) return { ok: false, reason: '接任者会话 ID 无效' };
  if (ownInboxOf(toAgent)) return { ok: false, reason: '接任者那一家的收件箱在它自己那边，本期不支持接任' };
  const toTitle = String((to && to.title) || '').slice(0, 120);
  const d = load(ctx);
  const links = d.links;
  const childIds = Object.keys(links).filter((id) => links[id].parent === fromSid);
  const orphanList = (Array.isArray(orphans) ? orphans : []).filter((o) => o && typeof o === 'object' && o.id);
  const skip = new Set(asList(except));
  skip.add(toSid);

  // ① 接任者本来在这棵树里：摘下它自己的父链接
  let detached = false;
  const inTree = new Set([fromSid, ...childIds, ...asList(ids), ...orphanList.map((o) => String(o.id))]);
  if (links[toSid]) {
    let cur = links[toSid].parent;
    const seen = new Set([toSid]);
    for (let i = 0; i < 64 && cur && !seen.has(cur); i++) {
      if (inTree.has(cur)) { detached = true; break; }
      seen.add(cur);
      cur = links[cur] ? links[cur].parent : '';
    }
    if (detached) delete links[toSid];
  }

  // ② 直属子会话改挂
  const wanted = ids ? new Set(asList(ids)) : null;
  const moved = [];
  const before = new Map();
  for (const id of childIds) {
    if (skip.has(id) || (wanted && !wanted.has(id)) || !links[id]) continue;
    const l = links[id];
    before.set(id, { ...l });
    l.parent = toSid;
    if (toAgent !== 'claude') l.parentAgent = toAgent; else delete l.parentAgent;
    l.parentTitle = toTitle;
    l.prevParent = fromSid;
    moved.push(id);
  }
  // 原父会话已被删的组员：按给的信息重新挂上
  const adopted = [];
  for (const o of orphanList) {
    const id = String(o.id);
    if (skip.has(id) || links[id]) continue;
    const agent = linkAgent(o.agent);
    if (!idReOf(agent).test(id)) continue;
    addLink(ctx, id, {
      parent: toSid, parentTitle: toTitle, title: o.title || '', name: o.name || '', kind: o.kind,
      ...(agent !== 'claude' ? { agent } : {}), ...(toAgent !== 'claude' ? { parentAgent: toAgent } : {}),
      ...(o.call ? { call: o.call } : {}), ...(o.depth ? { depth: o.depth } : {}),
      ...(o.joined ? { joined: true } : {}), ...(o.report ? { report: o.report } : {}), prevParent: fromSid,
    });
    adopted.push(id);
  }
  if (detached || moved.length) save(ctx);

  // ③ 搬收件箱：来自这些子会话的汇报、回执
  let inboxMoved = 0;
  const all = [...moved, ...adopted];
  if (moveInbox && all.length) {
    const k = K(ctx.key, fromSid);
    const list = inbox.get(k) || [];
    const from = new Set(all);
    const take = list.filter((it) => it && (it.kind === 'note' || it.kind === 'receipt') && from.has(it.from));
    if (take.length) {
      const keep = list.filter((it) => !take.includes(it));
      if (keep.length) inbox.set(k, keep); else inbox.delete(k);
      for (const it of take) push(ctx, toSid, it);
      inboxMoved = take.length;
    }
  }
  // ④ 原父会话那家收件箱在自己那边：告诉它这些子会话不归它等了
  for (const id of moved) notifyChildState(ctx, before.get(id), id, false);

  if (detached) busPublish(ctx.key, { type: 'family', sessionId: toSid, agent: toAgent });
  for (const id of all) busPublish(ctx.key, { type: 'family', sessionId: toSid, child: id, title: (links[id] && links[id].title) || '', agent: linkAgent(links[id] && links[id].agent) });
  return { ok: true, moved: all, adopted, detached, inboxMoved };
}

/**
 * 别家子会话发来的汇报（deliverFromForeign 的 note）：这条链接被接任改挂过（有 prevParent）、汇报的目标不是它现在的父会话、
 * 它确是那一家的子会话时，改送现在的父会话。不要求目标等于 prevParent（审查 A8：连着接任两次之后 prevParent 只记最后一次，
 * harness 不知道改挂，它记着的父会话可能是任何一个前任）；没被改挂过的链接原样返回 to（复核：协作空间外逐字不变，照旧由调用方拒）。
 * 例外：带的调用号指着一条从 to 发给它、还开着、要回执的调用（那是给 to 的回执或「只结案」）→ 照旧送 to。别的情况原样返回 to。
 * 子会话的汇报带的是「开它的那次调用」（不要回执）：不算例外，照样改送现在的父会话（12-06：以前被当成回执留给原父会话，
 * 而它已经不是原父会话的子会话，这条汇报就被拒了）。
 */
const OPEN_CALL = new Set(['starting', 'running', 'held']);
export function noteTargetAfterReparent(ctx, fromAgent, from, to, call = '') {
  try {
    if (!enabled(ctx) || !from || !to) return to;
    const lf = load(ctx).links[from];
    if (!lf || !lf.prevParent || !lf.parent || lf.parent === to || linkAgent(lf.agent) !== fromAgent) return to;
    if (CALL_RE.test(String(call || ''))) {
      const c = callById(ctx, call);
      if (c && c.receipt && c.from.sid === to && c.to.sid === from && OPEN_CALL.has(c.state)) return to;
    }
    return lf.parent;
  } catch { return to; }
}
