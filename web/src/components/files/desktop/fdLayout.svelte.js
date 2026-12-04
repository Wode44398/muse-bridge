// 工作空间 · 桌面版（FilesDesktop）的版面：侧栏与预览窗格的开合（弹簧）、拖宽与窄了自动让位，列宽，
// 工具栏按宽度分档，滚动边缘效果，搜索框从一枚圆钮展开成胶囊。
// 尺寸都写成根节点上的 CSS 变量（--side-w / --peek-cur / --w-* / --sw / --bar-h / --edge / --edge-b），样式表里只读它们：
// 跟手和弹簧每帧只改一个变量，不经过 Svelte 的重渲染。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { untrack } from 'svelte';
import { M } from '../../../lib/files/wsMotion.js';

const DEF = { sideW: 216, peekW: 300 };
const LIM = { sideW: [180, 320], peekW: [240, 420], col: [64, 280] };
const COL0 = { time: 148, kind: 124, size: 86 };
const BAR_H = 50, BAR_H2 = 86, HEAD_H = 28;

export function createFdLayout(P) {
  const pf = P.prefs0 || {};
  const num = (v, [lo, hi], d) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : d);
  let sideOn = $state(pf.side !== false);            // 人自己开没开侧栏（窄了自动收是另一回事）
  let sideW = $state(num(pf.sideW, LIM.sideW, DEF.sideW));
  let peekW = $state(num(pf.peekW, LIM.peekW, DEF.peekW));
  let cols = $state({ time: num(pf.cols?.time, LIM.col, COL0.time), kind: num(pf.cols?.kind, LIM.col, COL0.kind), size: num(pf.cols?.size, LIM.col, COL0.size) });
  let rootW = $state(9999), mainW = $state(9999), tbW = $state(9999);
  let peekLive = $state(false);                      // 预览窗格里的内容画着（收起的那段弹簧里还要画）
  let searchOpen = $state(false);
  let searchWide = $state(false);                    // 搜索框的贴图是胶囊那张（展开着、以及收起的那段弹簧里）；收到底才换回圆钮那张

  // 窄了以后预览窗格和侧栏依次收起；再宽回来自己回来
  const sideAuto = $derived(rootW < 720);
  const peekFits = $derived(rootW >= 900);
  const sideShown = $derived(P.showSide && sideOn && !sideAuto);
  const peekShown = $derived(P.peekOn && peekFits);
  // 列依次让位：先类型，再大小，再时间
  const wTier = $derived(mainW <= 380 ? 'xs' : mainW <= 470 ? 's' : mainW <= 600 ? 'm' : '');
  // 工具栏分档（按工具栏自己的实测宽度，右上避让区已经扣掉）：
  //   0 全量 | 1 收前进 | 2 收后退、视图分段换单钮 | 3 排序并入 ＋ 菜单 | 4 路径换到第二行
  const tbTier = $derived(tbW > 600 ? 0 : tbW > 500 ? 1 : tbW > 420 ? 2 : tbW > 352 ? 3 : 4);
  const barH = $derived(tbTier >= 4 ? BAR_H2 : BAR_H);

  const setVar = (k, v) => P.rootEl?.style.setProperty(k, v);
  let sideCur = untrack(() => sideW), peekCur = 0, ss = null, ps = null, first = true;
  function runPane(which, to, instant) {
    const cur = which === 'side' ? sideCur : peekCur;
    const put = (v) => {
      if (which === 'side') { sideCur = v; setVar('--side-w', Math.max(0, v).toFixed(1) + 'px'); }
      else { peekCur = v; setVar('--peek-cur', Math.max(0, v).toFixed(1) + 'px'); }
    };
    const old = which === 'side' ? ss : ps;
    old?.stop();
    const done = () => { if (which === 'peek' && to === 0) peekLive = false; };
    if (instant || M.reduced || Math.abs(cur - to) < .5) { put(to); done(); return; }
    const s = M.run({ from: cur, to, k: 420, z: .92, eps: .4, onUpdate: put, onDone: done });
    if (which === 'side') ss = s; else ps = s;
  }
  $effect(() => {
    const on = sideShown, w = sideW, el = P.rootEl;
    if (!el) return;
    untrack(() => { setVar('--side-in', w + 'px'); if (!SP) runPane('side', on ? w : 0, first); });
  });
  $effect(() => {
    const on = peekShown, w = peekW, el = P.rootEl;
    if (!el) return;
    untrack(() => { setVar('--peek-w', w + 'px'); if (on) peekLive = true; if (!SP) runPane('peek', on ? w : 0, first); first = false; });
  });
  $effect(() => { const c = cols; if (!P.rootEl) return; setVar('--w-time', c.time + 'px'); setVar('--w-kind', c.kind + 'px'); setVar('--w-size', c.size + 'px'); });
  $effect(() => { const h = barH; if (P.rootEl) setVar('--bar-h', h + 'px'); });

  // —— 尺寸观察 ——
  $effect(() => {
    const el = P.rootEl;
    if (!el) return;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (w && w !== untrack(() => rootW)) rootW = w; });
    ro.observe(el);
    rootW = el.clientWidth || rootW;
    return () => ro.disconnect();
  });
  $effect(() => {
    const el = P.mainEl;
    if (!el) return;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (w && w !== untrack(() => mainW)) mainW = w; syncSbw(); syncEdge(); });
    ro.observe(el);
    mainW = el.clientWidth || mainW;
    return () => ro.disconnect();
  });
  $effect(() => {
    const el = P.barEl;
    if (!el) return;
    const read = () => { const cs = getComputedStyle(el), w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); if (w > 0 && w !== untrack(() => tbW)) tbW = w; };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  });
  // 表头右边让出滚动条的宽度（列才对得齐）
  function syncSbw() { const sc = P.rowsEl; if (sc) setVar('--sbw', sc.offsetWidth - sc.clientWidth + 'px'); }

  // —— 分隔条：拖宽；双击回默认 ——
  let SP = null;
  function splitDown(e, which) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.classList.add('drag');
    ss?.stop(); ps?.stop();
    SP = { which, el, x0: e.clientX, w0: which === 'side' ? sideW : peekW, x: e.clientX, raf: 0 };
    const move = (ev) => {
      if (!SP) return;
      SP.x = ev.clientX;
      if (SP.raf) return;
      SP.raf = requestAnimationFrame(() => {
        if (!SP) return;
        SP.raf = 0;
        if (SP.which === 'side') { sideW = M.clamp(SP.w0 + (SP.x - SP.x0), ...LIM.sideW); sideCur = sideW; setVar('--side-w', sideW + 'px'); setVar('--side-in', sideW + 'px'); }
        else { peekW = M.clamp(SP.w0 - (SP.x - SP.x0), ...LIM.peekW); peekCur = peekW; setVar('--peek-cur', peekW + 'px'); setVar('--peek-w', peekW + 'px'); }
      });
    };
    const up = () => {
      removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true);
      if (SP) { cancelAnimationFrame(SP.raf); SP.el.classList.remove('drag'); SP = null; }
      P.savePrefs();
    };
    addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  }
  function splitReset(which) {
    const from = which === 'side' ? sideW : peekW, to = DEF[which === 'side' ? 'sideW' : 'peekW'];
    if (Math.abs(from - to) < 1) return;
    SP = { which, el: null, raf: 0 };   // 这一段自己推变量，别让开合的 effect 另起一根弹簧
    M.run({ from, to, k: 420, z: .78, eps: .4,
      onUpdate: (v) => { if (which === 'side') { sideW = v; sideCur = v; setVar('--side-w', v + 'px'); setVar('--side-in', v + 'px'); } else { peekW = v; peekCur = v; setVar('--peek-cur', v + 'px'); setVar('--peek-w', v + 'px'); } },
      onDone: () => { SP = null; P.savePrefs(); } });
  }
  function toggleSide() { sideOn = !sideShown; P.savePrefs(); }
  function togglePeek() { P.peekOn = !peekShown; P.savePrefs(); }

  // —— 列宽：拖表头左缘 ——
  let colJust = false;
  function colDown(e, by) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const g = e.currentTarget, x0 = e.clientX, w0 = cols[by];
    let x = x0, raf = 0;
    g.classList.add('drag'); P.rootEl?.classList.add('colresize');
    colJust = true;
    const move = (ev) => { x = ev.clientX; if (!raf) raf = requestAnimationFrame(() => { raf = 0; cols[by] = Math.round(M.clamp(w0 - (x - x0), ...LIM.col)); }); };
    const up = () => {
      removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true);
      cancelAnimationFrame(raf); g.classList.remove('drag'); P.rootEl?.classList.remove('colresize');
      setTimeout(() => (colJust = false), 60);   // 松手那一下的 click 别算成点表头排序
      P.savePrefs();
    };
    addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
  }
  const colDragged = () => colJust;

  // —— 滚动边缘效果：列表滚进工具栏底下多少，那层磨砂就显多少（不是到某个点突然出现）——
  // 底下那一头同理（--edge-b）：离底还有多远，状态栏上沿那条渐隐就显多少，到底就没了
  function syncEdge() {
    const sc = P.rowsEl; if (!sc) return;
    setVar('--edge', M.clamp(sc.scrollTop / 24, 0, 1).toFixed(3));
    setVar('--edge-b', M.clamp((sc.scrollHeight - sc.clientHeight - sc.scrollTop) / 24, 0, 1).toFixed(3));
  }
  // 工具栏和表头盖在列表上面：滚轮滚在它们身上，也是滚列表
  function passWheel(e) { if (e.ctrlKey || !P.rowsEl) return; P.stopScroll(); P.rowsEl.scrollTop += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; }

  // —— 搜索：放大镜展开成输入框（宽度用弹簧推）——
  let sws = null, swCur = 32;
  function searchW(to, done) {
    sws?.stop();
    if (M.reduced) { swCur = to; setVar('--sw', to + 'px'); done?.(); return; }
    sws = M.run({ from: swCur, to, k: 560, z: .9, eps: .4, onUpdate: (v) => { swCur = v; setVar('--sw', v.toFixed(1) + 'px'); }, onDone: done });
  }
  function openSearch() {
    if (!searchOpen) { searchOpen = true; searchWide = true; searchW(Math.min(220, Math.max(140, mainW * .26))); }
    try { P.searchEl?.focus({ preventScroll: true }); } catch {}
  }
  function closeSearch() {
    P.query = '';
    if (!searchOpen) return;
    searchOpen = false;
    try { P.searchEl?.blur(); } catch {}
    searchW(32, () => { if (!searchOpen) searchWide = false; });
    if (!document.activeElement || document.activeElement === document.body) try { P.rowsEl?.focus({ preventScroll: true }); } catch {}
  }

  $effect(() => () => { ss?.stop(); ps?.stop(); sws?.stop(); });

  return {
    get HEAD_H() { return HEAD_H; },
    get barH() { return barH; },
    get closeSearch() { return closeSearch; },
    get colDown() { return colDown; },
    get colDragged() { return colDragged; },
    get cols() { return cols; },
    get openSearch() { return openSearch; },
    get passWheel() { return passWheel; },
    get peekFits() { return peekFits; },
    get peekLive() { return peekLive; },
    get peekShown() { return peekShown; },
    get peekW() { return peekW; },
    get rootW() { return rootW; },
    get searchOpen() { return searchOpen; },
    get searchWide() { return searchWide; },
    get sideOn() { return sideOn; },
    get sideAuto() { return sideAuto; },
    get sideShown() { return sideShown; },
    get sideW() { return sideW; },
    get splitDown() { return splitDown; },
    get splitReset() { return splitReset; },
    get syncEdge() { return syncEdge; },
    get syncSbw() { return syncSbw; },
    get tbTier() { return tbTier; },
    get togglePeek() { return togglePeek; },
    get toggleSide() { return toggleSide; },
    get wTier() { return wTier; },
  };
}
