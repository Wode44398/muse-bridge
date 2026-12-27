// 地址自愈的接线（开源路线 S1-1「地址变了，自己找回来」）。地址簿本身在 lib/server.js。
//
// 学地址的三个时机：
//   · 登录后（App boot 末尾调 startAddressHeal）读一次 /api/app/server-info 的 address；
//   · 总线 {type:'server.address'}：服务器公网地址变了、或先接后拆时新隧道已连上（next）——在线设备在旧地址断开前就知道；
//   · 从离线恢复、回到前台且隔了 10 分钟以上：再补拉一次（离线期间地址可能换过，比如在家经局域网连回来时）。
// 桌面壳连远端服务器时（瘦客户端），页面本身就开在服务器的地址上，换地址要壳来做：服务器推来新地址、而壳连的正是
// 这台服务器的旧公网地址时，请壳跟过去（BridgeDesktop.connection.follow，壳侧先验签再迁移设备凭据与登录态）；
// 顺带把这台服务器的候选地址交给壳记下（connection.remember），壳启动时连不上原地址就挨个试。
// 多条公网线路（地址簿的 alt，见 lib/server.js）：备用线路也进候选；用着用着当前线路断了、或它被停用删除了，而另一条线路
// 验签能通，同样请壳跟过去（startLineFailover）。手机 App 的线路选择在 lib/server.js 里自己做，不经过这里。
import { api } from './api.js';
import { busOn } from './bus.js';
import { createLineFailover } from './lineFailover.js';
import { adoptServerAddress, onServerRecovered, serverBook, isTemporaryOrigin, isServerDown, lineState, verifyOrigin } from './server.js';

let started = false;
let lastFetch = 0;
let lastInfo = null;

/** 最近一次 server-info（设置页显示用；没登录 / 拉不到为 null）。 */
export const lastServerInfo = () => lastInfo;

export async function refreshServerAddress() {
  lastFetch = Date.now();
  try {
    const r = await api.get('/api/app/server-info');
    if (r && r.address) adopt(r.address);
    lastInfo = r || null;
    return r;
  } catch { return null; }
}

// 连着远端服务器的桌面壳；本机服务端 / 附着本机工程的壳连的是 127.0.0.1，不用跟
function remoteShell() {
  let conn = null;
  try { conn = window.BridgeDesktop && window.BridgeDesktop.connection; } catch {}
  return conn && !(conn.isLocal && conn.isLocal()) ? conn : null;
}
function shellOrigin(conn) { try { return (conn.origin && conn.origin()) || location.origin; } catch { return ''; } }
function adopt(a) {
  adoptServerAddress(a);
  desktopSync(a);
}

function desktopSync(a) {
  const conn = remoteShell();
  if (!conn) return;
  const cur = shellOrigin(conn);
  const b = serverBook();
  try {
    conn.remember?.({ id: a.id || b.id, pub: b.pub, candidates: [a.next, a.publicOrigin || b.publicOrigin, ...(b.alt || []), ...(b.lan || []), ...(b.recent || [])].filter(Boolean) })?.catch?.(() => {});
  } catch {}
  const target = a.next || a.publicOrigin;
  if (!target || !cur || target === cur) return;
  // 只在壳连的正是这台服务器的旧公网地址时跟：临时地址，或在最近用过的公网地址里（用户自己填的局域网 / 别的域名不动）
  const follows = isTemporaryOrigin(cur) || (Array.isArray(b.recent) && b.recent.includes(cur));
  if (!follows) return;
  // 壳停在这台服务器的备用线路上（当前线路断了时自己换过去的）：不往主地址拉
  if (Array.isArray(b.alt) && b.alt.includes(cur)) return;
  try { conn.follow?.({ origin: target, id: a.id || b.id })?.catch?.(() => {}); } catch {}
}

// 桌面壳（瘦客户端）当前线路断了、或被管理员停用 / 删除时换到另一条（判断在 lineFailover.js）。本机服务端 / 网页不做——
// 网页开在哪个地址上就是哪条线路，换线路只能重新打开另一个地址。
let failoverTimer = null;
function startLineFailover() {
  if (failoverTimer) return;
  const conn = remoteShell();
  if (!conn || typeof conn.follow !== 'function') return;
  failoverTimer = setInterval(createLineFailover({
    current: () => shellOrigin(conn), isDown: isServerDown,
    lines: () => lineState().lines.map((l) => l.origin), left: () => serverBook().left || '',
    verify: (origin) => verifyOrigin(origin, 3000), follow: (origin) => conn.follow({ origin, id: serverBook().id }),
  }), 4000);
}

// 幂等：重复调（比如先没登录、后来登录了）只在还没拿到过 server-info 时补拉一次。
export function startAddressHeal() {
  if (started) { if (!lastInfo) refreshServerAddress(); return; }
  started = true;
  refreshServerAddress();
  startLineFailover();
  busOn((ev) => {
    if (!ev || ev.type !== 'server.address') return;
    adopt(ev);
  });
  onServerRecovered(() => { refreshServerAddress(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastFetch > 10 * 60_000) refreshServerAddress();
  });
}
