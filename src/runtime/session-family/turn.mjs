// 会话协作内核·轮边界（从 runtime/session-family.mjs 拆出，纯搬动）：
// 一轮开始附上收件箱（familyTurnStart / familyAgentTurnStart）、一轮收尾给父会话汇报与结案调用
// （familyTurnEnded / familyAgentTurnEnded → turnEndedCore → closeCalls）、自动续跑继承上一轮的 family、外部子会话后台停下（familyAgentSettled）。
import { findGenBySession } from '../gen.mjs';
import { resetAutoStarts, settleAcceptedOffers } from '../session-proposals.mjs';
import { driverAvailable, labelOf } from '../../collab/drivers.mjs';
import { updateCall, callById, isCollecting, CALL_RE } from '../../collab/calls.mjs';
import { crossAgent, composeInbox } from './envelopes.mjs';
import { isProjectSession } from '../project-mode.mjs';
import { NOTE_CHARS, REPORT_CHARS, withArtifacts, PARENT_AGENT_RE, K, inbox, streak, replayByKey, setStreak, ensureFamilyLoaded, persistSoon, enabled, startedForeign } from './state.mjs';
// 要长汇报时读多少正文来找后文提到的文件（withArtifacts）；只是读的上限，交出去的仍按 REPORT_CHARS 截
const FULL_REPORT_READ = 20_000;
// NOTE_CHARS 照原样截（逐字不变）；更长的走 withArtifacts
const clipReport = (raw, max) => (max > NOTE_CHARS ? withArtifacts(raw, max) : String(raw || '').slice(0, NOTE_CHARS));
import { familyLink, driverFor, ownInboxOf, isThenable, dirOf, linkExtra, resolveTargetEx } from './links.mjs';
import { stateOf, lastReport } from './status.mjs';
import { currentInbox, insertRunning, msgCalls, wakeSoon, push, scheduleWake } from './wake.mjs';
import { withBoard, groupAttached, memberGroup } from './group-hooks.mjs';
import { limitsFor } from './limits.mjs';

// 消息信封（拼法、防伪、回执块）在 session-family/envelopes.mjs

// —— 一轮的开始 / 结束（claude.mjs 调）——
// 每轮开跑前：真人发话就把「连续自动续」清零，并把攒着没送出去的会话消息附在这条后面。
// auto = 额度重置后的自动续跑（limit-resume 重放）：不是用户发话，「直接开始」档每条用户消息之后的自动名额计数不清零。
export function familyTurnStart(ctx, sid, family, limitReplay, { auto = false } = {}) {
  if (!enabled(ctx) || !sid) return null;
  const k = K(ctx.key, sid);
  // 跨 agent：父会话在收件箱自己管的那一家（dimensio）——告诉它「这个子会话开工了」（它等「子会话都停下」才被汇报唤醒）
  notifyChildState(ctx, familyLink(ctx, sid), sid, true);
  if (family && family.origin) {
    if (family.origin.kind === 'inbox') { setStreak(k, (streak.get(k) || 0) + 1); persistSoon(ctx.key); }
    return null;
  }
  if (limitReplay && limitReplay.headers) replayByKey.set(ctx.key, limitReplay);
  if (streak.delete(k)) persistSoon(ctx.key);
  if (!auto) resetAutoStarts(ctx, sid);   // 「直接开始」档每条用户消息之后的自动名额（session-proposals.mjs，默认不限）
  attachedCalls.delete(k);
  const items = currentInbox(ctx, k);
  if (!items || !items.length) return null;
  inbox.delete(k);
  persistSoon(ctx.key);
  noteAttachedCalls(k, items);
  return composeInbox(items, 'claude', ctx, { attached: true });
}
// 用户发话时附上的消息带的调用（这一轮的 gen 那时还没有）：记在这里，这一轮收尾时（closeCalls）一并结案、照常发回执
export const attachedCalls = new Map();   // key|sid -> [callId]
const ATTACHED_MAX = 1000;
function noteAttachedCalls(k, items) {
  try {
    const ids = msgCalls(items);
    if (!ids.length) return;
    attachedCalls.delete(k);
    attachedCalls.set(k, ids);
    while (attachedCalls.size > ATTACHED_MAX) attachedCalls.delete(attachedCalls.keys().next().value);
  } catch {}
}
// 父会话那家的收件箱在它自己那边（caps.ownInbox）：子会话开工 / 收工告诉它的驱动（不等，出错吞掉）
export function notifyChildState(ctx, link, sid, working) {
  if (!link || !link.parentAgent || !ownInboxOf(link.parentAgent)) return;
  try {
    const d = driverFor(link.parentAgent);
    if (typeof d.childState !== 'function' || !driverAvailable(ctx, d)) return;
    const r = d.childState(ctx, link.parent, sid, working);
    if (isThenable(r)) r.catch(() => {});
  } catch {}
}

