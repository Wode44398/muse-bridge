// 会话协作内核·发消息（从 runtime/session-family.mjs 拆出，纯搬动）：
// sendToSession / sendFor（通用口）、投给本身份的 Claude 会话（deliverLocal）、Claude 驱动的 spawn / deliver 落地（claudeStartFor / claudeDeliverText）。
import { ID_RE } from '../../jsonfile.mjs';
import { findGenBySession } from '../gen.mjs';
import { driverAvailable, labelOf } from '../../collab/drivers.mjs';
import { newCall, updateCall, setCollecting } from '../../collab/calls.mjs';
import { needOf, needLine } from '../../collab/need.mjs';
import { crossAgent, messageBlock, hintFor } from './envelopes.mjs';
import { resolveProject } from './projects.mjs';
import { MAX_MSG, replayFor, enabled } from './state.mjs';
import { familyLink, relationOf, agentOf, isClaudeSession, driverFor, ownInboxOf, inSpace, dirOf, resolveTargetEx, directTarget } from './links.mjs';
import { stateOf, titleOf } from './status.mjs';
import { crossLane, ranByAdmin } from '../principal.mjs';
import { noteUnread, push, RETRY_MAX, RETRY_MS, SLOW_MS, scheduleWake, wake } from './wake.mjs';
import { bodyFor, applySpawnEffort, startTurn } from './launch.mjs';
import { MULTICAST_RE, groupMembers, groupPaused } from './group-hooks.mjs';

// 给同一棵树里的会话发消息（老口，返回形状不变：{ ok, target, how } / { ok:false, target?, reason }）。
// opts.gen = 发起方此刻这一轮的 gen（不给时 Claude 发起方按 gen 表找）：记下「这一轮主动给谁发过消息」，对方收尾时就不再补回执。
export async function sendToSession(ctx, fromSid, to, text, opts = {}) {
  const r = await sendFor(ctx, { agent: opts.agent || agentOf(ctx, fromSid), sid: fromSid, cwd: ctx.cwd || '', gen: opts.gen || null }, { to, text, ifBusy: opts.ifBusy });
  if (r && typeof r === 'object') { delete r.callId; delete r.agent; delete r.relation; delete r.receipt; }
  return r;
}

/**
 * 通用口：caller = { agent, sid, cwd, gen? }（发起方是哪家的哪个会话、它的工作目录、它此刻这一轮的 gen）；
 * req = { to, text, ifBusy?: 'steer' | 'queue' }。to = 会话 id / name / 'parent' / call_xxxxxxxx / 协作空间里的 <agent>:<id>。
 * 目标是 Claude：原来的投递（在跑插话、空闲收件箱 + 唤醒）；收件箱在自己那边的那家（dimensio）：driver.deliver；
 * 其余别家：进收件箱、唤醒时 driver.deliver(ifBusy:'steer')。每次都记一条 kind:'message' 的调用（collabExtra 时带回执）。
 * direct（S6，bridge 操作 chat.send 用）：to 是 <agent>:<id>，调用方已按操作的准入能碰这个身份的任意会话——不走树内 / 协作空间的寻址限制，
 * 只查格式、不是自己、那一家这个身份能用（directTarget）。ifBusy 'queue' 对 Claude 目标生效：在跑也不插话，进收件箱等这一轮收尾再送。
 * receipt = true：这条调用一定带回执（缺省只有 collabExtra 的往来才带）。
 * collecting = true（约定 ②，chat.send 带 wait 用）：记调用的同时标上「发起方在等结果」（collab/calls.mjs setCollecting，在投递之前），
 *   对方秒完也不会多发一条回执；撤掉标记由调用方负责（等到了 / 没等到都 setCollecting(…, false)）。
 * ifBusy 'queue'：条目带 queue 标记——对方在跑时不插话、也不靠补判去插，等它这一轮收尾再送（审查 S1）；对方在跑时一律回 queued。
 * existsChecked = true：调用方已经问过那一家的 exists（结果是 true 或没结论），direct 时内核不再问一遍（约定，复核第 6 条）。
 * 返回 { ok, target, how, callId, agent, relation, receipt } / { ok:false, target?, reason, callId? }。
 * relation = 对方相对发起方的关系（child = 发起方派出去的子会话：对方这一轮结束时发起方收到的是汇报，不是回执）；
 * receipt = 这条调用带不带回执（集成修补 E5，工具结果的文案按这两样说清「之后会收到什么」）。
 */
