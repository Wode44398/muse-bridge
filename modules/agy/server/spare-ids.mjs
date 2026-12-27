// 哪些会话 id 是预建着、还没被用上的（spare.mjs 登记）：会话列表把它们滤掉。
// 单独成文件、不引任何东西，sessions.mjs 引它不会和 spare.mjs 绕成环。

// 都按身份分开记（键 = <ctx.key>|<sessionId>）：编号是各人自己的进程报上来的，不能拿一个编号就把别人的会话藏起来。
const checks = new Map();   // 键 → () => boolean（还算不算备用）
const leftovers = new Set(); // 上次 bridge 意外退出留下、还没收尸的
const keyOf = (ctx, sessionId) => (sessionId ? `${ctx?.key || 'admin'}|${sessionId}` : '');
let sweeper = null;          // spare.mjs 登记：(ctx) => void，列会话前收拾上次留下的备用会话

export function setSpareSweeper(fn) {
  sweeper = typeof fn === 'function' ? fn : null;
}

/** 列会话前调：上次 bridge 意外退出时没来得及收尸的备用会话，先认出来藏好（真删在后台） */
export function sweepSpareLeftovers(ctx) {
  try { sweeper?.(ctx); } catch {}
}

export function registerSpareId(ctx, sessionId, stillSpare) {
  const k = keyOf(ctx, sessionId);
  if (k) checks.set(k, stillSpare);
}

export function unregisterSpareId(ctx, sessionId) {
  checks.delete(keyOf(ctx, sessionId));
}

export function noteLeftoverSpare(ctx, sessionId, on = true) {
  const k = keyOf(ctx, sessionId);
  if (!k) return;
  if (on) leftovers.add(k); else leftovers.delete(k);
}

export function isAgySpareSession(ctx, sessionId) {
  const k = keyOf(ctx, sessionId);
  if (!k) return false;
  if (leftovers.has(k)) return true;
  const check = checks.get(k);
  if (!check) return false;
  try { return !!check(); } catch { return false; }
}

export function _resetSpareIdsForTest() {
  checks.clear();
  leftovers.clear();
  sweeper = null;
}