// 真人发起的轮也记一下身份——没有子会话的会话以后被唤醒（别的会话给它发消息）时要用
export function rememberReplay(ctx, limitReplay) {
  if (ctx && limitReplay && limitReplay.headers) replayByKey.set(ctx.key, limitReplay);
}

// 官方 Desktop / 终端会话经 CLI 自带通道发来的消息自己开了一轮（claude.mjs 停放的 CLI 接住它，见 session-peers.mjs）：
// 与「会话间自动续」共用一个连续计数——两个 Claude 互相自动回话到上限就不再接（返回 false），等用户发话清零。
export function familyPeerTurn(ctx, sid) {
  if (!ctx || !sid) return false;
  try { ensureFamilyLoaded(ctx); } catch {}
  const k = K(ctx.key, sid);
  const n = streak.get(k) || 0;
  if (n >= limitsFor(ctx, sid).maxStreak) return false;
  setStreak(k, n + 1);
  persistSoon(ctx.key);
  return true;
}

// 一轮收尾（retireTurn）：子会话这一轮是父会话发起的 → 给父会话的收件箱放一条汇报；然后看谁该被唤醒。
// 12-05 拆两层：这里从 Claude 的 gen 事件算状态与正文（原样），其余交给 turnEndedCore（外部 agent 经 familyAgentTurnEnded 也走它）。
export function familyTurnEnded(ctx, gen) {
  const sid = gen && gen.sessionId;
  if (!enabled(ctx) || !sid) return;
  // offer 卡选了新会话、这一轮却没补上任务说明就收工了：落成「没作答」，别让卡一直闪「正在写任务说明…」
  try { settleAcceptedOffers(ctx, gen); } catch (e) { console.log('[family] settle offers failed:', e && e.message); }
  // full = 要不要在事件里没有正文时回落去读 transcript（汇报、回执要；只记台账不读盘）
  // max（12-09）：协作空间 / 跨 agent 的汇报要 REPORT_CHARS 长、补后文提到的文件链接；其余照旧 NOTE_CHARS
  const outcome = (full, max = NOTE_CHARS) => {
    const ev = gen.events || [];
    const last = (t) => { for (let i = ev.length - 1; i >= 0; i--) if (ev[i] && ev[i].type === t) return ev[i]; return null; };
    const done = last('done'), error = last('error'), stopped = last('interrupted');
    const status = stopped ? 'stopped' : error && !done ? 'failed' : (done && done.isError) ? 'failed' : 'done';
    const raw = String((done && done.result) || (error && (error.message || error.title)) || (full ? lastReport(ctx, sid, max > NOTE_CHARS ? FULL_REPORT_READ : NOTE_CHARS) : '') || '').trim();
    return { status, text: clipReport(raw, max) };
  };
  turnEndedCore(ctx, { agent: 'claude', sid, gen, outcome });
}

/**
 * 外部 agent（agy / Codex …）的一轮收尾：驱动在它的收工回调里调。gen 上约定的字段同 Claude：
 * gen.family（内核发起的轮才有：{ origin, calls }）、gen.familyTouched（Set：这一轮插进来过消息的会话）、gen.userTouched（真人中途插过话）。
 * info = { status: 'done' | 'failed' | 'stopped', text: 这一轮的最终回答 }。
 */