export async function sendFor(ctx, caller = {}, { to, text, ifBusy, direct = false, receipt = false, collecting = false, existsChecked = false } = {}) {
  const fromSid = caller.sid;
  const callerAgent = caller.agent || 'claude';
  // 组播（12-09 协作反馈第 9 条）：grp_xxxxxxxx:members / members = 规划者发给本组全部直属组员，逐个照普通消息发（各记一条调用）
  const mm = !direct && MULTICAST_RE.exec(String(to ?? '').trim());
  if (mm) return multicast(ctx, caller, mm[1] || '', { text, ifBusy });
  let tgt = null;
  if (direct) tgt = directTarget(ctx, fromSid, to);
  else if (to === 'parent') { const l = familyLink(ctx, fromSid); tgt = l ? { sid: l.parent, agent: l.parentAgent || 'claude' } : null; }
  else tgt = resolveTargetEx(ctx, fromSid, to, { agent: callerAgent, cwd: caller.cwd !== undefined ? caller.cwd : ctx.cwd || '' });
  if (!tgt || !tgt.sid) return { ok: false, reason: (tgt && tgt.reason) || `找不到会话「${to}」——只能发给你的父会话、子会话或兄弟会话（用 list_sessions 看 id 和 name）` };
  const target = tgt.sid;
  const toAgent = tgt.agent || 'claude';
  // 直接点名（chat.send）：那一家确认没有这个会话就不记调用、回找不到（审查 K1：不然一次填错 agent 会把别的会话记成这一家）。
  // 确认不了（抛错 / 回 undefined / 5 秒没答）照常往下走。existsChecked：调用方（操作层）已经问过 exists（结果 true 或没结论），这里不再问一遍
  if (direct && !existsChecked && (await targetExists(ctx, toAgent, target)) === false) return { ok: false, reason: `找不到会话「${to}」（${labelOf(toAgent)} 那边没有这个会话）` };
  const me = familyLink(ctx, fromSid);
  const fromName = me?.name || '';
  const fromTitle = await titleOf(ctx, fromSid, callerAgent);
  const body = String(text).slice(0, MAX_MSG);
  const cross = crossAgent(callerAgent, toAgent);
  const extra = cross || inSpace(ctx, callerAgent, caller.cwd !== undefined ? caller.cwd : ctx.cwd || '');
  const wantReceipt = extra || receipt === true;   // receipt：调用方要回执（chat.send 从会话里调，不论在不在协作空间）
  // 调用台账（Claude ⇄ Claude 也记；collabExtra 的往来或调用方要了的才带回执）
  let call = null;
  try { call = newCall(ctx, { kind: 'message', from: { agent: callerAgent, sid: fromSid, title: fromTitle, name: fromName }, to: { agent: toAgent, sid: target, title: familyLink(ctx, target)?.title || '', name: familyLink(ctx, target)?.name || '' }, brief: { title: '', text: body }, ws: caller.cwd || '', receipt: wantReceipt, state: 'running' }); } catch {}
  const callId = call ? call.id : undefined;
  if (collecting && callId) { try { setCollecting(ctx, callId, true); } catch {} }
  const queue = ifBusy === 'queue';
  // 发起方这一轮主动给对方发过消息：对方收尾时不再补回执
  try {
    const g = caller.gen || (callerAgent === 'claude' ? findGenBySession(ctx.key, fromSid) : null);
    if (g && !g.done) (g.familySent ||= new Set()).add(target);
  } catch {}
  const relationToMe = relationOf(ctx, fromSid, target);
  const settle = (r) => {
    try { if (callId) updateCall(ctx, callId, r.ok ? (r.how === 'held' ? { state: 'held' } : {}) : { state: 'failed', result: r.reason || '' }); } catch {}
    // 对方停在卡片上时，插进去的消息要等卡片处理完才会被读到
    const need = r.ok && (r.how === 'inserted' || r.how === 'queued') ? needOf(ctx, toAgent, target) : null;
    return { ...r, ...(need ? { need } : {}), ...(callId ? { callId } : {}), agent: toAgent, relation: relationToMe, receipt: wantReceipt };
  };
  // E5：chat.send 直接点名、对方又解析不到发起方（不在一棵树里、不在同一个协作空间、也不是跨 agent 的往来）时，
  // 信封后面的提示别叫它「用 send_message 回复」——它找不到你；写清回执会自动来、真要回话用 chat.send 点名回来
  let replyVia = '';
  if (direct) {
    try { if (!resolveTargetEx(ctx, target, fromSid, { agent: toAgent, cwd: dirOf(ctx, toAgent, target) })) replyVia = 'chat'; } catch {}
  }
  if (toAgent === 'claude') {
    const item = { kind: 'message', from: fromSid, fromName, fromTitle, relation: relationOf(ctx, target, fromSid), text: body, at: Date.now(), ...(cross ? { fromAgent: callerAgent } : {}), ...(callId ? { call: callId } : {}), ...(replyVia ? { replyVia, replyAgent: callerAgent } : {}), ...(queue ? { queue: true } : {}) };
    return settle(await deliverLocal(ctx, fromSid, target, item, { queue }));
  }
  const d = driverFor(toAgent);
  const label = labelOf(toAgent);
  if (ranByAdmin(ctx) && !driverAvailable(ctx, d)) return settle({ ok: false, target, reason: `管理员代发的任务不能使用该成员的 ${label}` });
  if (ownInboxOf(toAgent)) {
    // 对方那家的收件箱在它自己那边（dimensio）：交给它（它那边判在跑插话 / 空闲唤醒 / 先存着）
    if (!driverAvailable(ctx, d) || typeof d.deliver !== 'function') return settle({ ok: false, target, reason: `${label} 没开（或你的账号没有 ${label}），送不到那个会话` });
    // 它的收件箱在那边，这里扣不住：组暂停着就不送
    if (groupPaused(ctx, toAgent, target) === 'member') return settle({ ok: false, target, reason: '工作组已暂停，先恢复再发' });
    try {
      const r = await d.deliver(ctx, target, body, {
        ifBusy: ifBusy === 'queue' ? 'queue' : 'steer', from: [fromSid], fromName, fromTitle, fromAgent: callerAgent, kind: 'message',
        call: callId, receipt: wantReceipt, family: { origin: { kind: 'message', from: [fromSid] }, ...(callId ? { calls: [callId] } : {}) },
      });
      if (r && r.ok) return settle({ ok: true, target, how: ['inserted', 'woke', 'queued', 'held'].includes(r.how) ? r.how : 'queued' });
      return settle({ ok: false, target, reason: (r && r.reason) || `${label} 没收下` });
    } catch (e) { return settle({ ok: false, target, reason: `${label} 那边没答：` + ((e && e.message) || e) }); }
  }
  if (!d || typeof d.deliver !== 'function') return settle({ ok: false, target, reason: `${label} 没开（或你的账号没有 ${label}），送不到那个会话` });
  // 别家（agy / Codex …）：进它在 bridge 这边的收件箱，唤醒时交给驱动（在跑先插话、插不进它自己排队或回 busy，空闲就开一轮）
  const item = { kind: 'message', from: fromSid, fromAgent: callerAgent, fromName, fromTitle, relation: relationOf(ctx, target, fromSid), text: body, at: Date.now(), ...(callId ? { call: callId } : {}), ...(replyVia ? { replyVia, replyAgent: callerAgent } : {}), ...(queue ? { queue: true } : {}) };
  // 排在这一轮之后、对方又正在跑：这条一定留在收件箱等它收尾（wake 不会送它），结果就是 queued——不看 wake 对收件箱里
  // 别的条目的结论（只剩安静通报 / 等子会话的汇报会回 quiet、children working，有能插的会回 inserted，都不是这条的下落；
  // 回失败模型会重发，对方收到两遍）。wake 照调：别的能插的条目趁这次插进去，和原来一样。兜底挂低频复查。
  const heldNow = queue && stateOf(ctx, target, toAgent) === 'working';
  push(ctx, target, item);
  const r = await wake(ctx, target, { force: false });
  if (heldNow) {
    scheduleWake(ctx, target, RETRY_MAX, SLOW_MS, { slow: true });
    return settle({ ok: true, target, how: 'queued' });
  }
  if (!r.ok && r.reason === 'queued') scheduleWake(ctx, target, RETRY_MAX, SLOW_MS, { slow: true });   // 等对方收尾；兜底低频复查
  if (!r.ok && r.reason === 'live') scheduleWake(ctx, target, 0, RETRY_MS);   // 同时在跑到上限：稍后再试（别的轮收尾不会来叫它）
  if (r.ok) return settle({ ok: true, target, how: r.how === 'queued' ? 'queued' : r.how === 'inserted' ? 'inserted' : 'woke' });
  if (r.reason === 'streak') return settle({ ok: true, target, how: 'held' });
  if (r.reason === 'paused') return settle({ ok: true, target, how: 'held', paused: true });
  return settle(r.reason === 'busy' || r.reason === 'live' || r.reason === 'queued' ? { ok: true, target, how: 'queued' } : { ok: false, target, reason: r.reason });
}

