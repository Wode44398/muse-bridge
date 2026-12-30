// 会话协作内核·收件箱与唤醒（从 runtime/session-family.mjs 拆出，纯搬动）：
// 进收件箱（push）、在跑插入（insertRunning）、唤醒判定与补判节奏（scheduleWake / wake）、在跑的会话间轮计数（liveFamilyTurns）、交给别家驱动送。
import { findGenBySession } from '../gen.mjs';
import { inLane } from '../identity.mjs';
import { crossLane, ranByAdmin } from '../principal.mjs';
import { busPublish } from '../bus.mjs';
import { labelOf } from '../../collab/drivers.mjs';
import { CALL_RE, callById, updateCall } from '../../collab/calls.mjs';
import { composeInbox, isStage } from './envelopes.mjs';
import { isProjectSession, isPaused } from '../project-mode.mjs';
import { WAKE_DELAY_MS, BATCH_MAX, K, inbox, streak, wakeTimers, wakeTimer, waking, inFlight, setStreak, ensureFamilyLoaded, persistSoon, started, launching, startedForeign } from './state.mjs';
import { childrenOf, agentOf, anySpace, dirOf, driverFor, inSpace, ownInboxOf, isEachReport } from './links.mjs';
import { stateOf } from './status.mjs';
import { reminderLive } from './needs.mjs';
import { startTurn } from './launch.mjs';
import { limitsFor, maxStreakFor } from './limits.mjs';
import { withAddenda, groupAttached, reportingOf, groupWakeSettled, groupPaused } from './group-hooks.mjs';

// ⑤ 在跑插入（collabExtra）：这个会话此刻正在跑，就把它攒着的东西插进当前这一轮（全是安静条目的不插），引言用「有子会话收工了」那句。
// Claude：g.steer；外部：只在驱动声明会插话（caps.steer === true）时交给 wake（deliver(ifBusy:'steer')，不等子会话都停下）——
// 不会插话的（没声明 caps.steer 的驱动）留在收件箱，按原规则等子会话都停下再一起送。插不进就留在收件箱。
// 插进 Claude 当前这一轮之后 CLI 没来得及读、这一轮就答完了：steer 记在 run.awaitingUser 里，读循环把那次 result 当中间结果
//（bg-hold.mjs interimResult）接着读，CLI 读到插话后的那一轮仍是同一个 gen——不会变成 CLI 自己起的一轮、绕过连续计数；
// 这一轮已在收尾（heldResult / doneEmitted / turnClosed …）时 steer 直接返回 null，条目留在收件箱。同 deliverLocal 的插话。
// only(条目) = 这次只插认得的那几条，其余留在收件箱照原来的规矩送
export function insertRunning(ctx, sid, { only = null } = {}) {
  try {
    const k = K(ctx.key, sid);
    const all = currentInbox(ctx, sid);
    const a = agentOf(ctx, sid), g = a === 'claude' ? findGenBySession(ctx.key, sid) : null;
    // 要排在这一轮之后的（queue，审查 S1）不插：留在收件箱，等对方这一轮收尾再送。管理员代发的也不插进他本人的这一轮（principal.mjs crossLane）
    const later = (i) => i.queue || (!!only && !only(i)) || (i.lent && !!g && !g.lent);
    const items = all ? all.filter((i) => !later(i)) : [];
    if (!items.length || waking.has(k) || items.every((i) => i.quiet)) return false;
    if (a === 'claude') {
      if (!g || g.done || typeof g.steer !== 'function') return false;
      // 说完话、只在等后台的：插进去等于让它自动再开一段，走唤醒那条路（要数连续自动续、要等一起汇报的都停下）
      if (g.idleHold?.()) return false;
      if (groupPaused(ctx, 'claude', sid) === 'member') return false;   // 工作组暂停着，用户自己在这里聊：别的会话的话先不插进来
      if (isProjectSession(ctx, sid) && isPaused(ctx, sid)) return false;
      const u = g.steer({ message: withAddenda(ctx, 'claude', sid, composeInbox(items, 'claude', ctx, { partial: true, lean: leanFor(ctx, 'claude', sid) }), { reporting: reportingOf(items) }), attachments: [] });
      groupAttached(ctx, 'claude', sid, !!u);   // 第 4 期：看板摘要块插进去了才算附过
      if (!u) return false;
      noteUnread(g, u, items);
      const held = all.filter(later);
      if (held.length) inbox.set(k, held); else inbox.delete(k);
      persistSoon(ctx.key);
      for (const it of items) if (it.kind === 'message') (g.familyTouched ||= new Set()).add(it.from);
      for (const id of msgCalls(items)) (g.familyCalls ||= new Set()).add(id);
      return true;
    }
    if (ownInboxOf(a) || driverFor(a)?.caps?.steer !== true || stateOf(ctx, sid) !== 'working') return false;
    wake(ctx, sid, { inRun: true }).catch((e) => console.log('[family] 插入失败：', e && e.message));
    return true;
  } catch { return false; }
}
// 收信的会话在协作空间里：它的开场说明已经讲过信封规则，信封用精简版
const leanFor = (ctx, agent, sid) => { try { return anySpace(ctx) && inSpace(ctx, agent, dirOf(ctx, agent, sid)); } catch { return false; } };