export function familyAgentTurnEnded(ctx, agent, gen, info = {}) {
  try {
    const sid = gen && gen.sessionId;
    if (!enabled(ctx) || !sid || !PARENT_AGENT_RE.test(String(agent || ''))) return;
    try { ensureFamilyLoaded(ctx); } catch {}
    const status = ['done', 'failed', 'stopped'].includes(info?.status) ? info.status : 'done';
    const given = String(info?.text || '').trim().slice(0, FULL_REPORT_READ);
    const outcome = (full, max = NOTE_CHARS) => ({ status, text: clipReport(given || (full ? String(lastReport(ctx, sid, max > NOTE_CHARS ? FULL_REPORT_READ : NOTE_CHARS) || '').trim() : ''), max) });
    startedForeign.get(ctx.key)?.delete(agent + '|' + sid);
    // 自动续跑的轮（agy 后台唤醒 / 被动轮，Codex 认领的续跑）接上这个会话上一轮内核挂的 family（E1），照「父会话派的」收尾
    const fam = autoFamilyOf(ctx, agent, sid, gen);
    const g = fam === gen.family ? gen : { ...gen, family: fam };
    rememberAutoFamily(ctx, agent, sid, g);
    turnEndedCore(ctx, { agent, sid, gen: g, outcome });
  } catch (e) { console.log('[family] 外部 agent 收尾出错：', e && e.message); }
}

// —— 自动续跑的轮继承上一轮内核挂的 family（集成修补 E1）——
// 被派出去的外部会话，本体这一轮说完时可能只是「后台开工了」；后台干完、它自己续跑的那一轮（family.origin.kind === 'auto'、没有 from）
// 才有真结果。按会话记下「最近一次内核发起的轮」的 { from, calls }，续跑的轮收尾时接上：
//   { origin: { kind: 'auto', from: 上一轮的 origin.from }, calls: 上一轮的 calls（含插进来的 familyCalls） }
// 这样它照「父会话派的」再汇报一次；已结案的调用只更新结果与轮数（closeCalls），带回执的补一条后续回执。
// 只在上一轮是内核发起的轮（或本身就是接上的续跑）时记；继承一次接一次；真人发话（familyAgentTurnStart user）就断开。
export const autoFamily = new Map();    // key|agent|sid -> { from, calls, at }
const AUTO_FAMILY_MAX = 1000;
const AUTO_FAMILY_TTL_MS = 24 * 60 * 60_000;
const autoKey = (ctx, agent, sid) => ctx.key + '|' + agent + '|' + sid;
function autoFamilyOf(ctx, agent, sid, gen) {
  const f = gen && gen.family;
  const o = f && f.origin;
  if (!o || o.kind !== 'auto' || (Array.isArray(o.from) && o.from.length)) return f || null;
  const mem = autoFamily.get(autoKey(ctx, agent, sid));
  if (!mem || Date.now() - mem.at > AUTO_FAMILY_TTL_MS) return f;
  return { ...f, origin: { ...o, kind: 'auto', from: [...mem.from] }, calls: [...mem.calls], inherited: true };
}
function rememberAutoFamily(ctx, agent, sid, gen) {
  try {
    const f = gen && gen.family;
    const o = f && f.origin;
    if (!o || (o.kind === 'auto' && !f.inherited)) return;   // 没有内核挂的 family（用户的轮 / 没接上的续跑）：不记，也不清
    const from = Array.isArray(o.from) ? o.from.filter((x) => typeof x === 'string' && x).slice(0, 20) : [];
    const calls = [...new Set([...(Array.isArray(f.calls) ? f.calls : []), ...(gen.familyCalls ? [...gen.familyCalls] : [])])].filter((x) => CALL_RE.test(String(x))).slice(0, 20);
    if (!from.length && !calls.length) return;
    const k = autoKey(ctx, agent, sid);
    autoFamily.delete(k);
    autoFamily.set(k, { from, calls, at: Date.now() });
    while (autoFamily.size > AUTO_FAMILY_MAX) autoFamily.delete(autoFamily.keys().next().value);
  } catch {}
}

/** 外部 agent 的一轮开工：user = 真人发话（连续自动续清零、攒着的汇报稍后送过去，同 Claude 的 familyTurnStart）。 */
export function familyAgentTurnStart(ctx, agent, sid, { user = false } = {}) {
  try {
    if (!enabled(ctx) || !sid) return;
    try { ensureFamilyLoaded(ctx); } catch {}
    notifyChildState(ctx, familyLink(ctx, sid), sid, true);
    if (!user) return;
    autoFamily.delete(autoKey(ctx, agent, sid));   // 真人发话：之后的续跑不再算「父会话派的」
    startedForeign.get(ctx.key)?.delete(agent + '|' + sid);   // 真人自己开的轮不算「会话间发起的」
    if (streak.delete(K(ctx.key, sid))) persistSoon(ctx.key);
    wakeSoon(ctx, sid);
  } catch (e) { console.log('[family] 外部 agent 开工出错：', e && e.message); }
}