const HOW_SHORT = Object.freeze({
  inserted: '已送到它正在进行的这一轮', woke: '已唤醒它处理', queued: '排队中，对方这一轮正在收尾，收完就送',
  held: '先存着（连续自动续到上限，等用户在那边发话）',
});
/**
 * 组播：收件人由组模块给（只有规划者能发、只发直属组员），逐个 sendFor（每人一条调用；组员这一轮结束时的汇报照常回到规划者）。
 * → { ok: 至少送到一个, multicast: true, group, results: [{ to, ok, how?, target?, callId?, agent?, reason? }], summary, reason? }
 * summary 是给模型看的一段话（各家的会话工具原样交回）。
 */
async function multicast(ctx, caller, grp, { text, ifBusy } = {}) {
  const m = groupMembers(ctx, { agent: caller.agent || 'claude', sid: caller.sid }, grp);
  if (!m.refs) return { ok: false, multicast: true, reason: m.reason };
  const results = [];
  for (const ref of m.refs) {
    let r;
    // 收件人都是发信方（规划者）自己的子会话：按会话 id 寻址（树内一定认得出；<agent>:<id> 写法还要求对方目录在空间里）
    const sid = ref.slice(ref.indexOf(':') + 1);
    try { r = await sendFor(ctx, caller, { to: sid, text, ifBusy }); } catch (e) { r = { ok: false, reason: (e && e.message) || String(e) }; }
    results.push({ to: ref, ...r });
  }
  const sent = results.filter((r) => r.ok);
  const name = (r) => { const l = familyLink(ctx, r.target || ''); return l && l.name ? l.name : r.to; };
  const lines = results.map((r) => `- ${name(r)}：${r.ok ? (r.paused ? '先存着（工作组已暂停，恢复时送）' : r.need ? `已送到，但它停在卡片上，处理后才会读到（${needLine(r.need)}）` : HOW_SHORT[r.how] || '已送到') + (r.callId ? `（调用号 ${r.callId}）` : '') : '没送到：' + (r.reason || '原因不明')}`);
  const summary = `组播给工作组 ${m.id} 的 ${results.length} 位直属组员，送到 ${sent.length} 位：\n${lines.join('\n')}\n各组员这一轮结束时的汇报会自动回到你这里，不用轮询。`;
  return { ok: sent.length > 0, multicast: true, group: m.id, results, summary, ...(sent.length ? {} : { reason: summary }) };
}