// 插进去、对方还没读到的条目（gen.familyUnread：插话 uuid → 条目）。CLI 报 started 时销（agents/claude/frames.mjs）；
// 这一轮被停下或出错时还没读到的，收尾时还回收件箱（turn.mjs returnUnread），不然就跟着进程一起没了。
export function noteUnread(g, uuid, items) { (g.familyUnread ||= new Map()).set(uuid, items); }

/** 停下这个会话时把收件箱里的都扣住：不再凭它们唤醒，等之后有新消息或用户发话时一起送。返回扣住的条数（不含安静通报）。 */
export function haltInbox(ctx, sid) {
  const k = K(ctx.key, sid);
  const list = inbox.get(k);
  if (!list || !list.length) return 0;
  inbox.set(k, list.map((i) => (i.halted && !i.released ? i : { ...i, halted: true, released: false })));
  for (const id of msgCalls(list)) { try { updateCall(ctx, id, { state: 'held' }); } catch {} }
  persistSoon(ctx.key);
  return list.filter((i) => !i.quiet).length;
}

// 收件箱里直接消息带的调用号（开轮 / 插话时挂到对方这一轮上，它收尾时据此结案、发回执）
export const msgCalls = (items) => [...new Set(items.filter((i) => i.kind === 'message' && i.call && CALL_RE.test(i.call)).map((i) => i.call))];

// 规划者可能暂停了很久；恢复投递时，不再拿已失效的提醒唤醒它。
export function currentInbox(ctx, sid) {
  const k = K(ctx.key, sid), all = inbox.get(k);
  if (!all?.some(i => i.waitId)) return all;
  const items = all.filter(i => {
    if (!i.waitId || i.status === 'background') return true;   // 阶段答复是正文，组员接着往下干了也照送；提醒过了时就不送
    return reminderLive(ctx, i, sid);
  });
  if (items.length !== all.length) {
    if (items.length) inbox.set(k, items); else inbox.delete(k);
    persistSoon(ctx.key);
  }
  return items;
}

/** 项目恢复时把攒着的汇报送进去（routes/project-mode.mjs）。 */
/** 连续自动续的计数清零（用户明确让它接着做时）。 */
export function clearStreak(ctx, sid) { if (streak.delete(K(ctx.key, sid))) persistSoon(ctx.key); }
// 用户在那边发话、项目或工作组恢复时调：停下时扣住的也一并放行。
// release:false = 只看一眼有没有能送的，单独停下的会话仍然扣着。
export function wakeSoon(ctx, sid, { release = true } = {}) {
  try { ensureFamilyLoaded(ctx); } catch {}
  const k = K(ctx.key, sid), list = inbox.get(k);
  if (!list?.length) return;
  // 只放行，heldByStop 的标记留着：让它知道这些是停下之前到的
  if (release && list.some((i) => i.halted && !i.released)) { inbox.set(k, list.map((i) => (i.halted ? { ...i, released: true } : i))); persistSoon(ctx.key); }
  scheduleWake(ctx, sid);
}