// —— 服务意外重启后自动续跑接上「这一轮是谁派的」（12-13）——
// 进程死在一轮中间时，这一轮挂着的 gen.family 跟着内存一起没了；restart-resume 补发的「继续」原先不带 family，
// 续跑那一轮收尾时就落进 turnEndedCore 的第 ④ 支（当成用户在子会话里自己聊的），父会话只收到一条不唤醒的安静通报。
// 这里给 inflight 台账一份可落盘的快照：from = origin.from ∪ 在跑时插进来过消息的会话，calls = 开轮挂的 ∪ 插进来的调用号，
// user = 真人中途插过话。续跑时挂成 { origin: { kind: 'restart', from }, calls }（restart-resume.mjs），parentDriven 照常认得出来。
export function turnFamilyOf(gen) {
  try {
    const f = gen && gen.family;
    const o = f && f.origin;
    const from = new Set();
    const calls = new Set();
    if (o && Array.isArray(o.from)) for (const s of o.from) if (typeof s === 'string' && s) from.add(s);
    if (gen && gen.familyTouched) for (const s of gen.familyTouched) if (typeof s === 'string' && s) from.add(s);
    if (f && Array.isArray(f.calls)) for (const c of f.calls) if (CALL_RE.test(String(c))) calls.add(String(c));
    if (gen && gen.familyCalls) for (const c of gen.familyCalls) if (CALL_RE.test(String(c))) calls.add(String(c));
    if (!from.size && !calls.size) return null;
    return { from: [...from].slice(0, 20), calls: [...calls].slice(0, 20), ...(gen.userTouched ? { user: true } : {}) };
  } catch { return null; }
}

// 收尾的五件事（落地方案 2.1）。collabExtra 为假时（不在协作空间的 Claude ⇄ Claude）与原来的 familyTurnEnded 逐行等价：
// 第 1 件（settleAcceptedOffers）在 familyTurnEnded 里；第 3 件只记台账（这种往来不带回执）；第 4、5 件跳过。
function drivenByParent(gen, link) {
  const origin = gen.family?.origin;
  return !!link && (origin?.kind === 'spawn' || (Array.isArray(origin?.from) && origin.from.includes(link.parent)) || gen.familyTouched?.has(link.parent));
}

// 阶段消息只给派活的一方，不结案、不改变父子电平，也不为用户单独在组员会话里的工作触发续轮。
export function backgroundGroup(ctx, gen) {
  if (!enabled(ctx) || !gen.sessionId || gen.userTouched || (!gen.family && !gen.familyTouched?.size)) return null;
  const link = familyLink(ctx, gen.sessionId);
  if (!drivenByParent(gen, link) || parentGone(ctx, link)) return null;
  return memberGroup(ctx, 'claude', gen.sessionId);
}

export function familyBackground(ctx, gen, info) {
  const sid = gen.sessionId, link = familyLink(ctx, sid);
  if (!link || !info.group || backgroundGroup(ctx, gen) !== info.group) return false;
  const agent = link.parentAgent || 'claude';
  const note = { kind: 'note', from: sid, name: link.name, title: link.title, ...info,
    call: answeredCall(ctx, gen, sid, link), at: Date.now() };
  if (ownInboxOf(agent)) noteToOwn(ctx, agent, link.parent, note);
  else {
    push(ctx, link.parent, note);
    if (!insertRunning(ctx, link.parent)) scheduleWake(ctx, link.parent);
  }
  return true;
}

