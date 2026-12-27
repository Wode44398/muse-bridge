// 成员沙箱现在的状态，全仓只认这一份：
//   off          没开多用户，或服主没开沙箱
//   unsupported  开了，但这个平台做不到（不是 Linux）：成员照旧按逻辑隔离跑，不开放自带订阅类账号
//   ready        自检通过
//   failed       该用却用不了：成员的进程一律不起（不退回到不隔离地跑），原因给界面
import { boxWanted } from './settings.mjs';

let cur = { state: 'off', reason: '', checks: [], at: 0 };
const listeners = new Set();

export const boxState = () => ({ ...cur, checks: cur.checks.map((c) => ({ ...c })) });
export function setBoxState(next) {
  const was = cur.state;
  cur = { state: next.state, reason: next.reason || '', checks: next.checks || [], at: Date.now() };
  if (was !== cur.state) for (const fn of listeners) { try { fn(boxState(), was); } catch (e) { console.error('[member-box] 状态监听出错：', e?.message || e); } }
}
/** 状态变了（ready ↔ failed …）：fn(现在, 之前的 state)。返回撤销函数。 */
export function onBoxState(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** 成员的进程是不是该进沙箱（该进但用不了 = 不起，见 assertBoxReady）。 */
let forced = null;
export const boxApplies = () => forced ?? (process.platform === 'linux' && boxWanted());
/** 选号、记账这些不碰真沙箱的逻辑，在别的平台上也要测得到。 */
export const boxFaked = () => forced === true;
export function _forceBoxForTest(on) { forced = on; setBoxState({ state: on ? 'ready' : 'off' }); }
export const boxReady = () => cur.state === 'ready';

export function assertBoxReady() {
  if (cur.state === 'ready') return;
  throw Object.assign(new Error(`成员沙箱不可用${cur.reason ? '：' + cur.reason : ''}。请联系管理员。`), { code: 'MEMBER_BOX', status: 503 });
}
