// 调用台账（页内用）：一条会话发出与收到的调用。对话里的派出卡靠它画已经不在跑的那几行（已回报 / 失败），
// 成员这一侧靠它知道「这一轮的结果交给了谁」（lib/collab/relayCore.js 的 reportsForTurns）。
//
// useCalls(agent, sessionId) 开始盯一条会话：取一次 GET /api/collab/calls?session=&agent=，之后跟总线 collab.call
//（精简视图，服务端 src/collab/calls.mjs 的 callView）逐条并进来；重连（hello）重取。数据只在内存里。
// 跟着 hub 走（hub.svelte.js 留的口子）：
//   · 协作功能没开（老服务端、还没连上）时不取——等 hub 有了数据再补；
//   · 换了人、服务端换成老版本（hub 整块关掉）：上一个身份的数据清掉，在盯的会话等新身份的数据到了重取；
//   · hub 被调试口冻结时不听真的总线、不取真的接口。
// 接口回 401 / 403 / 404 = 这个身份没有这套功能：当没有，等下一次 hello 再试。
//
// 一条调用 = { id, at, kind: 'spawn' | 'message' | 'open', state, receipt, turns, endedAt, from: { agent, sid, title, name },
//              to: { agent, sid, title, name }, title /* 派活时起的标题 */, result /* 前 200 字 */, userTouched, dir }
//   state  starting | running | done | failed | stopped | held | refused | collected
//   dir    'out' = 这条会话发出的，'in' = 发给这条会话的
import { busOn } from '../bus.js';
import { collabOn, collabFrozen, onCollabDerive } from './hub.svelte.js';
import { getCalls, isGone } from './api.js';

const LIMIT = 200;        // 接口一次最多给这么多（新的在前）
const RELOAD_MS = 300;
const KEEP = 12;          // 不再有人盯的会话先留着这么多条（来回切会话不用每次重取）；重连时清掉
const NONE = Object.freeze([]);

let state = $state.raw({});       // '<agent>:<会话 id>' → 调用（新的在前）
const watched = new Map();        // 键 → 有几处在盯
const idleKeys = [];              // 已经没人盯、数据还留着的键（旧的在前）。state 里的键要么在盯、要么在这里——不留孤儿
const inflight = new Set(), again = new Set(), timers = new Map();
const stale = new Set();          // 在盯、该取而还没取的键（功能没开时攒着；重连、换身份之后要重取的）
let gone = false;
let epoch = 0;                    // hub 整块关掉一次加一：在路上的请求回来发现变了就不作数
let offBus = null;

const keyOf = (agent, sessionId) => `${agent || 'claude'}:${sessionId}`;
const sideOf = (c, agent, sid) => {
  const hit = (e) => !!e && e.sid === sid && (e.agent || 'claude') === agent;
  return hit(c.from) ? 'out' : hit(c.to) ? 'in' : '';
};

function put(key, list) { state = { ...state, [key]: list }; }
function drop(key) {
  if (!(key in state)) return;
  const next = { ...state };
  delete next[key];
  state = next;
}
// 没人盯了、数据还在：进「先留着」的名单（超出的丢最早的）
function park(key) {
  if (!(key in state) || watched.has(key)) return;
  if (!idleKeys.includes(key)) idleKeys.push(key);
  while (idleKeys.length > KEEP) drop(idleKeys.shift());
}