// 那一家有没有这个会话（driver.exists，约定 ①）：true / false；确认不了（没有 exists、抛错、5 秒没答）回 undefined。
// Claude 不经驱动（内核自己认：gen 表 / 会话文件）
async function targetExists(ctx, agent, sid) {
  try {
    if (agent === 'claude') return isClaudeSession(ctx, sid);
    const d = driverFor(agent);
    if (!d || typeof d.exists !== 'function') return undefined;
    let t = null;
    const v = await Promise.race([Promise.resolve(d.exists(ctx, sid)), new Promise((res) => { t = setTimeout(() => res(undefined), 5000); if (t.unref) t.unref(); })]);
    if (t) clearTimeout(t);
    return typeof v === 'boolean' ? v : undefined;
  } catch { return undefined; }
}

// 投给本身份的 Claude 会话：在跑就插话，空闲就收件箱 + 唤醒（sendToSession 与 dimensio 发来的消息共用）。
// queue（只有 sendFor 的 ifBusy:'queue' 会给）：在跑也不插话，进收件箱，这一轮收尾时（turnEndedCore）唤醒送进去
export async function deliverLocal(ctx, fromSid, target, item, { queue = false } = {}) {
  const g = findGenBySession(ctx.key, target);
  // 说完话、只在等后台任务的：按空闲唤醒（数连续自动续、看工作组暂停没有），只是送进它挂着的那一轮。要「排在这一轮之后」的也一样，它已经说完了
  if (g && !g.done && g.idleHold?.()) {
    push(ctx, target, item);
    const r = await wake(ctx, target, { force: false });
    if (r.ok) return { ok: true, target, how: 'inserted', idle: true };
    if (r.reason === 'streak') return { ok: true, target, how: 'held' };
    if (r.reason === 'paused') return { ok: true, target, how: 'held', paused: true };
    return { ok: true, target, how: 'queued' };
  }
  if (g && !g.done) {
    if (groupPaused(ctx, 'claude', target) === 'member') { push(ctx, target, item); return { ok: true, target, how: 'held', paused: true }; }
    if (!queue && !crossLane(ctx, g) && typeof g.steer === 'function') {
      const u = g.steer({ message: messageBlock(item) + '\n\n' + hintFor(item.fromName || fromSid, item), attachments: [] });
      if (u) {
        (g.familyTouched ||= new Set()).add(fromSid);
        if (item.call) (g.familyCalls ||= new Set()).add(item.call);   // 答完这一段时据此结案、发回执
        noteUnread(g, u, [item]);
        return { ok: true, target, how: 'inserted' };
      }
    }
    push(ctx, target, item);
    return { ok: true, target, how: 'queued' };
  }
  push(ctx, target, item);
  const r = await wake(ctx, target, { force: false });
  if (r.ok) return { ok: true, target, how: r.how === 'queued' ? 'queued' : 'woke' };
  if (r.reason === 'streak') return { ok: true, target, how: 'held' };
  if (r.reason === 'paused') return { ok: true, target, how: 'held', paused: true };
  if (r.status === 409) return { ok: false, target, reason: '对方会话正开在 Claude Desktop 或终端里，bridge 送不进去' };
  return r.reason === 'busy' ? { ok: true, target, how: 'queued' } : { ok: false, target, reason: r.reason };
}

