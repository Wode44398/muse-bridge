// 「＋新目标」正在开规划者会话、还没拿到会话 id 的组（独立审查：createGroup 失败时别留下「自以为是规划者」的会话）。
//
// 先占位再开：createGroup 先生成组 id、在这里记一条占位（只在内存里，不写组记录——所以它不进 listGroups / 总览 / 推送，
// 主页上不会闪出一个「待接任」的空壳），再以用户身份开规划者会话：
//   · 拿到会话 id → 写组记录、撤掉占位（正常路径）；
//   · chat.send 抛错（等满 90 秒）或回来了却没有会话 id → 占位转成「待认领」，保留 CLAIM_MS（2 分钟）：那条会话要是其实开出来了、
//     只是 id 来晚了，它照首条说明第一次以这个组 id 调 collab.board_set 时认领成规划者（board.mjs setBoard）；过期没人认领就撤掉。
// 重复点击：同一个身份、同一个协作空间、同一家、同一个目标文本，占位还在时——还在开就等同一个结果，待认领就回 409「正在创建」。
// 只在内存：重启后占位全丢（那时晚到的会话调 board_set 会按「没有这个组」被拒，它不会另建一组冒充用户定的目标）。

import { samePath } from '../paths.mjs';

let CLAIM_MS = 120_000;
let OPENING_MS = 5 * 60_000;   // 「还在开」的兜底时限：chat.send 自己最多等 90 秒，这里只防它永远不回
const byId = new Map();        // 组 id → entry
const MAX = 500;

// entry = { id, key, space, goal, agent, strict, state: 'opening' | 'waiting', expiresAt, promise }
const alive = (e, now = Date.now()) => !!e && e.expiresAt > now;
function sweep(now = Date.now()) {
  for (const [id, e] of byId) if (!alive(e, now)) byId.delete(id);
}

/** 同一个身份、同一个空间、同一家、同一个目标还在等的那一条（没有 null）。 */
export function pendingSame(ctx, { space, agent, goal }) {
  sweep();
  for (const e of byId.values()) {
    if (e.key === ctx.key && e.agent === agent && e.goal === goal && samePath(e.space, space)) return e;
  }
  return null;
}

/** 记一条「正在开」的占位。返回 entry（调用方之后把开会话的 Promise 挂到 entry.promise 上）。 */
export function openPending(ctx, { id, space, goal, agent, strict }) {
  sweep();
  const e = { id, key: ctx.key, space, goal, agent, strict: strict === true, state: 'opening', expiresAt: Date.now() + OPENING_MS, promise: null };
  byId.set(id, e);
  while (byId.size > MAX) byId.delete(byId.keys().next().value);
  return e;
}

/** 开会话失败（抛错 / 没有会话 id）：转成「待认领」，CLAIM_MS 后过期。 */
export function awaitClaim(id) {
  const e = byId.get(id);
  if (!e) return;
  e.state = 'waiting';
  e.promise = null;
  e.expiresAt = Date.now() + CLAIM_MS;
}

/** 撤掉占位（拿到会话 id 写好了记录、或被认领了）。 */
export function dropPending(id) { byId.delete(id); }

/** 这个组 id 此刻能被这个身份认领吗：有占位、是这个身份的、没过期 → entry；否则 null。 */
export function claimable(ctx, id) {
  const e = byId.get(String(id || ''));
  if (!e || e.key !== ctx.key || !alive(e)) return null;
  return e;
}

/** 测试用：换掉两个时限（null = 复原）、清空。 */
export function _setPendingTimes({ claimMs = null, openingMs = null } = {}) { CLAIM_MS = claimMs ?? 120_000; OPENING_MS = openingMs ?? 5 * 60_000; }
export function _resetPending() { byId.clear(); _setPendingTimes(); }
