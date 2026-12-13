// 宿主里「会影响画面先后」的延时（会话协作的唤醒判定、协作在跑表的去抖与限频……）统一走这里，不直接 setTimeout。
// 默认就是 setTimeout / clearTimeout。演出台（src/stage/）在演出实例里换成挂在演出时钟上的实现：逐帧录制时这些延时
// 按演出时间到点，同一份剧本每次录，广播都落在同一帧上。普通实例永远是默认实现。
//
// 只给「到点后会改界面」的延时用；心跳、清扫、落盘重试这类不影响画面的照旧用 setTimeout。
// 返回的句柄只能交回 hostTimer.clear；别对它调 unref / refresh（演出实现的句柄是普通对象）。

const REAL = { set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clear: (t) => clearTimeout(t) };
let impl = REAL;

/** 演出台用：换实现（传 null 换回默认）。 */
export function _setHostTimerImpl(next) { impl = next || REAL; }

export const hostTimer = {
  set: (fn, ms) => impl.set(fn, ms),
  clear: (t) => { if (t != null) impl.clear(t); },
};
