// 会话协作内核·子会话停下等人时告诉派它的会话：
// 子会话停在待批准 / 提问 / 计划确认的卡片上时，它那一轮没有收尾，不会有汇报；派活方只看得到「正在干活」，会一直等下去。
//   watchTurn(ctx, agent, sid)   一轮开工时登记（只有登记过的会话才查，平时总线事件零开销）
//   reminderLive(ctx, item, to)  压在 to 那里没送出去的提醒（在等用户 / 停滞）还算不算数：卡片处理掉、换了一张，或子会话已不在 to 名下，就不送了
// 只告诉直接派活的那一层；用户自己在子会话里聊的那一轮不通知（卡片就在用户眼前）。
import { randomUUID } from 'node:crypto';
import { busTap } from '../bus.mjs';
import { findGenBySession } from '../gen.mjs';
import { laneKey } from '../principal.mjs';
import { callsOf } from '../../collab/calls.mjs';
import { needsOf, needOf, needLine } from '../../collab/need.mjs';
import { enabled, wakeTimer } from './state.mjs';
import { familyLink, ownInboxOf } from './links.mjs';
import { answeredCall, autoFamily, drivenByParent, noteToOwn, parentGone } from './turn.mjs';
import { insertRunning, push, scheduleWake } from './wake.mjs';

// 卡片刚出来先等一会儿再通知：用户多半就在旁边，当场批掉的不必惊动派活方
let HOLD_MS = 10_000;
let SETTLE_MS = 300;
export function _setNeedTiming({ hold, settle } = {}) { HOLD_MS = hold ?? 10_000; SETTLE_MS = settle ?? 300; }

const EVENTS = new Set(['question', 'agy.run', 'codex.run', 'dimensio.run', 'run.start', 'run.end']);
const MAX_PER_KEY = 500;
const watched = new Map();   // ctx.key -> Map(sid -> { ctx, agent, cardId, since, waitId })
const timers = new Map();    // ctx.key -> { t, due }

export function resetNeeds() {
  for (const x of timers.values()) wakeTimer.clear(x.t);
  timers.clear(); watched.clear();
}

export function watchTurn(ctx, agent, sid) {
  if (!enabled(ctx) || !sid) return;
  let m = watched.get(ctx.key);
  if (!m) watched.set(ctx.key, m = new Map());
  const old = m.get(sid);
  m.delete(sid);
  m.set(sid, { cardId: '', since: 0, waitId: '', ...old, ctx, agent: agent || 'claude' });
  while (m.size > MAX_PER_KEY) m.delete(m.keys().next().value);
  scanIn(ctx.key, SETTLE_MS);
}

// 同一个账号只挂一个定时器，留最早到点的那个
function scanIn(key, ms) {
  const due = Date.now() + ms;
  const had = timers.get(key);
  if (had && had.due <= due) return;
  if (had) wakeTimer.clear(had.t);
  timers.set(key, { due, t: wakeTimer.set(() => {
    timers.delete(key);
    try { scan(key); } catch (e) { console.log('[family] 查子会话的待处理卡片出错：', e && e.message); }
  }, ms) });
}

busTap((key, obj) => { if (watched.has(key) && obj && EVENTS.has(obj.type)) scanIn(key, SETTLE_MS); });

function scan(key) {
  const cards = new Map();   // 每家只问一次驱动；管理员代发的那一格能用的 agent 可能不同，分开问
  let next = Infinity;
  const look = (sid, w) => {
    const link = familyLink(w.ctx, sid);
    if (!link || !link.parent) return;
    const ck = laneKey(w.ctx) + '|' + w.agent;
    if (!cards.has(ck)) cards.set(ck, needsOf(w.ctx, w.agent));
    const need = cards.get(ck).get(sid);
    if (!need) { w.cardId = ''; w.since = 0; w.waitId = ''; return; }
    if (need.id !== w.cardId) { w.cardId = need.id; w.since = Date.now(); w.waitId = ''; }
    if (w.waitId) return;
    const left = w.since + HOLD_MS - Date.now();
    if (left > 0) { next = Math.min(next, left); return; }
    if (byParent(w.ctx, w.agent, sid, link)) tellParent(w, sid, link, need);
  };
  for (const [sid, w] of watched.get(key) || []) {
    try { look(sid, w); } catch (e) {
      console.log('[family] 查子会话的待处理卡片出错：', sid, e && e.message);
      // 一个会话出错不连累别的；这张卡当作还没通知过，过一个等待期再试
      if (w.cardId) { w.waitId = ''; w.since = Date.now(); next = Math.min(next, HOLD_MS); }
    }
  }
  if (next < Infinity) scanIn(key, next);
}

const openCalls = (ctx, agent, sid) => callsOf(ctx, { agent, sid }).filter((c) => c.to.sid === sid && (c.state === 'starting' || c.state === 'running'));
const openCall = (ctx, agent, sid, link) => openCalls(ctx, agent, sid).find((c) => c.from.sid === link.parent);

function byParent(ctx, agent, sid, link) {
  if (parentGone(ctx, link)) return false;
  if (agent === 'claude') { const g = findGenBySession(ctx.key, sid); return !!g && !g.done && drivenByParent(g, link); }
  const open = openCalls(ctx, agent, sid);
  // 这一轮是别的会话叫起来的（父会话自己的调用已经结案）：不算派活方的事
  if (open.length) return open.some((c) => c.from.sid === link.parent);
  return !!autoFamily.get(`${ctx.key}|${agent}|${sid}`)?.from.includes(link.parent);
}

function tellParent(w, sid, link, need) {
  const { ctx, agent } = w;
  w.waitId = randomUUID();
  const call = agent === 'claude' ? answeredCall(ctx, findGenBySession(ctx.key, sid), sid, link) : openCall(ctx, agent, sid, link)?.id || link.call;
  const note = {
    kind: 'note', from: sid, name: link.name, title: link.title, status: 'waiting', waitId: w.waitId, text: needLine(need, 400), at: Date.now(),
    ...(agent !== 'claude' ? { fromAgent: agent } : {}), ...(call ? { call } : {}),
  };
  const pa = link.parentAgent || 'claude';
  if (ownInboxOf(pa)) return noteToOwn(ctx, pa, link.parent, note);
  push(ctx, link.parent, note);
  // 插进父会话正在跑的那一轮时只带这一条：攒着的别的汇报照各自的规矩送
  if (pa === 'claude' && insertRunning(ctx, link.parent, { only: (i) => i.waitId === note.waitId })) return;
  scheduleWake(ctx, link.parent);
}

export function reminderLive(ctx, item, to) {
  // 移出会话树、删除、改挂给别的会话之后，那一轮可能还停在卡片上，但已经不归 to 管
  if (familyLink(ctx, item.from)?.parent !== to) return false;
  if (item.status === 'waiting') {
    const w = watched.get(ctx.key)?.get(item.from);
    return !!w && !!item.waitId && w.waitId === item.waitId && needOf(w.ctx, w.agent, item.from)?.id === w.cardId;
  }
  const g = findGenBySession(ctx.key, item.from);
  return !!g && !g.done && !g.userTouched && g.bgWait?.id === item.waitId;
}