function load(key) {
  timers.delete(key);
  if (!watched.has(key) || gone) return;
  if (collabFrozen() || !collabOn()) { stale.add(key); return; }   // 功能没开 / 冻结着：先记着，等 hub 的数据到了再取（flush）
  if (inflight.has(key)) { again.add(key); return; }
  stale.delete(key);
  inflight.add(key);
  const my = epoch;
  const i = key.indexOf(':');
  getCalls({ session: key.slice(i + 1), agent: key.slice(0, i), limit: LIMIT }).then((r) => {
    if (my !== epoch) return;                       // 上一个身份的答复：不落进来
    put(key, Array.isArray(r && r.calls) ? r.calls.filter((c) => c && c.id) : []);
    park(key);                                      // 请求在路上时已经没人盯了：数据照留，但要进「先留着」的名单，否则它既不更新也不清
  }, (e) => {
    if (my !== epoch) return;
    if (isGone(e)) { gone = true; again.clear(); stale.clear(); idleKeys.length = 0; state = {}; }
  }).finally(() => {
    inflight.delete(key);
    if (again.delete(key)) reload(key);
  });
}
function reload(key, delay = RELOAD_MS) {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => load(key), delay));
}
// 攒着的那些：功能开着就去取
function flush(delay = 0) {
  if (gone || !stale.size || collabFrozen() || !collabOn()) return;
  for (const key of [...stale]) { stale.delete(key); if (watched.has(key)) reload(key, delay); }
}

function onBus(ev) {
  if (!ev || !ev.type || collabFrozen()) return;
  if (ev.type === 'hello') {
    // 重连：断着的那一段可能漏了事件。没人盯的不留，有人盯的重取（功能还开着才取；老服务端由 hub 关掉整块，这里不打接口）
    gone = false;
    for (const k of idleKeys.splice(0)) drop(k);
    for (const k of watched.keys()) stale.add(k);
    flush(200);
    return;
  }
  const c = ev.type === 'collab.call' ? ev.call : null;
  if (!c || !c.id) return;
  // 首取还在路上的：那一份可能是这条事件之前的，回来后补取一次
  for (const key of inflight) { const i = key.indexOf(':'); if (sideOf(c, key.slice(0, i), key.slice(i + 1))) again.add(key); }
  let next = null;
  for (const [key, list] of Object.entries(state)) {
    const i = key.indexOf(':');
    const dir = sideOf(c, key.slice(0, i), key.slice(i + 1));
    if (!dir) continue;
    const rest = list.filter((x) => x.id !== c.id);
    const at = Number(c.at) || 0;
    let pos = rest.findIndex((x) => (Number(x.at) || 0) <= at);
    if (pos < 0) pos = rest.length;
    rest.splice(pos, 0, { ...c, dir });
    (next ||= { ...state })[key] = rest.slice(0, LIMIT);
  }
  if (next) state = next;
}

// hub 整块关掉（换了人、服务端换成老版本、接口对这个身份不存在）：上一个身份的台账不能留；在盯的等新的数据到了重取
function reset() {
  epoch++;
  gone = false;
  again.clear();
  for (const id of timers.values()) clearTimeout(id);
  timers.clear();
  idleKeys.length = 0;
  for (const k of watched.keys()) stale.add(k);
  if (Object.keys(state).length) state = {};
}
onCollabDerive((input) => { if (!input) reset(); else flush(); });

/**
 * 开始盯这条会话的调用（对话里有派出卡 / 转来卡的会话打开时调）。回注销函数（换会话、卸载时调）。
 * agent = 这条会话是哪一家的；sessionId 为空时什么都不做。协作功能没开时先记着，不打接口。
 */
export function useCalls(agent, sessionId) {
  if (typeof window === 'undefined' || !sessionId) return () => {};
  const key = keyOf(agent, sessionId);
  if (!offBus) offBus = busOn(onBus);
  const n = watched.get(key) || 0;
  watched.set(key, n + 1);
  const at = idleKeys.indexOf(key);
  if (at >= 0) idleKeys.splice(at, 1);
  if (!n && !(key in state) && !inflight.has(key)) load(key);
  let on = true;
  return () => {
    if (!on) return;
    on = false;
    const left = (watched.get(key) || 1) - 1;
    if (left > 0) { watched.set(key, left); return; }
    watched.delete(key);
    stale.delete(key);
    clearTimeout(timers.get(key)); timers.delete(key);
    park(key);
  };
}

/** 这条会话的调用（新的在前）；没取到、没有这套功能、没在盯都回 []。响应式。 */
export function callsOf(agent, sessionId) {
  return (sessionId && state[keyOf(agent, sessionId)]) || NONE;
}
