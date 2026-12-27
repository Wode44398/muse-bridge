// 桌面壳（瘦客户端）换线路的判断，由 serverAddress.js 每 4 秒调一次；依赖全部传进来，单测 lineFailover.test.js。
//
// 两种情形换：
//   · 用着用着当前线路断了：连着两次都连不上才换；
//   · 当前线路被管理员停用或删除（地址簿的 left）：它此刻多半还通，但反向代理随时会关，趁通着就换走。
// 换到这台服务器其余公网线路里第一条验签能通的；都不通就留着，隔一阵再试。
export const LEFT_RETRY_MS = 60_000;

/**
 * @param {object} o
 * @param {() => string} o.current      壳此刻连着的地址
 * @param {() => boolean} o.isDown
 * @param {() => string[]} o.lines      这台服务器的公网线路
 * @param {() => string} o.left         已被移出清单的那条；没有回 ''
 * @param {(origin: string) => Promise<boolean>} o.verify
 * @param {(origin: string) => Promise<any>} o.follow  请壳换过去（壳自己再验一次签，然后重新加载页面）
 */
export function createLineFailover({ current, isDown, lines, left, verify, follow, now = Date.now }) {
  let downTicks = 0, busy = false, retryAt = 0;
  return async function tick() {
    const down = isDown();
    downTicks = down ? downTicks + 1 : 0;
    if (busy) return;
    const cur = current();
    const leaving = !!cur && left() === cur;
    if (down ? downTicks < 2 : !leaving || now() < retryAt) return;
    const all = lines();
    // 只在壳连的正是这台服务器的公网线路时换（用户自己填的局域网 / 别的域名不动）
    if (!leaving && !all.includes(cur)) return;
    busy = true;
    try {
      for (const o of all) {
        if (o === cur || !(await verify(o))) continue;
        try { await follow(o); } catch {}
        break;
      }
    } finally { busy = false; downTicks = 0; retryAt = now() + LEFT_RETRY_MS; }
  };
}
