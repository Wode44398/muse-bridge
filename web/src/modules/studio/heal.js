// Studio 里所有媒体元素（<img> / <audio> / <video>）共用的加载自愈：use:heal={{ src, onstate }}。
// 失败时依次：① 这条是局域网地址就换成隧道 / 同源地址（并记下这台设备媒体走不了 LAN，见 lib/server.js mediaUrl）
// → ② 1.2 秒后带随机参数再试一次（缓存里的失败、服务端临时现做衍生图）→ ③ 失败态（onstate('failed')，组件显示「重新加载」）。
// 成功 onstate('ok')。src 变了（换了一件作品）从头来；retryMedia(node) 供「重新加载」按钮调用。
// 音视频换地址要 load()，它会把正在进行的 play() 作废、paused 变回 true，却不发 pause 事件——外面的播放键还停在「暂停」、
// 时间停在 0:00，看着像卡死（12-10 音乐页）。所以这里按 play / pause 事件记下「用户要它在放」，换完地址照原意接着 play()。
// 音视频还有一种不报 error 的失败：加载器停住（stalled）后再没动静，readyState 一直是 0（12-10 带 C2PA 尾块的大 wav）。
// stalled 之后 STALL_MS 还一点数据都没有，就按失败走上面的流程，别让播放键一直转。
import { mediaFallbackUrl } from '../../lib/server.js';

const bust = (u) => { if (!u || /^(data|blob):/.test(u)) return u; const s = String(u).replace(/([?&])r=\d+&?/, '$1').replace(/[?&]$/, ''); return s + (s.includes('?') ? '&' : '?') + 'r=' + Date.now(); };
const isMedia = (n) => n.tagName === 'AUDIO' || n.tagName === 'VIDEO';
export const STALL_MS = 5000;

export function heal(node, opts = {}) {
  let o = opts || {};
  let src = o.src || node.getAttribute('src') || '';
  let step = 0, timer = 0, stall = 0, want = false;
  const set = (s) => { node.dataset.media = s; try { o.onstate?.(s); } catch {} };
  const swap = (u, play = want) => {
    clearTimeout(stall);
    node.src = u;
    if (!isMedia(node)) return;
    try { node.load(); } catch {}
    if (play) { try { node.play()?.catch?.(() => {}); } catch {} }
  };
  const onPlay = () => { want = true; }, onPause = () => { want = false; };
  function onStalled() {
    if (node.readyState > 0) return;
    clearTimeout(stall);
    stall = setTimeout(() => { if (node.readyState === 0 && node.getAttribute('src')) onError(); }, o.stallMs ?? STALL_MS);
  }
  function onError() {
    clearTimeout(stall);
    const cur = node.currentSrc || node.getAttribute('src') || src;
    if (!cur || /^(data|blob):/.test(cur)) { set('failed'); return; }
    if (step === 0) {
      step = 1;
      const next = mediaFallbackUrl(cur);
      if (next !== cur) { set('retrying'); swap(next); return; }
    }
    if (step === 1) {
      step = 2;
      set('retrying');
      clearTimeout(timer);
      timer = setTimeout(() => swap(bust(mediaFallbackUrl(node.currentSrc || node.getAttribute('src') || src))), 1200);
      return;
    }
    set('failed');
  }
  const onOk = () => { clearTimeout(stall); step = 0; set('ok'); };
  node.addEventListener('error', onError);
  node.addEventListener(isMedia(node) ? 'loadedmetadata' : 'load', onOk);
  if (isMedia(node)) { node.addEventListener('play', onPlay); node.addEventListener('pause', onPause); node.addEventListener('ended', onPause); node.addEventListener('stalled', onStalled); }
  // 已经加载完 / 已经失败才挂上（缓存命中）：补一次状态
  if (node.tagName === 'IMG' && node.complete && node.getAttribute('src')) { if (node.naturalWidth > 0) onOk(); else onError(); }
  // play：重试完要不要接着放（「重新加载」是用户点的播放键 → 传 true；不传沿用当前意图）
  node.__healRetry = (play) => { clearTimeout(timer); step = 0; set('retrying'); swap(bust(mediaFallbackUrl(node.currentSrc || node.getAttribute('src') || src)), play ?? want); };
  return {
    update(n) {
      o = n || {};
      const ns = o.src || node.getAttribute('src') || '';
      if (ns !== src) { src = ns; step = 0; want = false; clearTimeout(timer); clearTimeout(stall); delete node.dataset.media; }
    },
    destroy() {
      clearTimeout(timer); clearTimeout(stall);
      node.removeEventListener('error', onError);
      node.removeEventListener(isMedia(node) ? 'loadedmetadata' : 'load', onOk);
      if (isMedia(node)) { node.removeEventListener('play', onPlay); node.removeEventListener('pause', onPause); node.removeEventListener('ended', onPause); node.removeEventListener('stalled', onStalled); }
      delete node.__healRetry;
    },
  };
}

/** 「重新加载」：从头再走一遍（局域网地址先换成隧道） */
export function retryMedia(node) { node?.__healRetry?.(); }
