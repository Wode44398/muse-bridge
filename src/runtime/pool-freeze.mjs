// 号池「冻结」：管理员让某个号暂时不生效——不接新请求，路由也不选它，到点自动解冻。
// Claude 订阅号池、Antigravity 号池、Codex 号池共用这一份口径：账号上存 freeze: { at, until }（until 0 = 直到手动解冻）。
//
// 冻结和撞墙冷却的区别：冷却的号在各号都满了时仍可能被「退一步」选上（快满的号总比报错强）；
// 冻结是管理员明说「别用它」，任何退路都不退到它身上。所以各号池的路由在算候选之前就把冻结的号滤掉，
// 而不是把它当成又一种「额度被挡住」。到期判断全靠读的时候现算，不起定时器：解冻后下一个请求自然又能选到它。

export const FREEZE_MIN_MS = 60_000;
export const FREEZE_MAX_MS = 90 * 86400_000;

/** 落盘 / 读盘时规整：不认识的形状、已经过期的都当没冻结（返回 null）。 */
export function normFreeze(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const at = Number(raw.at) > 0 ? Math.floor(Number(raw.at)) : now;
  const until = Number(raw.until) > 0 ? Math.floor(Number(raw.until)) : 0;
  if (until && until <= now) return null;
  return { at, until };
}

/** 这个号此刻是否冻结着（acct.freeze 见文件头）。 */
export function isFrozen(acct, now = Date.now()) {
  const f = acct && acct.freeze;
  return !!f && typeof f === 'object' && (!f.until || f.until > now);
}

/** 新的冻结记录。forMs：冻多久（毫秒）；0 / 不给 = 直到手动解冻。夹在 1 分钟到 90 天之间。 */
export function makeFreeze(forMs, now = Date.now()) {
  const n = Math.floor(Number(forMs) || 0);
  const ms = n > 0 ? Math.max(FREEZE_MIN_MS, Math.min(FREEZE_MAX_MS, n)) : 0;
  return { at: now, until: ms ? now + ms : 0 };
}

/** 给前端的字段：{ frozen, frozenAt, frozenUntil }（frozenUntil 0 = 直到手动解冻）。 */
export function freezeView(acct, now = Date.now()) {
  if (!isFrozen(acct, now)) return { frozen: false, frozenAt: 0, frozenUntil: 0 };
  return { frozen: true, frozenAt: acct.freeze.at || 0, frozenUntil: acct.freeze.until || 0 };
}

/** 接口请求体里的冻结参数：{ frozen: bool, forMs?: number }。认不出 frozen 回 null。 */
export function freezeRequest(body) {
  if (!body || typeof body.frozen !== 'boolean') return null;
  return { frozen: body.frozen, forMs: Math.max(0, Math.floor(Number(body.forMs) || 0)) };
}

// 各号池冻结接口回的报错（前端 tr() 翻译，键在 web/src/i18n/en/pool-freeze.js）。
export const FREEZE_ERR = Object.freeze({
  lastOne: '至少保留一个未冻结的账号',
  frozenActive: '该账号已冻结，请先解冻，再切换',
  deleteLeavesFrozen: '删除后账号池中将只剩已冻结的账号，请先解冻一个账号',
});