function turnEndedCore(ctx, { agent, sid, gen, outcome }) {
  const link = familyLink(ctx, sid);
  const parentDriven = drivenByParent(gen, link);
  const pAgent = link ? link.parentAgent || 'claude' : 'claude';
  const parentOwn = !!link && ownInboxOf(pAgent);
  const cross = !!link && crossAgent(agent, pAgent);
  let extraMemo = null;
  const extra = () => (extraMemo === null ? (extraMemo = !!link && linkExtra(ctx, link, agent)) : extraMemo);
  const fullMemo = new Map();   // 按长度记：汇报要长的（REPORT_CHARS），回执照旧 NOTE_CHARS
  const full = (max = NOTE_CHARS) => { if (!fullMemo.has(max)) fullMemo.set(max, outcome(true, max)); return fullMemo.get(max); };
  // ② 父会话派的这一轮：汇报给父会话（父会话在台账里已标成删掉了的不汇报，审查 K7）
  const followUp = !!(gen.family && gen.family.inherited);   // 续跑接上来的那一轮（E1）：同一个子会话只留最新一条（审查 K6）
  if (parentDriven && !parentGone(ctx, link)) {
    // 协作空间 / 跨 agent 的汇报给规划者看得更长一些（REPORT_CHARS），并补上正文后半截里提到的文件链接（withArtifacts）
    const { status, text } = extra() ? full(REPORT_CHARS) : full();
    const note = { kind: 'note', from: sid, name: link.name, title: link.title, status, text, quiet: status === 'stopped', at: Date.now() };
    // 信封上的调用号 = 这一轮实际回答的那次（父会话后来用 send_message 追问的那条），不是开它的那次（12-09 协作反馈第 1 条）
    if (cross) { if (agent !== 'claude') note.fromAgent = agent; const ans = answeredCall(ctx, gen, sid, link); if (ans) note.call = ans; }
    if (gen.userTouched && extra()) note.driver = 'user';
    if (followUp) note.followUp = true;
    if (parentOwn) {
      // 跨 agent：父会话那家的收件箱在它自己那边（dimensio）——汇报送过去（它那边落盘的收件箱接着管唤醒）
      noteToOwn(ctx, pAgent, link.parent, note);
    } else {
      push(ctx, link.parent, note);
      scheduleWake(ctx, link.parent);
      if (extra()) insertRunning(ctx, link.parent);   // ⑤ 父会话此刻正在跑：插进它当前这一轮
    }
  }
  // ③ 这一轮处理的调用逐条结案；要回执的发回执
  try { closeCalls(ctx, { agent, sid, gen, link, parentDriven, outcome, full, followUp }); } catch (e) { console.log('[family] 结案调用出错：', e && e.message); }
  // 项目的讨论串里用户自己发起的一轮（不是协调者派的、也不是别的会话发来的）：给协调者放一条安静汇报——
  // 不唤醒它（别为用户和讨论串的对话烧协调者的额度），等它下一轮开工时一起附上，免得它按旧计划把用户改了方向的活再派一遍
  if (link && !parentDriven && !gen.family && agent === 'claude' && !parentOwn && isProjectSession(ctx, link.parent)) {
    const ev = gen.events || [];
    let done = null;
    for (let i = ev.length - 1; i >= 0; i--) if (ev[i] && ev[i].type === 'done') { done = ev[i]; break; }
    const text = String((done && done.result) || lastReport(ctx, sid, NOTE_CHARS) || '').trim().slice(0, NOTE_CHARS);
    if (text) push(ctx, link.parent, { kind: 'note', from: sid, name: link.name, title: link.title, status: done && !done.isError ? 'done' : 'stopped', text, quiet: true, driver: 'user', at: Date.now() });
  } else if (link && !parentDriven && !gen.family && extra()) {
    // ④ 上面那一支的推广（collabExtra）：用户自己在子会话里聊的这一轮，给父会话放一条安静通报（不唤醒，下次开工时看到）。
    // notice 标记：同一个子会话的通报只留最新一条，收件箱封顶时先丢它（push）。
    // 已知限制：外部父会话（agy / Codex）不在 bridge 这边开轮，安静条目要等下一次真投递（汇报 / 消息）才一起送过去。
    const { status, text } = full();
    if (text) {
      const note = { kind: 'note', from: sid, name: link.name, title: link.title, status, text, quiet: true, driver: 'user', notice: true, at: Date.now() };
      if (cross) { if (agent !== 'claude') note.fromAgent = agent; if (link.call) note.call = link.call; }
      if (parentOwn) noteToOwn(ctx, pAgent, link.parent, note);
      else push(ctx, link.parent, note);
    }
  }
  notifyChildState(ctx, link, sid, false);
  if (inbox.get(K(ctx.key, sid))?.length) scheduleWake(ctx, sid);
  // 一个子会话收工了：等着「所有子会话都停下」的父会话可能可以续了
  if (link && !parentDriven && !parentOwn) scheduleWake(ctx, link.parent);
}

