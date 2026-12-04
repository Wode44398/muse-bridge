// 工作空间 · 桌面版（FilesDesktop）的选择与键盘焦点：单选 / 加选 / 连选、会滑动的焦点框、把一项平滑滚进视野、
// 方向键 / Home / End / PageUp / PageDown 移动、直接打字定位（右下角浮一枚小签显示打了什么）。
// 列表从工具栏（和表头）底下滚过去：算「看得见」「滚进视野」都要让开顶上被盖住的那一段。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { untrack } from 'svelte';
import { M } from '../../../lib/files/wsMotion.js';

export function createFdSelect(P) {
  let kb = $state(false);            // 这会儿是在用键盘走：焦点框显形（鼠标一按就收）
  let typed = $state('');            // 直接打字定位：攒着的那几个字
  let typeMiss = $state(false);
  let typeAt = 0, typeTimer = 0;
  let FX = null, scr = null;

  const order = () => P.rows.map((r) => r.rel);
  const bodyRect = () => P.bodyEl?.getBoundingClientRect() || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  const topInset = () => P.barH + (P.view === 'list' ? P.HEAD_H : 0);
  const padTop = () => topInset() + (P.view === 'list' ? 4 : 8);
  const visRect = () => { const b = bodyRect(); return { left: b.left, right: b.right, top: b.top + topInset(), bottom: b.bottom }; };
  const itemEls = () => [...(P.itemsEl?.children || [])];
  function cellEls() {
    const m = new Map();
    for (const el of P.itemsEl?.children || []) if (el.dataset.rel != null) m.set(el.dataset.rel, el);
    return m;
  }
  const elOf = (rel) => { try { return P.itemsEl?.querySelector(`:scope > [data-rel="${CSS.escape(rel)}"]`) || null; } catch { return null; } };

  // —— 选择 ——
  function single(rel) { P.selected = new Set(rel ? [rel] : []); P.anchorRel = rel || ''; P.focusAt = rel || ''; }
  function toggle(rel) {
    const next = new Set(P.selected);
    if (next.has(rel)) next.delete(rel); else next.add(rel);
    P.selected = next; P.anchorRel = rel; P.focusAt = rel;
  }
  // 从锚点连选到 rel；keep＝在已选的基础上加（Ctrl+Shift）
  function rangeTo(rel, keep) {
    const ord = order(), a = ord.indexOf(P.anchorRel), b = ord.indexOf(rel);
    if (a < 0 || b < 0) return single(rel);
    const next = keep ? new Set(P.selected) : new Set();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(ord[i]);
    P.selected = next; P.focusAt = rel;
  }
  function selectAll() { P.selected = new Set(order()); }
  function clearSel() { if (P.selected.size) P.selected = new Set(); P.anchorRel = ''; P.focusAt = ''; }
  const selectedRows = () => P.rows.filter((r) => P.selected.has(r.rel));
  // 选中一项并让它待在视野里（新建、压缩、粘贴之后落到那一项上）
  function focusRel(rel) {
    single(rel);
    requestAnimationFrame(() => { const el = elOf(rel); if (el) { ensureVisible(el); if (kb) showFocus(el); } });
  }

  // —— 键盘焦点框：一枚滑过去的框 ——
  function showFocus(el, instant) {
    const f = P.focusEl;
    if (!el || !f) return hideFocus();
    const x = el.offsetLeft, y = el.offsetTop;
    f.style.width = el.offsetWidth + 'px'; f.style.height = el.offsetHeight + 'px';
    f.style.borderRadius = P.view === 'grid' ? '12px' : '8px';
    if (!FX || FX.f !== f) FX = { f, x, y, sx: null, sy: null };
    const fx = FX;
    const put = () => { f.style.transform = `translate3d(${fx.x.toFixed(1)}px, ${fx.y.toFixed(1)}px, 0)`; };
    if (instant || !f.classList.contains('on') || M.reduced) { fx.sx?.stop(); fx.sy?.stop(); fx.sx = fx.sy = null; fx.x = x; fx.y = y; put(); }
    else {
      const run = (ax, to) => {
        const k = 's' + ax;
        if (fx[k] && !fx[k].done) return fx[k].set(to);
        fx[k] = M.run({ from: fx[ax], to, k: 1100, z: 1, eps: .3, veps: 20, onUpdate: (v) => { fx[ax] = v; if (FX === fx) put(); } });
      };
      run('x', x); run('y', y);
    }
    f.classList.add('on');
  }
  function hideFocus() { P.focusEl?.classList.remove('on'); }
  // 列表换了内容 / 换了视图：框跟着它那一项重新落位（那一项不在了就收起）
  function refocus(instant = true) {
    if (!kb) return hideFocus();
    const el = P.focusAt ? elOf(P.focusAt) : null;
    if (el) showFocus(el, instant); else hideFocus();
  }

  // —— 滚动：不瞬移，用弹簧推滚动位置 ——
  function stopScroll() { if (scr) { scr.stop(); scr = null; } }
  function scrollTo(to) {
    const sc = P.rowsEl; if (!sc) return;
    to = M.clamp(to, 0, Math.max(0, sc.scrollHeight - sc.clientHeight));
    if (scr && !scr.done) { scr.goal = to; return scr.set(to); }
    if (Math.abs(to - sc.scrollTop) < 1) return;
    scr = M.run({ from: sc.scrollTop, to, k: 760, z: 1, eps: .6, veps: 30, onUpdate: (v) => { sc.scrollTop = v; } });
    scr.goal = to;
  }
  function ensureVisible(el, instant) {
    const sc = P.rowsEl; if (!sc || !el) return;
    const top = el.offsetTop, bot = top + el.offsetHeight, padT = padTop(), padB = 8;
    const cur = scr && !scr.done ? scr.goal : sc.scrollTop;
    let to = cur;
    if (top - padT < cur) to = top - padT; else if (bot + padB > cur + sc.clientHeight) to = bot + padB - sc.clientHeight; else return;
    if (instant) { stopScroll(); sc.scrollTop = to; } else scrollTo(to);
  }

  // —— 方向键 ——
  // 列数按实际排出来的网格算（图标档变了列宽就变）
  const gridCols = () => (P.view === 'grid' && P.itemsEl ? Math.max(1, (getComputedStyle(P.itemsEl).gridTemplateColumns || '').split(' ').filter(Boolean).length) : 1);
  /** dx / dy：挪几格；dy = ±9 翻一屏，±99 到头 */
  function moveFocus(dx, dy, e = {}) {
    const ord = order(); if (!ord.length) return;
    let i = ord.indexOf(P.focusAt || P.anchorRel);
    const cols = gridCols();
    if (dy === 99) i = ord.length - 1;
    else if (dy === -99) i = 0;
    else if (i < 0) i = dx + dy > 0 ? 0 : ord.length - 1;
    else if (dy === 9 || dy === -9) {
      const one = elOf(ord[i])?.offsetHeight || 32;
      i += Math.sign(dy) * Math.max(1, Math.floor(((P.rowsEl?.clientHeight || 0) - topInset()) / one) - 1) * cols;
    } else { const j = i + dx + dy * cols; i = dy && (j < 0 || j >= ord.length) ? (dy > 0 ? ord.length - 1 : i) : j; }
    i = M.clamp(i, 0, ord.length - 1);
    const rel = ord[i];
    if (e.shiftKey) { if (!P.anchorRel) P.anchorRel = P.focusAt || rel; rangeTo(rel, e.ctrlKey || e.metaKey); }
    else if (e.ctrlKey || e.metaKey) P.focusAt = rel;
    else single(rel);
    kb = true;
    const el = elOf(rel);
    if (el) { ensureVisible(el); showFocus(el); }
    return rel;
  }

  // —— 直接打字定位（Explorer 式）：连着打是接着拼，停 0.7 秒重来；同一个字连按是在同字头的几项里轮 ——
  function typeAhead(ch) {
    const list = P.rows; if (!list.length) return;
    clearTimeout(typeTimer);
    typed += ch.toLowerCase(); typeAt = Date.now();
    const start = Math.max(0, order().indexOf(P.focusAt || P.anchorRel));
    let hit = null;
    for (let k = 0; k < list.length; k++) {
      const it = list[(start + (typed.length === 1 ? k + 1 : k)) % list.length];
      if (it.name.toLowerCase().startsWith(typed)) { hit = it; break; }
    }
    typeMiss = !hit;
    if (hit) { single(hit.rel); kb = true; const el = elOf(hit.rel); if (el) { ensureVisible(el); showFocus(el); } }
    typeTimer = setTimeout(() => { typed = ''; }, 700);
  }
  const typing = () => !!typed && Date.now() - typeAt < 700;

  // 焦点落到哪一项、要不要显形，一变框就跟着走（鼠标一按 kb 归零，框就收起）
  $effect(() => { P.focusAt; kb; untrack(() => refocus(false)); });
  $effect(() => () => { clearTimeout(typeTimer); stopScroll(); FX?.sx?.stop(); FX?.sy?.stop(); });

  return {
    get bodyRect() { return bodyRect; },
    get cellEls() { return cellEls; },
    get clearSel() { return clearSel; },
    get elOf() { return elOf; },
    get ensureVisible() { return ensureVisible; },
    get focusRel() { return focusRel; },
    get hideFocus() { return hideFocus; },
    get itemEls() { return itemEls; },
    get kb() { return kb; }, set kb(v) { kb = v; },
    get moveFocus() { return moveFocus; },
    get padTop() { return padTop; },
    get rangeTo() { return rangeTo; },
    get refocus() { return refocus; },
    get selectAll() { return selectAll; },
    get selectedRows() { return selectedRows; },
    get showFocus() { return showFocus; },
    get single() { return single; },
    get stopScroll() { return stopScroll; },
    get toggle() { return toggle; },
    get topInset() { return topInset; },
    get typeAhead() { return typeAhead; },
    get typeMiss() { return typeMiss; },
    get typed() { return typed; },
    get typing() { return typing; },
    get visRect() { return visRect; },
  };
}
