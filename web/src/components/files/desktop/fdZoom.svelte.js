// 工作空间 · 桌面版（FilesDesktop）的视图与图标大小：
//   · 换视图：同一批东西从行变成格——每一项的图标从行里的位置飞到格子里并长大（小图标只画字形、大图标画全形，中途两层交叉着显影），
//     名字跟着走，其余列原地淡掉；
//   · 图标大小连续可调（状态栏滑块 / Ctrl+滚轮 / Ctrl+= −）：列数变化的那一刻，换了行的那几项滑到新位置。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { flushSync, untrack } from 'svelte';
import { preview } from '../../../lib/preview.svelte.js';
import { M } from '../../../lib/files/wsMotion.js';
import { leaveScreen } from './fdMotion.js';

export const ICON_MIN = 64, ICON_MAX = 240;

export function createFdZoom(P) {
  // 画图标用的那一档尺寸：拖滑块的时候只让 CSS 缩放，停手了才按新尺寸重画一遍（线宽、扩展名小字跟尺寸走）
  let icGen = $state(untrack(() => P.iconSize));
  let regenT = 0, morphT = 0, zs = null;
  $effect(() => { const px = P.iconSize, el = P.rootEl; if (el) el.style.setProperty('--tile', px + 'px'); });

  function setIconSize(px) {
    px = M.clamp(Math.round(px), ICON_MIN, ICON_MAX);
    if (px === P.iconSize) return;
    const box = P.itemsEl, grid = P.view === 'grid';
    const colsOf = (tile) => (box ? Math.max(1, Math.floor((box.clientWidth - 20 + 2) / (tile + 32))) : 1);
    const wrap = grid && box && !M.reduced && colsOf(px) !== colsOf(P.iconSize);
    const br = wrap ? P.bodyRect() : null, before = new Map();
    if (wrap) for (const el of box.children) { const r = el.getBoundingClientRect(); if (r.top > br.bottom + 200) break; if (r.bottom > br.top - 200) before.set(el, r); }
    P.iconSize = px;
    P.rootEl?.style.setProperty('--tile', px + 'px');
    if (wrap) for (const [el, b] of before) {
      const a = el.getBoundingClientRect();
      if (Math.abs(a.top - b.top) < b.height * .4) continue;        // 还在同一行的：已经跟手到位了
      el.getAnimations().forEach((x) => x.__wrap && x.cancel());
      const an = M.play(el, [{ transform: `translate(${b.left - a.left}px, ${b.top - a.top}px)` }, { transform: 'none' }], { spring: [620, 44], fill: 'backwards' });
      if (an) an.__wrap = true;
    }
    clearTimeout(regenT);
    regenT = setTimeout(() => { icGen = P.iconSize; P.savePrefs(); }, 180);
    P.refocus(true);
  }
  // 别处要改图标大小（Ctrl+滚轮、Ctrl+= / −）：一路变过去，不是跳过去
  let goal = 0;
  function zoomTo(px) {
    goal = M.clamp(px, ICON_MIN, ICON_MAX);
    if (zs && !zs.done) return zs.set(goal);
    zs = M.run({ from: P.iconSize, to: goal, k: 900, z: 1, eps: .5, veps: 20, onUpdate: setIconSize });
  }
  const zoomGoal = () => (zs && !zs.done ? goal : P.iconSize);
  // 逐档：列表 ⇄ 最小图标 ⇄ … ⇄ 最大图标（资源管理器的 Ctrl+滚轮同一条路）
  function stepIconSize(d) {
    if (P.view !== 'grid') { if (d > 0) { zs?.stop(); setIconSize(ICON_MIN); setView('grid'); } return; }
    if (d < 0 && zoomGoal() <= ICON_MIN) { setView('list'); return; }
    zoomTo(zoomGoal() + d * 24);
  }
  // Ctrl+滚轮（触控板捏合也是 ctrl+wheel）：拦掉页面缩放。列表 ⇄ 图标那一下隔 260ms 才认下一次，免得一次捏合来回翻
  $effect(() => {
    const el = P.rowsEl;
    if (!el) return;
    let at = 0;
    const onWheel = (e) => {
      P.stopScroll();
      if (!(e.ctrlKey || e.metaKey) || preview.open) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY, now = performance.now();
      if (now - at < 260) return;
      if (P.view === 'list') { if (dy < 0) { at = now; stepIconSize(1); } return; }
      if (zoomGoal() <= ICON_MIN && dy > 0) { at = now; setView('list'); return; }
      zoomTo(zoomGoal() - dy * .3);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  // —— 换视图 ——
  function setView(v) {
    if (v === P.view || (v !== 'list' && v !== 'grid')) return;
    const sc = P.rowsEl, box = P.itemsEl, gh = P.ghostsEl;
    // 焦点原本在列表区里的，切完还给列表（内嵌态的快捷键靠焦点判作用域）
    const hadFocus = sc?.contains(document.activeElement);
    const refocus = () => { if (hadFocus && (!document.activeElement || document.activeElement === document.body)) try { sc.focus({ preventScroll: true }); } catch {} };
    if (!sc || !box || !gh || M.reduced || P.listBusy || !P.rows.length) { P.view = v; P.savePrefs(); flushSync(); P.syncEdge(); P.syncSbw(); P.refocus(true); refocus(); return; }
    P.closeFloat();
    P.hideFocus();
    const br = P.bodyRect(), vt0 = br.top + P.topInset(), old = new Map();
    let anchor = null;
    for (const el of box.children) {
      const r = el.getBoundingClientRect();
      if (r.top > br.bottom) break;
      if (r.bottom < vt0 || el.dataset.rel == null) continue;
      if (!anchor) anchor = el.dataset.rel;
      const ic = el.querySelector('.fd-ic'), nm = el.querySelector('.fd-nm');
      if (!ic || !nm) continue;
      const g = ic.cloneNode(true), ir = ic.getBoundingClientRect();
      g.className = 'fd-gic'; g.style.setProperty('--gs', ir.width + 'px');
      old.set(el.dataset.rel, { ic: ir, nm: nm.getBoundingClientRect(), g });
    }
    // 旧的那一屏留作幽灵：图标和名字让出去（它们要飞走），其余的原地很快淡掉
    leaveScreen(gh, box.children, br, 'swap', { duration: 120, tweak: (g) => { for (const x of g.querySelectorAll('.fd-ic, .fd-nm')) x.style.visibility = 'hidden'; } });
    P.view = v; P.savePrefs();
    flushSync();
    // 格子带 content-visibility（隐含裁剪）：图标要飞出自己那一格，这一段先放开，飞完再收回去
    const items = P.itemsEl;
    items.classList.add('morphing');
    clearTimeout(morphT);
    morphT = setTimeout(() => items.classList.remove('morphing'), (M.spring(...M.SP.morph).duration + 120) * M.scale);
    const aEl = anchor ? P.elOf(anchor) : null;
    P.stopScroll();
    sc.scrollTop = aEl ? Math.max(0, aEl.offsetTop - P.padTop()) : 0;
    P.syncEdge(); P.syncSbw();
    const vt1 = br.top + P.topInset(), gb = gh.getBoundingClientRect();
    const putGhost = (o) => { Object.assign(o.g.style, { left: o.ic.left - gb.left + 'px', top: o.ic.top - gb.top + 'px', width: o.ic.width + 'px', height: o.ic.height + 'px' }); gh.append(o.g); };
    let i = 0;
    for (const el of P.itemsEl.children) {
      const r = el.getBoundingClientRect();
      if (r.top > br.bottom) break;
      if (r.bottom < vt1) continue;
      const o = old.get(el.dataset.rel), d = Math.min(i++ * 5, 70);
      if (!o) { M.play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: M.EA.out, delay: 110 + d, fill: 'backwards' }); continue; }
      old.delete(el.dataset.rel);
      const ic = el.querySelector('.fd-ic'), nm = el.querySelector('.fd-nm');
      if (!ic || !nm) continue;
      const a = ic.getBoundingClientRect();
      const k = o.ic.width / a.width, dx = o.ic.left + o.ic.width / 2 - (a.left + a.width / 2), dy = o.ic.top + o.ic.height / 2 - (a.top + a.height / 2);
      // 新图标从旧位置长过来、边走边显影；旧图标的幽灵沿同一条路走过去、边走边淡
      M.play(ic, [{ transform: `translate(${dx}px,${dy}px) scale(${k})`, opacity: 0 }, { opacity: 1, offset: .5 }, { transform: 'none', opacity: 1 }], { spring: 'morph', delay: d, fill: 'backwards' });
      putGhost(o);
      const g = o.g;
      M.done(M.play(g, [{ transform: 'none', opacity: 1 }, { opacity: 0, offset: .55 }, { transform: `translate(${-dx}px,${-dy}px) scale(${1 / k})`, opacity: 0 }], { spring: 'morph', delay: d })).then(() => g.remove());
      const b = nm.getBoundingClientRect();
      M.play(nm, [{ transform: `translate(${o.nm.left + o.nm.width / 2 - (b.left + b.width / 2)}px,${o.nm.top + o.nm.height / 2 - (b.top + b.height / 2)}px)` }, { transform: 'none' }], { spring: 'morph', delay: d, fill: 'backwards' });
      for (const c of el.querySelectorAll('.fd-ct, .fd-ck, .fd-cs, .fd-sub')) M.play(c, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: M.EA.out, delay: 140 + d, fill: 'backwards' });
    }
    // 换完看不见了的那些：图标原地淡掉
    for (const o of old.values()) { putGhost(o); const g = o.g; M.done(M.play(g, [{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: M.EA.in })).then(() => g.remove()); }
    P.refocus(true);
    refocus();
  }

  $effect(() => () => { clearTimeout(regenT); clearTimeout(morphT); zs?.stop(); });

  return {
    get icGen() { return icGen; },
    get setIconSize() { return setIconSize; },
    get setView() { return setView; },
    get stepIconSize() { return stepIconSize; },
  };
}