// ctx = 身份 ctx（12-05 起不再只传 key：family 总线事件要带上这个会话是哪家的）
export function push(ctx, sid, item) {
  const key = ctx.key;
  const k = K(key, sid);
  if (item && ranByAdmin(ctx)) item = { ...item, lent: true };   // 管理员代发的那一轮里来的：送到时仍按代发算（wakeInner）
  let list = inbox.get(k) || [];
  // 「用户插手」的安静通报（notice，只在协作空间 / 跨 agent 才有）：同一个子会话只留最新一条
  if (item && item.notice) list = list.filter((x) => !(x.notice && x.from === item.from));
  // 续跑接上来的汇报（同一个子会话）、后续回执（同一次调用）：各只留最新一条（审查 K6）
  if (item && item.followUp) list = list.filter((x) => !(x.followUp && x.kind === item.kind && x.from === item.from && (item.kind !== 'receipt' || (x.calls || [x.call]).every((c) => (item.calls || [item.call]).includes(c)))));
  // 同一个组员又有新的答复：过了时的停滞提醒、只报进展的旧阶段不用再送。旧的正式答复留着——可能是另一件事，信封里会折成开头几句
  if (item?.kind === 'note') list = list.filter(x => !(x.from === item.from && (x.status === 'stalled' || x.status === 'waiting' || (x.status === 'background' && ((x.quiet && item.status !== 'stalled' && item.status !== 'waiting') || sameBody(x, item))))));
  list.push(item);
  while (list.length > 30) {
    // 封顶：先丢最老的通报，没有通报才丢最老的一条（原来的规矩）
    const i = list.findIndex((x) => x && (x.notice || x.waitId));
    list.splice(i >= 0 ? i : 0, 1);
  }
  inbox.set(k, list);
  persistSoon(key);
  let agent = 'claude';
  try { agent = agentOf(ctx, sid); } catch {}
  busPublish(key, { type: 'family', sessionId: sid, inbox: list.length, agent });
}

// 「一起汇报」的子会话（链接上没标 report:'each' 的）还有没停下的。'background'（本体说完、后台还在跑）也算。
// 标了「分开汇报」的子会话在跑不拦别人（12-13）
function togetherChildWorking(ctx, sid) {
  return childrenOf(ctx, sid).some((c) => c.report !== 'each' && stateOf(ctx, c.id) !== 'idle');
}
// 还没停下的子会话有几个（不分汇报方式；提前送汇报时告诉父会话「还有 N 个在跑」）
function childrenWorking(ctx, sid) {
  return childrenOf(ctx, sid).filter((c) => stateOf(ctx, c.id) !== 'idle').length;
}
// 没来得及送的阶段答复，正文和刚到的这一份是同一段（后台一结束就收轮、没有新内容）
const sameBody = (stage, item) => { const head = String(item.text || '').trim().slice(0, 200); return head.length > 0 && String(stage.text || '').includes(head); };
export const bump = (m, k, d) => { const n = (m.get(k) || 0) + d; if (n > 0) m.set(k, n); else m.delete(k); };
export function noteForeignStarted(ctx, agent, sid) {
  if (!agent || agent === 'claude') return;   // Claude 的轮在 started 里数（startTurn）
  if (!startedForeign.has(ctx.key)) startedForeign.set(ctx.key, new Set());
  startedForeign.get(ctx.key).add(agent + '|' + sid);
}
export function liveFamilyTurns(key, ctx = null) {
  const set = started.get(key);
  let n = launching.get(key) || 0;
  if (set) {
    for (const sid of [...set]) {
      const g = findGenBySession(key, sid);
      if (g && !g.done && g.family) n++;
      else if (!g || g.done) set.delete(sid);
    }
  }
  const fset = startedForeign.get(key);
  if (fset && fset.size && ctx) {
    for (const e of [...fset]) {
      const i = e.indexOf('|');
      let working = false;
      try { working = driverFor(e.slice(0, i))?.state?.(ctx, e.slice(i + 1)) === 'working'; } catch { working = false; }
      if (working) n++; else fset.delete(e);
    }
  }
  return n;
}

