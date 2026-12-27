// 拖回同一页仍是原作品引用，作品的上下文不随文件离开页面。
let active = null;
export const draggedImage = () => active?.asset;

// Chromium 拖到文件管理器时，可在放下后才下载。只允许同源、仅含作品 id 的原图地址。
function downloadUrl(src, asset) {
  const url = new URL('/api/vertex/media', location.href);
  url.searchParams.set('id', asset.id);
  return new URL(src.url, location.href).href === url.href ? url.href : '';
}

export function imageFileDrag(node, source, { dragOutReady, startDragOut }) {
  let pending, timer, file, session;
  function clear() {
    clearTimeout(timer);
    pending?.abort();
    pending = file = null;
  }
  async function prepare(src) {
    if (pending || file) return;
    const ctl = pending = new AbortController();
    try {
      const r = await fetch(src.url, { signal: ctl.signal, cache: 'force-cache' });
      if (!r.ok) return;
      const blob = await r.blob();
      if (!ctl.signal.aborted && blob.type.startsWith('image/')) file = new File([blob], src.name, { type: blob.type });
    } catch { /* 原图取不到仍可在页内拖动 */ }
    finally { if (pending === ctl) pending = null; }
  }
  function enter(e) {
    if (e.pointerType !== 'mouse') return;
    const src = source();
    // dragstart 只能同步写 File。等鼠标停住才准备，扫过作品墙不逐张下载。
    if (src && !dragOutReady(src)) timer = setTimeout(() => prepare(src), 350);
  }
  function arm(asset) {
    const src = source();
    if (!src) return false;
    const native = dragOutReady(src);
    const url = native ? '' : downloadUrl(src, asset);
    if (!native && !url && !file) return false;
    session = { asset, src, native, file, url };
    node.draggable = true;
    return true;
  }
  function reset() {
    node.draggable = false;
    if (active === session) active = null;
    session = null;
  }
  function start(e) {
    if (!session) return;
    const drag = active = session;
    e.stopPropagation();
    if (drag.native) {
      e.preventDefault();
      startDragOut(drag.src).catch(() => {}).finally(() => { if (session === drag) reset(); });
      return;
    }
    // 不把鉴权参数放进拖拽数据；有令牌时只用本地临时文件。
    const dt = e.dataTransfer;
    dt.clearData();
    dt.effectAllowed = 'copy';
    const f = drag.file || file;
    const url = drag.url || URL.createObjectURL(f);
    dt.setData('DownloadURL', (f?.type || drag.asset.mime || 'image/png') + ':' + drag.src.name + ':' + url);
    if (f) dt.items.add(f);
    const thumb = node.closest('.bw')?.querySelector('.bw-ver.on .fr');
    if (thumb && node.classList.contains('bw-hit')) dt.setDragImage(thumb, 15, 15);
    // 系统落盘可能在 dragend 之后才读取文件。
    if (!drag.url) setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const dragging = () => !!active && active === session;
  node.addEventListener('pointerenter', enter);
  node.addEventListener('pointerleave', clear);
  node.addEventListener('dragstart', start);
  node.addEventListener('dragend', reset);
  return {
    arm, clear,
    get dragging() { return dragging(); },
    release() { if (session && session !== active) reset(); },
    destroy() {
      clear();
      // 拖到一半所在的页面被切走：这一份还拎在手里，落点还要认它，等拖拽结束再清。
      // 摘下来的节点不一定收得到 dragend，下一次真按下鼠标时补清
      const held = dragging();
      if (held) window.addEventListener('pointerdown', function off(e) { if (e.isTrusted) { window.removeEventListener('pointerdown', off, true); reset(); } }, true);
      else reset();
      node.removeEventListener('pointerenter', enter);
      node.removeEventListener('pointerleave', clear);
      node.removeEventListener('dragstart', start);
      if (!held) node.removeEventListener('dragend', reset);
    },
  };
}