// —— Claude 驱动的写侧（collab/claude-driver.mjs 的 spawn / deliver 委托这里）——
/** 开一个已经登记好父子关系的 Claude 会话的第一轮：id 由调用方先生成（已经 onSession 过）。返回 { ok, reason?, code? }。 */
export async function claudeStartFor(ctx, id, { text, cwd = '', project, model, effort, family, identity = null } = {}) {
  if (!enabled(ctx) || !ID_RE.test(String(id || ''))) return { ok: false, code: 'bad', reason: '会话 id 不对' };
  let proj = null;
  if (project) {
    const pr = resolveProject(ctx, project);
    if (!pr.ok) return { ok: false, code: 'project', reason: pr.reason };
    proj = pr.project;
  }
  const rp = replayFor(ctx, identity);
  const body = rp ? bodyFor(ctx, id, rp) : null;
  if (body && model) body.model = model;
  if (body && effort !== undefined) applySpawnEffort(body, effort);
  return startTurn(ctx, id, {
    message: String(text || ''), body: body || undefined, isNew: true, identity, whole: true,
    family: { ...(family || { origin: { kind: 'spawn', from: [] } }), newSessionId: id, cwd: proj ? proj.path : (cwd || ctx.cwd), ...(proj ? { projectId: proj.id } : {}), worktree: null },
  });
}
/**
 * 把一段已经拼好的文本送进一个 Claude 会话（Claude 驱动的 deliver）：在跑就插话（插成了 = inserted，from 并进 familyTouched、
 * calls 并进这一轮的 familyCalls）；插不进回 busy；空闲就开一轮（gen.family = opts.family）= woke。
 */
export async function claudeDeliverText(ctx, sid, text, { ifBusy = 'steer', from = [], family = null } = {}) {
  const g = findGenBySession(ctx.key, sid);
  const froms = Array.isArray(from) ? from : [];
  if (g && !g.done) {
    if (ifBusy === 'steer' && !crossLane(ctx, g) && typeof g.steer === 'function') {
      const u = g.steer({ message: String(text || ''), attachments: [] });
      if (u) {
        for (const f of froms) (g.familyTouched ||= new Set()).add(f);
        for (const c of (family && Array.isArray(family.calls) ? family.calls : [])) (g.familyCalls ||= new Set()).add(c);
        return { ok: true, how: 'inserted' };
      }
    }
    return { ok: false, busy: true, reason: '对方正在跑，插不进去' };
  }
  const r = await startTurn(ctx, sid, { message: String(text || ''), family: family || { origin: { kind: 'inbox', from: froms } }, whole: true });
  if (r.ok) return { ok: true, how: 'woke' };
  return { ok: false, reason: r.reason || '启动失败', ...(r.status === 409 ? { busy: true } : {}) };
}