// 正常靠事件触发（子会话收尾 / 它自己收尾 / 外部子会话的后台停下 familyAgentSettled）；对方恰好还在收尾、子会话还在跑时这次判不了，
// 再慢慢补判几次兜底（5s 一次、最多 2 分钟）——漏掉一个触发点也不至于让汇报一直搁着。
// 因「子会话还在干活」（children working）推迟的：快速补判用完后不放弃，转成低频复查（每分钟一次、最多 6 小时，审查 M1）——
// 子会话的后台可能跑很久（agy 封顶 10 分钟）；「要排在这一轮之后」的条目等对方收尾（queued）直接走低频复查兜底。busy / live 照旧。
export let RETRY_MS = 5000, RETRY_MAX = 24;
export let SLOW_MS = 60_000, SLOW_MAX = 360;
/** 测试用：换掉补判的节奏（null = 复原）。 */
export function _setWakeTiming({ retryMs = null, retryMax = null, slowMs = null, slowMax = null } = {}) {
  RETRY_MS = retryMs ?? 5000; RETRY_MAX = retryMax ?? 24; SLOW_MS = slowMs ?? 60_000; SLOW_MAX = slowMax ?? 360;
}
/**
 * 这个会话「马上要被唤醒」吗（只读，不改任何状态）：正在送（wake 进行中），或者收件箱里有东西、又挂着一次「有新情况的头一次快判」
 *（子会话收尾、新条目排的那次，1.5 秒后判）。不算的：低频复查；因「子会话还在干活 / 同时在跑到上限 / 对方在忙」排的补判（5 秒一次、
 * 能拖两分钟）；重启读回排的那次补唤醒（60 秒起）——这几种离真开出一轮还远，算进来会把规划者长时间画成在处理。
 * 例外：挂着的是一次补判、这时又来了新情况（见 scheduleWake），它到点多半就能开出来，算。
 * 协作总览据此把「回报已到、规划者这一轮还没开出来」的那一两秒如实画成在处理，而不是闪一下它上一轮的结局。
 */
export function wakeDue(ctx, sid) {
  if (!ctx || !ctx.key || !sid) return false;
  const k = K(ctx.key, sid);
  if (waking.has(k)) return true;
  const t = wakeTimers.get(k);
  if (!t || t.due !== true) return false;
  const list = inbox.get(k);
  return !!(list && list.length);
}
/** 测试用：这个会话挂着的唤醒判定是快的（'fast'）、低频复查（'slow'），还是没有（null）。 */
export function _wakeTimerOf(key, sid) { const t = wakeTimers.get(K(key, sid)); return t ? (t.slow ? 'slow' : 'fast') : null; }
// opts.slow：这次是低频复查（显式标，不从延迟推断——重启读回排的那次延迟也可能正好是一分钟）。
// 挂着的低频复查可以被有新情况的快判（子会话收尾 / 停下、新条目）换掉；别的一律去重——尤其重启读回排的那次补唤醒
// （等的是重启后的补送窗口，不许被别的事件提前，D1），和改版前一样先到先占。
export function scheduleWake(ctx, sid, attempt = 0, delay = WAKE_DELAY_MS, { slow = false } = {}) {
  const k = K(ctx.key, sid);
  const fresh = !slow && attempt === 0 && delay <= WAKE_DELAY_MS;   // 有新情况的头一次快判（wakeDue 用）
  const cur = wakeTimers.get(k);
  if (cur) {
    if (!(cur.slow && !slow)) {
      // 去重照旧（先到先占，不换定时器）。只记一笔给 wakeDue：挂着的是一次补判、这时又来了新情况——它到点多半就能开出一轮
      if (fresh && cur.retry) cur.due = true;
      return;
    }
    wakeTimer.clear(cur);
    wakeTimers.delete(k);
  }
  const t = wakeTimer.set(() => {
    wakeTimers.delete(k);
    wake(ctx, sid).then((r) => {
      if (!r || r.ok) return;
      if (r.reason === 'busy' || r.reason === 'live') { if (attempt < RETRY_MAX) scheduleWake(ctx, sid, attempt + 1, RETRY_MS); return; }
      if (r.reason === 'children working' && attempt < RETRY_MAX) { scheduleWake(ctx, sid, attempt + 1, RETRY_MS); return; }
      if (r.reason === 'children working' || r.reason === 'queued') {
        const next = Math.max(attempt, RETRY_MAX) + 1;
        if (next <= RETRY_MAX + SLOW_MAX) scheduleWake(ctx, sid, next, SLOW_MS, { slow: true });
      }
    }).catch((e) => console.log('[family] wake failed:', e && e.message));
  }, delay);
  if (t.unref) t.unref();
  t.slow = !!slow;
  t.retry = !slow && attempt > 0;
  t.due = fresh;
  wakeTimers.set(k, t);
}

