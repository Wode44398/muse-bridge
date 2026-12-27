// 公网地址变化 → 推给所有在线设备（S1-1）。server.mjs 把公网访问（runtime/public-access.mjs）的总线事件转到这里：
//   {type:'public-access', url}        地址生效（含快速隧道换了新地址、关掉公网访问恢复配置地址）
//   {type:'public-access.next', url}   先接后拆：新隧道已连上、旧的还没拆——提前把新地址推出去
// 推的是 {type:'server.address', id, publicOrigin | next, kind, at}，不带任何凭据；所有身份的总线都收（公网地址本来就是
// 大家正在用的那个，换了谁都要知道）。设备收到后的处理见 web/src/lib/serverAddress.js。
import { busPublishAll } from './bus.mjs';
import { classifyOrigin, serverAddress } from './server-address.mjs';
import { PUBLIC_ORIGIN, publicAltOrigins } from '../config/index.mjs';

export function onPublicAccessEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  let out = null;
  try {
    if (ev.type === 'public-access.next' && ev.url) out = serverAddress().noteOrigin(ev.url, { mode: ev.mode || '', next: true });
    // 'public-access' 的 url 为空（关掉、外部托管）时运行态回落到配置里的地址：推那个
    else if (ev.type === 'public-access') {
      out = serverAddress().noteOrigin(ev.url || PUBLIC_ORIGIN, { mode: ev.mode || '' });
      if (out) out.alt = publicAltOrigins();   // 换主地址会让某条备用线路变成主地址（或反过来），一并更新
    }
  } catch (e) { console.warn('[address] 记录地址失败：' + (e?.message || e)); }
  if (out) { try { busPublishAll(out); } catch {} }
}

/**
 * 备用线路变了（在界面上增删、停用、启用）：把最新的一整份线路推给所有在线设备。设备收到带 alt 的 server.address 就整份替换
 *（web/src/lib/server.js adoptServerAddress），手机当场比一次速，桌面壳更新候选地址。
 */
export function publishAddressBook() {
  try {
    busPublishAll({ type: 'server.address', id: serverAddress().load().id, publicOrigin: PUBLIC_ORIGIN || '', kind: classifyOrigin(PUBLIC_ORIGIN), alt: publicAltOrigins(), at: Date.now() });
  } catch (e) { console.warn('[address] 推送线路变化失败：' + (e?.message || e)); }
}