// 这一轮处理过的调用（开轮时挂在 gen.family.calls 上的，加上在跑时插进来的 gen.familyCalls）：结案；
// call.receipt 为真、又没被「父会话派的」那条汇报覆盖、这一轮里也没主动给发起方发过消息（gen.familySent）的，发一条回执给发起方。
// 回执本身不产生新的回执（回执条目不进下一轮的 calls）。
// 父会话已经删掉了（开它的那次调用里发起方那一端标着 gone，collab/calls.mjs markSessionGone）
function parentGone(ctx, link) {
  try { return !!(link && link.call && callById(ctx, link.call)?.from?.gone); } catch { return false; }
}
// 这一轮汇报答的是父会话的哪一次调用（12-09 协作反馈第 1 条：第二、三轮的汇报信封上一直是开它的那次）：
// 这一轮处理过的调用（开轮挂的、在跑时插进来的、用户发话时附上的）里，发起方是父会话、发给它的最新一条；没有（派活那一轮）就是开它的那次
function answeredCall(ctx, gen, sid, link) {
  try {
    const ids = new Set();
    for (const id of (gen.family && Array.isArray(gen.family.calls) ? gen.family.calls : [])) ids.add(id);
    if (gen.familyCalls) for (const id of gen.familyCalls) ids.add(id);
    for (const id of attachedCalls.get(K(ctx.key, sid)) || []) ids.add(id);
    let best = null;
    for (const id of ids) {
      const c = callById(ctx, id);
      if (!c || !c.from || c.from.sid !== link.parent || (c.to && c.to.sid && c.to.sid !== sid)) continue;
      if (!best || (c.at || 0) >= (best.at || 0)) best = c;
    }
    return best ? best.id : link.call || '';
  } catch { return link.call || ''; }
}
function closeCalls(ctx, { agent, sid, gen, link, parentDriven, outcome, full, followUp = false }) {
  const ids = new Set();
  for (const id of (gen.family && Array.isArray(gen.family.calls) ? gen.family.calls : [])) ids.add(id);
  if (gen.familyCalls) for (const id of gen.familyCalls) ids.add(id);
  const ak = K(ctx.key, sid);
  const att = attachedCalls.get(ak);
  if (att) { attachedCalls.delete(ak); for (const id of att) ids.add(id); }
  if (!ids.size) return;
  let cheapMemo = null;
  const cheap = () => cheapMemo || (cheapMemo = outcome(false));
  const now = Date.now();
  for (const id of ids) {
    const c = callById(ctx, id);
    // 这一轮自己挂着的调用就认（极短的一轮可能在开它的那边补上 to.sid 之前就收尾了）
    if (!c || (c.to.sid && c.to.sid !== sid)) continue;
    const covered = parentDriven && link && c.from.sid === link.parent;
    const sentBack = !!(gen.familySent && gen.familySent.has(c.from.sid));
    // collected / 正有人在等它的结果（chat.send 带 wait，collab/calls.mjs setCollecting）：等的人自己拿到了，不发回执
    // 发起方已经删掉了（gone）：结案照做，回执不投、不唤醒（审查 K7）。
    // collected = 发起方已经拿到的是「那一轮」的结果（chat.send 带 wait 等到了）：那一轮不再回执；之后被续跑轮继承（E1）、
    // 续跑轮收尾时的后续回执照发（审查 K5：等到的可能只是「后台开工了」）
    const wantReceipt = c.receipt && (c.state !== 'collected' || followUp) && !isCollecting(ctx, id) && !covered && !sentBack && !c.from.gone;
    const { status, text } = wantReceipt ? full() : cheap();
    const state = c.state === 'collected' ? 'collected' : status === 'done' ? 'done' : status === 'stopped' ? 'stopped' : 'failed';
    updateCall(ctx, id, { state, turns: (c.turns || 0) + 1, endedAt: now, result: text, ...(gen.userTouched ? { userTouched: true } : {}), ...(c.to.sid ? {} : { to: { sid } }) });
    if (!wantReceipt) continue;
    const item = { kind: 'receipt', from: sid, name: (link && link.name) || c.to.name || '', title: (link && link.title) || c.to.title || '', status, text, call: id, at: now };
    if (agent !== 'claude') item.fromAgent = agent;
    // 发起方解析不到这个会话（空间外 chat.send 直接点名的）：回执块别叫它用 read_session 看全文
    try { if (!resolveTargetEx(ctx, c.from.sid, sid, { agent: c.from.agent, cwd: dirOf(ctx, c.from.agent, c.from.sid) })) { item.replyVia = 'chat'; item.replyAgent = agent; } } catch {}
    if (followUp) item.followUp = true;   // 续跑补的后续回执：同一次调用只留最新一条（审查 K6）
    const to = c.from;
    if (ownInboxOf(to.agent)) noteToOwn(ctx, to.agent, to.sid, { ...item, receipt: true });
    else {
      push(ctx, to.sid, item);
      if (!insertRunning(ctx, to.sid)) scheduleWake(ctx, to.sid);
    }
  }
}