// 唤醒：收件箱有东西、它没在跑 → 开一轮把收件箱送进去。
// 只有汇报（没有直接消息、回执）时还要等所有子会话都停下（官方同款），用户手动停掉的那轮的汇报不唤醒。
// 别家的会话（ownInbox 的那家不会进到这里：不往 bridge 的收件箱里放它的东西）：在跑也照送——driver.deliver(ifBusy:'steer')
// 先插话、插不进由它自己排队或回 busy；它回 woke（无头开了一轮）时连续自动续计数加一（12-05，原来外部会话不计，可以被无限续）。
// inRun = 在跑插入（insertRunning）：不等子会话都停下，引言用「有子会话收工了」那句。
// 外部会话在跑、驱动会插话（caps.steer）：这次是插进它当前这一轮，不算自动续，不受连续上限扣；
// 外部会话空闲、这次会无头开一轮：先比同时在跑的上限，超了回 'live'，条目留在收件箱稍后再试。
// 要排在这一轮之后的条目（queue 标记，sendFor 的 ifBusy:'queue'，审查 S1）：对方在跑时一律不送（不插话、也不靠补判去插），
// 留在收件箱等对方这一轮收尾（它的收尾会再唤醒）；只剩它们时回 'queued'。对方空闲时和别的条目一样送（开一轮，计一次自动续）。
// ifBusy 参数留着兼容老调用方，不再起作用（排不排在后面看条目自己的标记）。
// 外面一层只管一件事：这次没开出一轮（任何原因、包括抛错）就告诉组模块重算一次（group-hooks.mjs settled）——
// 它按 wakeDue 给规划者标的「回报已到、马上处理」这时可能要摘掉。定时器里的判定、send / foreign 里直接调的都经这里。
// 组模块那边去抖 300ms 后才重算，读到的是补判排完之后的状态；签名没变不会推。没登记钩子 = 空操作。
export async function wake(ctx, sid, opts) {
  let r;
  try { r = await wakeInner(ctx, sid, opts); return r; }
  finally { if (!r || !r.ok) groupWakeSettled(ctx, sid); }
}
async function wakeInner(ctx, sid, { force = false, inRun = false, ifBusy: _ifBusy = 'steer' } = {}) {
  const k = K(ctx.key, sid);
  const all = currentInbox(ctx, sid);
  if (!all || !all.length || waking.has(k)) return { ok: false, reason: 'empty' };
  const agent = agentOf(ctx, sid);
  const foreign = agent !== 'claude';
  // 说完话、只在等后台任务的 Claude 会话按空闲对待：下面的规矩（等一起汇报的都停下、连续上限）照走，最后插进它挂着的这一轮，不另起
  const g = foreign ? null : findGenBySession(ctx.key, sid);
  const hold = !!(g && !g.done && typeof g.idleHold === 'function' && g.idleHold());
  if (!foreign && !hold && stateOf(ctx, sid) === 'working') return { ok: false, reason: 'busy' };
  const stuck = (i) => i.halted && !i.released;
  if (!all.some((i) => !i.quiet && !stuck(i)) && all.some(stuck)) return { ok: false, reason: 'halted' };
  // 工作组暂停着：发给组员的都先扣着，发给规划者的只放行直接消息；恢复时再送（collab/groups/control.mjs）
  const pz = groupPaused(ctx, agentOf(ctx, sid), sid);
  if (pz === 'member' || (pz === 'planner' && !all.some((i) => i.kind === 'message'))) return { ok: false, reason: 'paused' };
  let d = null, running = false;
  if (foreign) {
    d = driverFor(agent);
    if (!d || typeof d.deliver !== 'function' || ownInboxOf(agent)) return { ok: false, reason: `${labelOf(agent)} 没开，送不到那个会话` };
    running = stateOf(ctx, sid) === 'working';
  }
  let items = foreign && running ? all.filter((i) => !i.queue) : all;
  let held = foreign && running ? all.filter((i) => i.queue) : [];
  if (!items.length) return { ok: false, reason: 'queued' };
  // 一批只有一个身份：管理员代发的和他本人的分开送。先送本人的，一条开不起来的代发不该挡着他自己的
  const lent = !items.some((i) => !i.lent && !i.quiet) && items.some((i) => i.lent), as = inLane(ctx, lent);
  held = [...held, ...items.filter((i) => !!i.lent !== lent)];
  items = items.filter((i) => !!i.lent === lent);
  if (lent && foreign && !(as.agents || []).includes(agent)) return { ok: false, reason: `管理员代发的任务不能使用该成员的 ${labelOf(agent)}` };
  const steerIn = foreign && running && d.caps?.steer === true;
  // 暂停的项目对话：讨论串的汇报、消息都攒着，用户恢复时再送（resumeProject → wakeSoon）
  if (isProjectSession(ctx, sid) && isPaused(ctx, sid)) return { ok: false, reason: 'paused' };
  const hasMsg = items.some((i) => i.kind === 'message' || i.kind === 'receipt');
  // 只有汇报：「一起汇报」的子会话还有没停下的就等（原来的规矩）——但「分开汇报」的子会话交来的汇报不等（12-13）：
  // 先把它们送去（安静条目搭车），别的汇报留在收件箱，等「一起汇报」的都停下再送。一条分开汇报都没有就照旧回 children working
  let waiting = 0;
  if (!hasMsg && !inRun) {
    if (togetherChildWorking(ctx, sid)) {
      const now = items.filter((i) => i.quiet || isStage(i) || isEachReport(ctx, i.from));
      if (!now.some((i) => !i.quiet)) return { ok: false, reason: 'children working' };
      held = [...held, ...items.filter((i) => !now.includes(i))];
      items = now;
    }
    waiting = childrenWorking(ctx, sid);
  }
  // 只剩安静条目、又有被扣着的排后面的条目：回 'queued'（scheduleWake 据此转低频复查兜底）——不然挂着的快判以 quiet 结束、
  // sendFor 当时因去重没挂上的低频复查也就没了，整条链停在这里（复核留下的小兜底）。没有被扣着的照旧回 'quiet'
  if (!hasMsg && items.every((i) => i.quiet)) return { ok: false, reason: held.length ? 'queued' : 'quiet' };
  // 项目对话（协调者）靠汇报一轮轮推进，连续自动续的上限放宽（同时在跑 / 每日新开另有上限兜着）；协作空间里按空间配的
  const maxStreak = maxStreakFor(ctx, sid, agent);
  if (!force && !steerIn && (streak.get(k) || 0) >= maxStreak) {
    console.log(`[family] ${sid.slice(0, 8)} not woken: ${maxStreak} automatic turns in a row — holding ${items.length} item(s) for the user's next message`);
    return { ok: false, reason: 'streak' };
  }
  if (foreign && !running) {
    const maxLive = limitsFor(ctx, sid, agent).maxLive;
    if (liveFamilyTurns(ctx.key, ctx) >= maxLive) {
      console.log(`[family] ${sid.slice(0, 8)} not woken yet: ${maxLive} session-to-session turns already running`);
      return { ok: false, reason: 'live' };
    }
  }
  // 整包太长：按整条取舍（至少一条），剩下的留在收件箱，这一轮收尾时再送（审查 K3）
  const { take: sendNow, rest } = takeBatch(items);
  // 这一次已经把会话重新叫起来了：放不下留到下一次的，不再算「停下前扣住的」
  const keep = [...rest, ...held].map((i) => (i.halted ? { ...i, released: true } : i));
  waking.add(k);
  if (keep.length) inbox.set(k, keep); else inbox.delete(k);
  // 送的途中这几条仍算在盘上的收件箱里（inFlight），送出结果出来再落盘：途中服务挂了，重启后它们还在
  inFlight.set(k, sendNow);
  try {
    // origin.from 只取消息 / 汇报的发送方：只有回执的唤醒轮不算「父会话派的」（不然子会话收工又给父会话汇报一次）
    const from = [...new Set(sendNow.filter((i) => i.kind !== 'receipt' && !isStage(i)).map((i) => i.from))];
    const calls = msgCalls(sendNow);
    const family = { origin: { kind: 'inbox', from }, ...(calls.length ? { calls } : {}) };
    const r = hold ? steerHeld(as, g, sid, sendNow, calls, waiting)
      : foreign
      ? await deliverToDriver(as, d, agent, sid, withAddenda(ctx, agent, sid, composeInbox(sendNow, agent, ctx, { partial: inRun, waiting, lean: leanFor(ctx, agent, sid) }), { reporting: reportingOf(sendNow) }), { ifBusy: 'steer', from, family })
      : await startTurn(as, sid, { message: withAddenda(ctx, 'claude', sid, composeInbox(sendNow, 'claude', ctx, { waiting, lean: leanFor(ctx, 'claude', sid) }), { reporting: reportingOf(sendNow) }), family, maxLive: limitsFor(ctx, sid, 'claude').maxLive, whole: true });
    groupAttached(ctx, agent, sid, !!(r && r.ok));   // 第 4 期：看板摘要块真的送出去了才算附过
    if (r.ok) for (const id of calls) { if (callById(ctx, id)?.state === 'held') updateCall(ctx, id, { state: 'running' }); }
    if (hold && r.ok) setStreak(k, (streak.get(k) || 0) + 1);
    if (foreign && r.ok && r.how === 'woke') {
      setStreak(k, (streak.get(k) || 0) + 1);
      noteForeignStarted(ctx, agent, sid);
    }
    if (!r.ok) {
      const back = inbox.get(k) || [];
      inbox.set(k, [...sendNow.filter(i => !i.waitId || !back.some(b => b.kind === 'note' && b.from === i.from)), ...back]);
      console.log(`[family] ${sid.slice(0, 8)} wake failed: ${r.reason}`);
    }
    return r;
  } finally { waking.delete(k); inFlight.delete(k); persistSoon(ctx.key); }
}

