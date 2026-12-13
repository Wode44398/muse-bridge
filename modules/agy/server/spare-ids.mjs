// 哪些会话 id 是预建着、还没被用上的（spare.mjs 登记）：会话列表把它们滤掉。
// 单独成文件、不引任何东西，sessions.mjs 引它不会和 spare.mjs 绕成环。

const checks = new Map();   // sessionId → () => boolean（还算不算备用）
const leftovers = new Set(); // 上次 bridge 意外退出留下、还没收尸的
let sweeper = null;          // spare.mjs 登记：(ctx) => void，列会话前收拾上次留下的备用会话

export function setSpareSweeper(fn) {
  sweeper = typeof fn === 'function' ? fn : null;
}

/** 列会话前调：上次 bridge 意外退出时没来得及收尸的备用会话，先认出来藏好（真删在后台） */
export function sweepSpareLeftovers(ctx) {
  try { sweeper?.(ctx); } catch {}
}

export function registerSpareId(sessionId, stillSpare) {
  if (sessionId) checks.set(String(sessionId), stillSpare);
}

export function unregisterSpareId(sessionId) {
  checks.delete(String(sessionId || ''));
}

export function noteLeftoverSpare(sessionId, on = true) {
  const id = String(sessionId || '');
  if (!id) return;
  if (on) leftovers.add(id); else leftovers.delete(id);
}

export function isAgySpareSession(sessionId) {
  const id = String(sessionId || '');
  if (!id) return false;
  if (leftovers.has(id)) return true;
  const check = checks.get(id);
  if (!check) return false;
  try { return !!check(); } catch { return false; }
}

export function _resetSpareIdsForTest() {
  checks.clear();
  leftovers.clear();
  sweeper = null;
}