// 汇报 / 回执交给收件箱在自己那边的那一家（driver.note）。送不到（对方实例正在重启）就过一会儿再送，几次都不行才放弃
export function noteToOwn(ctx, agent, sid, item, attempt = 0) {
  if (item.waitId && attempt && findGenBySession(ctx.key, item.from)?.bgWait?.id !== item.waitId) return;
  if (!attempt) item = withBoard(ctx, agent, sid, item);   // 第 4 期：规划者的看板摘要块（空就不带 board）
  const d = driverFor(agent);
  if (!d || typeof d.note !== 'function' || !driverAvailable(ctx, d)) return;
  let p;
  try { p = Promise.resolve(d.note(ctx, sid, item)); } catch (e) { p = Promise.reject(e); }
  p.then((r) => {
    if (r && r.ok === false) {
      if (r.retry && attempt < 5) { const t = setTimeout(() => noteToOwn(ctx, agent, sid, item, attempt + 1), 5000 * (attempt + 1)); if (t.unref) t.unref(); return; }
      console.log(`[family] ${labelOf(agent)} 没收下汇报：${r.reason || ''}`);
      groupAttached(ctx, agent, sid, false);   // 第 4 期：最终没送到，带着的看板摘要作废
      return;
    }
    groupAttached(ctx, agent, sid, true);   // 第 4 期：对方收下了，带着的看板摘要算附过
  }).catch((e) => {
    if (attempt >= 5) { console.log(`[family] 汇报送不到 ${labelOf(agent)}，放弃：${(e && e.message) || e}`); groupAttached(ctx, agent, sid, false); return; }
    const t = setTimeout(() => noteToOwn(ctx, agent, sid, item, attempt + 1), 5000 * (attempt + 1));
    if (t.unref) t.unref();
  });
}

/**
 * 外部 agent 的会话可能从「本体说完、后台还在跑」（state = 'background'）变回空闲了（审查 M1；agy 在后台真停下、被动轮收尾时调）。
 * 不产生汇报，只让等它的那一方重新判一次：父会话的收件箱在内核这边的，给父会话排一次唤醒判定；
 * 父会话那家收件箱在自己那边的（dimensio），告诉它这个子会话停下了。同步、不抛、幂等、只做常数级的事。
 */
export function familyAgentSettled(ctx, agent, sessionId) {
  try {
    if (!enabled(ctx) || !sessionId) return;
    try { ensureFamilyLoaded(ctx); } catch {}
    const link = familyLink(ctx, sessionId);
    if (!link || !link.parent) return;
    // 父会话的收件箱在它自己那边（dimensio）：这个子会话真空闲了才告诉它「停了」——agy 的被动轮收尾时不管后台忙不忙都会调到这里（复核 R3）
    if (ownInboxOf(link.parentAgent || 'claude')) {
      if (stateOf(ctx, sessionId, agent || link.agent || '') === 'idle') notifyChildState(ctx, link, sessionId, false);
      return;
    }
    if (inbox.get(K(ctx.key, link.parent))?.length) scheduleWake(ctx, link.parent);   // 挂着低频复查的会被换成快判
  } catch (e) { console.log('[family] familyAgentSettled 出错：', e && e.message); }
}