// 送进正挂着等后台任务的 Claude 会话：CLI 收到会当场开一段作答，后台任务照跑
function steerHeld(ctx, g, sid, items, calls, waiting) {
  if (crossLane(ctx, g)) return { ok: false, reason: 'busy' };
  const u = g.steer({ message: withAddenda(ctx, 'claude', sid, composeInbox(items, 'claude', ctx, { waiting, lean: leanFor(ctx, 'claude', sid) }), { reporting: reportingOf(items) }), attachments: [] });
  if (!u) return { ok: false, reason: 'busy' };
  noteUnread(g, u, items);
  for (const it of items) if (it.kind === 'message') (g.familyTouched ||= new Set()).add(it.from);
  for (const id of calls) (g.familyCalls ||= new Set()).add(id);
  return { ok: true, how: 'woke' };
}

// 整包按整条取舍：从头取，大致总长（正文 + 每条信封的余量）超过 BATCH_MAX 就停（至少取一条）；没超就全取（和原来一样）
function takeBatch(items) {
  let size = 0, i = 0;
  for (; i < items.length; i++) {
    const it = items[i];
    size += String((it && it.text) || '').length + 600;
    if (i > 0 && size > BATCH_MAX) break;
  }
  return { take: items.slice(0, i), rest: items.slice(i) };
}

// 交给别家驱动送进去（唤醒 / 在跑插入用）：结果映射成 wake 的口径 { ok, how } / { ok:false, reason }（busy → 'busy'，调度器会再试）
async function deliverToDriver(ctx, d, agent, sid, text, opts) {
  try {
    const r = await d.deliver(ctx, sid, text, opts);
    if (r && r.ok) return { ok: true, how: r.how === 'queued' ? 'queued' : r.how === 'inserted' ? 'inserted' : 'woke' };
    return { ok: false, reason: r && r.busy ? 'busy' : (r && r.reason) || `${labelOf(agent)} 没收下` };
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
}
