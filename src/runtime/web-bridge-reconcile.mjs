// Web Bridge 对账：用户浏览器里的会话标签组，会话没了就收掉。
//
// 扩展自己只知道「这个组多久没人动」（闲置 30 分钟折叠、24 小时收掉，见 bridge build/client/web-bridge/background.js）；
// 会话是不是已经删了 / 归档了只有服务端知道。所以由这里问设备：op browsers { owners:true } → 每个浏览器里还留着标签的会话，
// 逐个经协作驱动（collab/drivers.mjs 的 exists）核对，没了的再发 op browsers { release:[会话键] }，客户端的
// WebBridgeHub.releaseOwners 转给扩展：agent 开的标签关掉、用户的标签交还，标签组随之消失。
//
// 什么时候对：
//   · 有 agent 用了这台电脑上用户的浏览器（devices.mjs deviceDispatch 的 op browser 成功后）——新组出现的时刻顺手收旧组，
//     同一台设备 5 分钟内只对一次；
//   · 总线上出现会话归档 / 删除类事件（bus.mjs busTap）——只对这个身份之前用过浏览器的设备，几秒内合并成一次。
// 设备当时不在线就什么都不做：下次用浏览器时会再对；一直不用，扩展那边 24 小时也会自己收。
// 状态只在内存里（设备 → 上次是谁在用）：服务重启后等下一次浏览器操作再接上。

import { busTap } from './bus.mjs';
import { localArchiveFlag } from './session-archive.mjs';

const USE_GAP_MS = 5 * 60_000;      // 浏览器操作触发的对账：同一台设备的最小间隔
const EVENT_GAP_MS = 20_000;        // 总线事件触发的：最小间隔
const USE_DELAY_MS = 15_000;        // 操作之后等一会儿再对，不和正在进行的动作抢设备通道
const EVENT_DELAY_MS = 4_000;
// 刚用过浏览器的会话不收：新会话的第一轮里，驱动可能还查不到它（会话文件还没落盘）
const FRESH_MS = 3 * 60_000;
const RETRY_MS = FRESH_MS + 30_000;
const OP_TIMEOUT_MS = 8_000;
const BUS_TYPES = new Set(['archive', 'session.gone', 'agy.sessions']);

const devices = new Map();   // 设备 id → { ctx, send, last, timer, running }

let driverOf = async (by) => (await import('../collab/drivers.mjs')).getDriver(by);
/** 测试用：换掉取驱动的办法。 */
export function _setDriverLookup(fn) { driverOf = fn; }
export function _resetReconcile() {
  for (const s of devices.values()) clearTimeout(s.timer);
  devices.clear();
}

/** 这个会话是不是已经结束了（删了 / 归档了）。拿不准一律算没结束。 */
export async function sessionEnded(ctx, by, session) {
  const sid = String(session || '');
  if (!sid || sid === '-') return false;
  try {
    if (by === 'claude' && localArchiveFlag(ctx, sid) === true) return true;
    const d = await driverOf(String(by || ''));
    if (!d || typeof d.exists !== 'function') return false;
    return (await d.exists(ctx, sid)) === false;
  } catch { return false; }
}

/**
 * 对一台设备的账。send(op, args, timeoutMs) 把 op 派到那台设备。
 * 返回 { released: [会话键], fresh: 已结束但刚用过、这次先没收的个数 }。
 */
export async function reconcileDevice(ctx, send) {
  const r = await send('browsers', { owners: true }, OP_TIMEOUT_MS);
  const gone = new Set();
  let fresh = 0;
  for (const b of Array.isArray(r?.browsers) ? r.browsers : []) {
    for (const o of Array.isArray(b?.owners) ? b.owners : []) {
      if (!o?.key || gone.has(o.key) || o.busy) continue;
      if (!(await sessionEnded(ctx, o.by, o.session))) continue;
      if ((Number(o.idleMs) || 0) < FRESH_MS) { fresh++; continue; }
      gone.add(o.key);
    }
  }
  if (gone.size) await send('browsers', { release: [...gone] }, OP_TIMEOUT_MS);
  return { released: [...gone], fresh };
}

function schedule(deviceId, delay, gap) {
  const s = devices.get(deviceId);
  if (!s || s.timer || s.running) return;
  const wait = Math.max(delay, s.last + gap - Date.now());
  s.timer = setTimeout(async () => {
    s.timer = null;
    s.running = true;
    s.last = Date.now();
    let again = false;
    try { again = (await reconcileDevice(s.ctx, s.send)).fresh > 0; } catch { /* 设备离线 / 老客户端 / 没开权限：下次再说 */ }
    s.running = false;
    if (again) schedule(deviceId, RETRY_MS, 0);
  }, wait);
  s.timer.unref?.();
}

/** deviceDispatch 在一次用户浏览器操作成功后调：记下这台设备是谁在用，并约一次对账。 */
export function noteBrowserUse(ctx, deviceId, send) {
  if (!ctx?.key || !deviceId || typeof send !== 'function') return;
  const s = devices.get(deviceId) || { last: 0, timer: null, running: false };
  s.ctx = ctx;
  s.send = send;
  devices.set(deviceId, s);
  schedule(deviceId, USE_DELAY_MS, USE_GAP_MS);
}

busTap((key, obj) => {
  if (!obj || !BUS_TYPES.has(obj.type)) return;
  for (const [id, s] of devices) if (s.ctx?.key === key) schedule(id, EVENT_DELAY_MS, EVENT_GAP_MS);
});
