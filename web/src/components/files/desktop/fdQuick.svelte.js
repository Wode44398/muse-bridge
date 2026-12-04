// 工作空间 · 桌面版（FilesDesktop）的快速查看（空格）：从那一项的图标放大成居中的一张卡片，再按缩回原处；开着时方向键换相邻的文件。
// 它只是「看一眼」：图片给预览档的图，视频 / 文稿给首帧或首页，文本给开头一段，别的给图标和几行信息。
// 要真的打开（播视频、翻文稿、编辑），回车进查看器——那是 fdView.svelte.js 的事。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { tick } from 'svelte';
import { cloudFileUrl } from '../../../lib/preview.svelte.js';
import { nativeWorkspaceThumbnail } from '../../../lib/nativeDesktop.js';
import { kindOf as fkKind } from '../../../lib/fileKinds.js';
import { cloudThumbable } from '../../../lib/fileGrid.js';
import { M } from '../../../lib/files/wsMotion.js';
import { hitR } from './fdMotion.js';
import { nativeThumbWanted } from './fdLook.js';

export function createFdQuick(P) {
  // ql：{ item, pane:{ type:'img'|'text'|'info', url, text, play }, geo:{ W, H, L, T } }
  let ql = $state(null);
  let cardEl = $state();
  let on = $state(false);            // 压暗层显着（进场后一帧才挂，退场先摘）
  let src = null, seq = 0;

  const nativeLoc = () => (P.nativeFs ? P.locationId : '');
  // 这一项看什么：能出图的出图（图片＝预览档；视频、文稿＝首帧 / 首页），文本读开头一段，其余给图标和信息
  function paneOf(it) {
    if (it.isDir) return { type: 'info' };
    const k = fkKind(it.name);
    if (k === 'image') return { type: 'img', url: cloudFileUrl(it.rel, { preview: true, mt: it.mtime, ws: P.wsRoot, nativeLocation: nativeLoc() }) };
    const thumbable = P.nativeFs ? nativeThumbWanted(it.name, true) === 'thumb' : cloudThumbable(it.name, true);
    if (thumbable) return { type: 'img', url: P.nativeFs ? '' : cloudFileUrl(it.rel, { grid: true, mt: it.mtime, ws: P.wsRoot }), play: k === 'video', native: P.nativeFs };
    if (k === 'text' || k === 'markdown' || k === 'html') return { type: 'text', text: null };
    return { type: 'info' };
  }
  // 晚到的那部分内容（系统缩略图、文本开头）：取到了填进去；这期间换了别的项就丢掉
  function fill(it) {
    const my = ++seq, p = ql?.pane;
    if (!p) return;
    if (p.type === 'img' && p.native && !p.url) {
      nativeWorkspaceThumbnail(it.rel, 512, P.locationId).then((r) => {
        if (my !== seq || !ql) return;
        if (r?.dataUrl && !(r.width > 0 && r.width <= 64 && r.height <= 64)) ql.pane.url = r.dataUrl; else ql.pane = { type: 'info' };
      }).catch(() => { if (my === seq && ql) ql.pane = { type: 'info' }; });
    } else if (p.type === 'text') {
      Promise.resolve(P.aiTextContent(it)).then((txt) => { if (my !== seq || !ql) return; if (txt == null) ql.pane = { type: 'info' }; else ql.pane.text = txt; }).catch(() => { if (my === seq && ql) ql.pane = { type: 'info' }; });
    }
  }
  const iconOf = (it) => { const el = it ? P.elOf(it.rel) : null; return el && hitR(el.getBoundingClientRect(), P.visRect()) ? el.querySelector('.fd-ic') : null; };
  function geoOf() {
    const r = P.rootEl.getBoundingClientRect();
    const W = Math.round(Math.min(r.width - 96, 780)), H = Math.round(Math.min(r.height - 88, 540));
    return { W, H, L: Math.round((r.width - W) / 2), T: Math.round((r.height - H) / 2) };
  }
  // 卡片缩到那枚图标上时的变换（transform-origin 在左上角）
  function fromIcon(ic, g) {
    const hr = P.rootEl.getBoundingClientRect(), r = ic.getBoundingClientRect(), k = Math.max(.04, r.width / g.W);
    return `translate(${r.left - hr.left + r.width / 2 - (g.W * k) / 2 - g.L}px, ${r.top - hr.top + r.height / 2 - (g.H * k) / 2 - g.T}px) scale(${k})`;
  }

  async function openQuick(it) {
    if (!it || it.busy || !P.rootEl) return;
    if (ql) return swapQuick(it);
    P.closeMenu(); P.closeDrop();
    if (P.renaming) P.commitRename();
    const g = geoOf();
    if (g.W < 200 || g.H < 160) { P.openItem(it); return; }   // 窄到放不下一张卡片：直接进查看器
    ql = { item: it, pane: paneOf(it), geo: g };
    fill(it);
    await tick();
    const card = cardEl;
    if (!card || !ql) return;
    requestAnimationFrame(() => { if (ql) on = true; });
    const ic = iconOf(it);
    src = ic;
    if (ic) {
      M.play(card, [{ transform: fromIcon(ic, g), opacity: .3 }, { opacity: 1, offset: .3 }, { transform: 'none', opacity: 1 }], { spring: 'open', fill: 'backwards' });
      ic.style.visibility = 'hidden';                    // 原位那一枚「跟着出去了」
    } else M.play(card, [{ transform: `translate(${g.W * .04}px, ${g.H * .04}px) scale(.92)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { spring: 'open', fill: 'backwards' });
  }
  function swapQuick(it) {
    if (!ql || !it || ql.item.rel === it.rel) return;
    if (src) src.style.visibility = '';
    ql.item = it; ql.pane = paneOf(it);
    fill(it);
    src = iconOf(it);
    if (src) src.style.visibility = 'hidden';
  }
  function closeQuick() {
    const q = ql, card = cardEl;
    if (!q) return;
    seq++; on = false;
    const done = () => { if (ql === q || ql?.item === q.item) ql = null; if (src) src.style.visibility = ''; src = null; };
    if (!card || M.reduced) return done();
    const ic = iconOf(q.item);
    if (src && src !== ic) src.style.visibility = '';
    src = ic;
    const cs = getComputedStyle(card), from = { transform: cs.transform, opacity: cs.opacity };
    card.getAnimations().forEach((a) => a.cancel());
    card.style.pointerEvents = 'none';
    let an;
    if (ic) { ic.style.visibility = 'hidden'; an = M.play(card, [from, { opacity: 1, offset: .55 }, { transform: fromIcon(ic, q.geo), opacity: 0 }], { spring: [640, 46] }); }
    else an = M.play(card, [from, { transform: `translate(${q.geo.W * .03}px, ${q.geo.H * .03}px) scale(.94)`, opacity: 0 }], { duration: 140, easing: M.EA.in });
    M.done(an).then(done);
  }
  // 空格：看焦点那一项（没有就看选中的第一项）
  function quickLookSel() {
    const it = P.rowOf(P.focusAt) || P.selectedRows()[0];
    if (it) openQuick(it);
  }
  // 窗口宽度变了：卡片的位置是按当时的窗口算的，收掉
  $effect(() => { P.rootW; if (ql) queueMicrotask(() => { if (ql && Math.abs(geoOf().W - ql.geo.W) + Math.abs(geoOf().L - ql.geo.L) > 1) closeQuick(); }); });
  $effect(() => () => { if (src) src.style.visibility = ''; });

  return {
    get closeQuick() { return closeQuick; },
    get openQuick() { return openQuick; },
    get ql() { return ql; },
    get qlCard() { return cardEl; }, set qlCard(v) { cardEl = v; },
    get qlOn() { return on; },
    get quickLookSel() { return quickLookSel; },
    get swapQuick() { return swapQuick; },
  };
}
