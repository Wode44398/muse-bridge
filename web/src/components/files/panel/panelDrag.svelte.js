// 工作空间（手机 FilesPanel）的手势：停住＝菜单，拖走＝拖放。
// 规则与时间门槛是 2026-11-28 手势稿里维护者调过四轮的，原样（设计稿 workspace-redesign-demo/phone.js）：
//   按下 60ms 轻按 → 150ms 蓄力 → 380ms 浮起（同一个东西原地抬起来）→ 再停 180ms 出菜单；
//   浮起后移动超过 10px、菜单出来后超过 12px 就是拖走（菜单收起，交给全域拖拽 lib/dragdrop）；
//   浮起前挪动就是在滚列表，作罢。横着往右拖是跟手返回上一级；多选时在勾选圈那一列按住滑、或图标视图里横着滑是连选。
// 另外几样也在这里：拎着的东西放到哪儿（落点）、选择器形态的拖进底栏选定、桌面壳里的原生拖出、从系统拖文件进来上传。
// P 是外壳（FilesPanel.svelte）交出来的状态与动作视图，见那边的 P。
import { untrack } from 'svelte';
import { canDragOut, joinAbs, startDragOut } from '../../../lib/dragOut.js';
import { t, tr } from '../../../lib/i18n.js';
import { api } from '../../../lib/api.js';
import { startTreeUpload } from '../../../lib/uploads.svelte.js';
import { cloudFileUrl } from '../../../lib/preview.svelte.js';
import { entriesFromDrop, groupByRoot, skipNote, walkEntries } from '../../../lib/dirDrop.js';
import { localFileUrl, localImgDataUrl, localMove, localReadBlob } from '../../../lib/localfs.js';
import { nativeLocLocalOnly, nativeWorkspaceMove } from '../../../lib/nativeDesktop.js';
import { pcLocalMaterial } from '../../../lib/pcLocal.js';
import { MOVE_TOL, addToDrag, beginDrag, drag, dragPayload, isDragging, touchIdAt, CARD_SIZE } from '../../../lib/dragdrop.svelte.js';
import { WS_FILE, canMoveInto, crossCloud, sameFs, wsFilePayload } from '../../../lib/fileDrag.js';
import { dtHasFiles, kindOf } from '../../../lib/files/common.js';
import M from '../../../lib/files/wsMotion.js';
import { foldOpen, gulp, plusN } from './panelFx.js';

const HOLD = 380, MENU_DELAY = 180;      // 按住这么久浮起；浮起后再停这么久才出菜单
const LIFT_TOL = 10, MENU_TOL = 12;      // 浮起后 / 菜单出来后，挪过这么多就是拖走
const EDGE_KEEP = 24;                    // 屏幕两侧这么宽留给系统自己的边缘返回，页面内的横拖不抢
const icOf = (el) => el?.querySelector('.ic') || null;
// 图标本体（缩略图的框 / svg），不是它外面那块垫底的格子
const icoOf = (el) => el?.querySelector('.ic > .wsthb, .ic > svg.fi') || icOf(el);
const ctr = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
const rectV = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };

export function createPanelDrag(P) {
  const me = {};                      // 这块面板的记号：拖放落下来时认「是不是从我这儿拎走的」
  let G = null;                       // 这一次按压：{ pid, type, el, item, page, x0, y0, x, y, lx, ly, phase, timers, … }
  let L = null;                       // 浮起来的那一份：{ clone, el, item, page, group, isRow, dy, fx }
  let dimOn = $state(false), dimFast = $state(false);
  let swallowAt = 0;                  // 这一次按压已经派了别的用场（浮起、拖、返回）：随后浏览器补的那下 click 不算点按
  // 正被拎着的那一叠（原位留一个虚线空位，像被拿走了）；手里的落定 / 飞回后各自恢复
  let liftRels = $state(new Set());
  $effect(() => { if (!drag.on && liftRels.size) liftRels = new Set(); });
  let alive = true;
  $effect(() => () => { alive = false; clearGesture(); });

  const rootRect = () => P.rootEl.getBoundingClientRect();
  const relR = (el) => { const a = rootRect(), r = el.getBoundingClientRect(); return { left: r.left - a.left, top: r.top - a.top, width: r.width, height: r.height, right: r.right - a.left, bottom: r.bottom - a.top }; };
  const itemOf = (el, pg = P.top) => (el && pg ? pg.byKey(el.dataset.fk) : null);
  /** 这一项在当前页里的元素（按相对路径认；「最近」那一排不算） */
  const elOf = (rel, pg = P.top) => { const n = pg?.inner?.querySelector(`.it[data-rel="${CSS.escape(rel)}"]`); return n || null; };
  const clearTimers = (g) => { g.timers.forEach(clearTimeout); g.timers.length = 0; };
  const unpress = (el) => el?.classList.remove('p1', 'p2');
  function clearGesture() {
    if (G) { clearTimers(G); unpress(G.el); G = null; }
    if (L) { L.clone.remove(); L.el.classList.remove('hide'); L = null; }
  }
  /** 手势此刻占着这根手指（浮起之后）：浏览器不许再滚动 */
  const gestureHolds = () => (!!G && G.phase !== 'press') || isDragging();
  const gestureBusy = () => !!G && G.phase !== 'press';
  function cancelPress() { const g = G; if (!g || g.phase !== 'press') return; clearTimers(g); unpress(g.el); G = null; }

  // 「最近」那一排里的一张 → 它对应的文件
  const recentOf = (tg, page) => { const rc = tg?.closest?.('.rc'); return rc && page?.el?.contains(rc) ? page.recents.find((f) => P.itemRel(f) === rc.dataset.rel) || null : null; };

  // ───────── 按下 / 挪动 / 抬起 ─────────
  function onDown(e) {
    if (G || P.navBusy || P.menuOpen || P.overlayOpen || isDragging()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const tg = e.target, page = P.top;
    if (!tg?.closest || !page?.el?.contains(tg) || tg.closest('input, [data-own]')) return;
    const el = tg.closest('.it'), item = itemOf(el, page);
    const g = (G = { pid: e.pointerId, type: e.pointerType, el: el && item ? el : null, item, page, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, lx: 0, ly: 0, phase: 'press', timers: [],
      inGut: !!tg.closest('.rgut'), onMore: !!tg.closest('.more'), inRecent: !!tg.closest('.rc-row'), vel: M.vel(60), touchId: null });
    // 「最近」那一排不参与拿起和拖放（横着划是滚它自己），但按住不动照样出菜单：和下面列表里是同一份文件、同一份菜单
    const rf = !g.el && !P.selecting ? recentOf(tg, page) : null;
    if (rf && g.type !== 'mouse') g.timers.push(setTimeout(() => {
      if (G !== g || g.phase !== 'press') return;
      g.phase = 'done'; P.haptic('heavy');
      P.openItemMenu({ list: [rf], point: { x: g.x, y: g.y } });
    }, (HOLD + 200) * M.scale));
    if (!g.el || g.onMore || page.isHome) return;
    // 60ms 内没动才给按压反馈（滚动时格子不闪）；150ms 起慢慢压下去＝蓄力
    g.timers.push(setTimeout(() => G === g && g.phase === 'press' && el.classList.add('p1'), 60 * M.scale));
    g.timers.push(setTimeout(() => G === g && g.phase === 'press' && el.classList.add('p2'), 150 * M.scale));
    if (canLift()) g.timers.push(setTimeout(() => G === g && g.phase === 'press' && lift(), HOLD * M.scale));
  }
  function onMove(e) {
    const g = G; if (!g || e.pointerId !== g.pid || g.viaTouch) return;
    moveG(g, e.clientX, e.clientY);
  }
  function moveG(g, x, y) {
    g.x = x; g.y = y; g.vel.push(g.x, g.y);
    const dx = g.x - g.x0, dy = g.y - g.y0;
    if (g.phase === 'press') {
      // 门槛必须低于浏览器自己的 touch slop：一过 slop 它就把这根手指判给滚动，再拎起来也拦不住列表跟着跑
      if (Math.hypot(dx, dy) <= MOVE_TOL) return;
      // 多选态：在勾选圈那一列起手，或图标视图里横着起手＝连选
      if (g.el && P.selecting && (g.inGut || (g.el.classList.contains('tile') && Math.abs(dx) > Math.abs(dy) * 1.2))) return startPaint();
      // 横着往右拖＝跟手返回上一级（鼠标不算：它有返回键，按住拖是别的习惯）
      if (!P.selecting && !g.inRecent && g.type !== 'mouse' && dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.4 && edgeFree(g.x0)) {
        clearTimers(g); unpress(g.el);
        if (P.backStart()) { g.phase = 'back'; g.bx = g.x; return; }
      }
      return cancelPress();
    }
    if (g.phase === 'back') return P.backMove(g.x - g.bx);
    if (g.phase === 'drag' || g.phase === 'paint') return;
    const dl = Math.hypot(g.x - g.lx, g.y - g.ly);
    if (g.phase === 'lifted' && dl > LIFT_TOL) return startDrag();
    if (g.phase === 'menu' && dl > MENU_TOL) return startDrag();
  }
  function onUp(e) {
    const g = G; if (!g || e.pointerId !== g.pid || g.viaTouch) return;
    upG(g);
  }
  function upG(g) {
    clearTimers(g);
    G = null;
    if (g.phase !== 'press') swallowAt = performance.now();
    switch (g.phase) {
      case 'press': {
        const el = g.el; if (!el || g.onMore) return;
        // 轻点太快也给一下反馈；真正的「点开」在随后的 click 里（那一下落在谁身上以浏览器为准）
        if (!el.classList.contains('p1')) { el.classList.add('p1'); setTimeout(() => unpress(el), 90 * M.scale); } else unpress(el);
        return;
      }
      case 'lifted': return openLiftMenu();     // 浮起了、松手时没拖：就是要菜单
      case 'back': return P.backEnd(g.vel.get().vx);
      default: return;                         // menu：菜单留着慢慢点；drag：全域拖拽自己收场；paint：到此为止
    }
  }
  function onCancel(e) {
    const g = G; if (!g || e.pointerId !== g.pid || g.viaTouch) return;
    // 浮起 / 出菜单之后浏览器把这根指针收走了（它以为手指在滚）：手指其实还按着，触摸事件照常来——改听触摸，手势接着走。
    // 以前在这里直接把手势丢掉：菜单悬在那儿、浮起的那一份不落地，手指再挪就被下拉刷新接过去，整页跟着上下晃
    if ((g.phase === 'lifted' || g.phase === 'menu') && g.touchId != null) { g.viaTouch = true; return; }
    endG(g);
  }
  function endG(g) {
    clearTimers(g);
    G = null;
    if (g.phase === 'press') { unpress(g.el); return; }
    if (g.phase === 'lifted') return unlift();
    if (g.phase === 'back') return P.backEnd(0, true);
  }
  // 指针被收走以后（viaTouch）按 touch identifier 接着跟这根手指
  const touchOf = (list, id) => { for (const f of list || []) if (f.identifier === id) return f; return null; };
  function onTMove(e) {
    const g = G; if (!g?.viaTouch) return;
    const f = touchOf(e.touches, g.touchId);
    if (f) moveG(g, f.clientX, f.clientY);
  }
  function onTEnd(e) {
    const g = G; if (!g?.viaTouch) return;
    const f = touchOf(e.changedTouches, g.touchId);
    if (!f) return;
    if (e.type === 'touchcancel') return endG(g);
    g.x = f.clientX; g.y = f.clientY;
    upG(g);
  }
  // 安卓长按到 ~500ms 浏览器自己补一发 contextmenu：这时手指底下已经是压暗层 / 浮起的那一份（都不在 .ws-pages 里，onCtxMenu 接不到），
  // 没人拦它就会去选词、出系统长按菜单。整个触屏按压期间在窗口最外层拦下
  function ctxGuard(e) { if (G && G.type !== 'mouse') { e.preventDefault(); e.stopPropagation(); } }
  // 页面里随时可能来按压：常驻挂着（处理函数一进来就按 G 短路，没在按的时候什么都不做）
  $effect(() => {
    const tp = { capture: true, passive: true };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('contextmenu', ctxGuard, true);
    document.addEventListener('touchmove', onTMove, tp);
    document.addEventListener('touchend', onTEnd, tp);
    document.addEventListener('touchcancel', onTEnd, tp);
    return () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('contextmenu', ctxGuard, true);
      document.removeEventListener('touchmove', onTMove, tp); document.removeEventListener('touchend', onTEnd, tp); document.removeEventListener('touchcancel', onTEnd, tp);
    };
  });
  const edgeFree = (x) => { const a = rootRect(); return x > a.left + EDGE_KEEP && x < a.right - EDGE_KEEP; };

  /** 点按落定（浏览器的 click；拎着东西时另一根手指的点按也合成成 click 送到这里） */
  function onPageClick(e) {
    const tg = e.target;
    if (!tg?.closest || tg.closest('input, [data-own]')) return;
    if (performance.now() - swallowAt < 400 && e.isTrusted) { swallowAt = 0; return; }
    const page = P.top;
    if (!page || P.navBusy || !page.el?.contains(tg)) return;
    const more = tg.closest('.more');
    if (more) {
      const row = more.closest('.it'), item = itemOf(row, page);
      if (!item || P.menuOpen || isDragging()) return;
      P.openItemMenu({ list: [item], anchor: more, hl: row });
      return;
    }
    if (tg.closest('.rc')) { const item = recentOf(tg, page); if (item && !P.selecting && !isDragging() && !P.menuOpen) P.openFile(item); return; }
    const el = tg.closest('.it'), item = itemOf(el, page);
    if (!item) return;
    // 拎着一份时另一根手指点到别的文件＝加进这一叠（iOS 同款）；点文件夹恒等于「进去」——那是另一根手指认路的方式
    if (isDragging()) { if (item.isDir) P.enterDir(item, el); else stackToDrag(item, el); return; }
    tapItem(item, el);
  }
  function tapItem(item, el) {
    if (P.selecting) { P.toggleSel(item.name, el); return; }
    if (item.isDir) P.enterDir(item, el);
    else P.openFile(item);
  }
  // 鼠标右键：直接浮起并出菜单（不用等按住）。安卓长按到 ~500ms 浏览器自己补的那一发在这里吞掉——手指那条路已经有自己的语义
  function onCtxMenu(e) {
    const tg = e.target;
    if (tg?.closest?.('input')) return;
    e.preventDefault();
    if (e.pointerType === 'touch' || G || L || P.menuOpen || P.overlayOpen || isDragging() || P.navBusy) return;
    const page = P.top, el = tg?.closest?.('.it'), item = itemOf(el, page);
    const rf = !item && !P.selecting ? recentOf(tg, page) : null;
    if (rf) { P.openItemMenu({ list: [rf], point: { x: e.clientX, y: e.clientY } }); return; }
    if (!item || !page.el?.contains(el) || page.isHome) return;
    G = { pid: -1, type: 'mouse', el, item, page, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, lx: 0, ly: 0, phase: 'press', timers: [], vel: M.vel(), touchId: null };
    lift(); clearTimers(G); G = null; openLiftMenu();
  }

  // ───────── 浮起：同一个东西原地抬起来（不换成别的样子） ─────────
  // 只读分享空间照样能浮起出菜单（预览 / 下载 / 简介），只是拖不走
  const canLift = () => !P.top?.isHome;
  const canDragAway = () => !P.readonly;
  function lift() {
    const g = G; g.phase = 'lifted'; g.lx = g.x; g.ly = g.y;
    // 这会儿手指还在按下的那一点附近：把它认成 touch（指针事件给不出 touch identifier，拖拽内核要靠它在拖源卸载后接着听）
    if (g.type !== 'mouse') g.touchId = touchIdAt(g.x0, g.y0);
    const el = g.el, item = g.item, isRow = el.classList.contains('row');
    if (P.selecting && !P.selected.has(item.name)) P.toggleSel(item.name, el);
    const group = P.selecting ? P.selectedItems(item) : [item];
    const r = relR(el), c = el.cloneNode(true);
    c.classList.remove('p1', 'p2', 'on', 'taken', 'hide', 'menu-hl', 'flash', 'hot'); c.classList.add('lift'); c.removeAttribute('data-fk'); c.removeAttribute('data-rel');
    for (const n of c.querySelectorAll('[data-rel]')) n.removeAttribute('data-rel');
    Object.assign(c.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    P.layerEl.append(c);
    unpress(el); el.classList.add('hide');
    L = { clone: c, el, item, page: g.page, group, isRow, dy: 0, fx: g.x - rootRect().left };
    if (isRow) M.play(c, [{ transform: 'scale(.985)' }, { transform: 'scale(1.02)' }], { spring: 'lift' });
    else M.play(icOf(c), [{ transform: 'scale(.925)' }, { transform: 'scale(1.08)' }], { spring: 'lift' });
    void c.offsetWidth; c.classList.add('up');             // 投影、卡片底这些跟着长出来
    dimFast = false; dimOn = true; P.haptic('heavy');
    g.timers.push(setTimeout(() => { if (G === g && g.phase === 'lifted') { g.phase = 'menu'; openLiftMenu(); } }, MENU_DELAY * M.scale));
  }
  function unlift() {
    const l = L; if (!l) return; L = null;
    dimFast = false; dimOn = false;
    const done = () => { l.clone.remove(); l.el.classList.remove('hide'); };
    l.clone.classList.remove('up');
    if (l.isRow) M.done(M.to(l.clone, { transform: 'translateY(0px) scale(1)' }, { spring: 'snap' })).then(done);
    else { M.to(l.clone, { transform: 'translateY(0px)' }, { spring: 'snap' }); M.done(M.to(icOf(l.clone), { transform: 'scale(1)' }, { spring: 'snap' })).then(done); }
  }
  // 菜单贴着浮起的那一份弹出：放它下面，放不下放上面；都放不下，物件和菜单一起挪
  function openLiftMenu() {
    const l = L; if (!l || P.menuOpen) return;
    const a = rootRect(), cr = l.clone.getBoundingClientRect(), ib = l.isRow ? null : icOf(l.clone).getBoundingClientRect();
    const box = { left: cr.left, right: cr.right, top: ib ? ib.top : cr.top, bottom: cr.bottom };
    const spec = P.itemSpec(l.group), mh = P.estMenuH(spec) + 8, gap = 10;
    const cs = getComputedStyle(P.rootEl), sat = parseFloat(cs.getPropertyValue('--sat')) || 0, sab = parseFloat(cs.getPropertyValue('--sab')) || 0;
    const topLim = Math.max(a.top, sat) + 12, botLim = Math.min(a.bottom, innerHeight - sab) - 12;
    const fitsB = box.bottom + gap + mh <= botLim, fitsA = box.top - gap - mh >= topLim;
    let side = 'below', dy = 0;
    if (!fitsB && fitsA) side = 'above';
    else if (!fitsB) {
      side = (box.top + box.bottom) / 2 < (a.top + a.bottom) / 2 ? 'below' : 'above';
      dy = side === 'below' ? botLim - mh - gap - box.bottom : topLim + mh + gap - box.top;
    }
    const x = l.isRow ? a.left + l.fx : (cr.left + cr.right) / 2;
    P.openItemMenu({ list: l.group, spec, point: { x, y: (side === 'below' ? box.bottom : box.top) + dy, side, gap, dim: false }, lifted: true });
    if (dy) { l.dy = dy; M.to(l.clone, { transform: `translateY(${dy}px)${l.isRow ? ' scale(1.02)' : ''}` }, { spring: 'snap' }); }
  }
  /** 浮起那一份的菜单收起了（不是因为拖走）：放回去 */
  function onLiftMenuClosed() { if (L && (!G || G.phase !== 'drag')) unlift(); }

  // ───────── 拖走：手里那一叠交给全域拖拽（落在哪儿由那个落点决定） ─────────
  // 作用域指纹：云端(可带 ws 根) / 手机本地 SAF / 桌面原生位置——只有同作用域才谈得上「移动」
  const dragCtx = $derived({ origin: P.isLocal ? 'local' : P.desktopNative ? 'native' : 'cloud', ws: P.desktopNative ? '' : P.cloudRoot || '', locationId: P.desktopNative ? P.desktopLocationId : '' });
  // 拖拽会【活过本页的卸载】——另一根手指收起工作台、切走分页，源面板就没了。所以起拖那一刻把「这一份是谁、在哪个作用域」
  // 整个拍成快照：rel 用当时的目录算；作用域字段更要命——workspaceRoot 是 props，卸载后它的 getter 会读到宿主已清空的东西。
  const liftSnap = (item) => ({
    rel: P.itemRel(item), name: item.name, isDir: !!item.isDir,
    local: P.isLocal, root: P.desktopNative ? '' : P.cloudRoot || '', nativeLoc: P.desktopNative ? P.desktopLocationId : '',
  });
  // destCtx 非空＝跨作用域（云端 ↔ 云端，两个根都在服务端）：源按快照里的 root、目标按落点的 ws，
  // /api/files/move 带 fromWs 一次搬完（跨卷服务端自己回落 copy+rm）。搬成了把落地的名字记在快照上（撤销要用）。
  async function moveSnapInto(snap, destRel, destCtx = null) {
    try {
      let r = null;
      if (snap.local) { r = localMove(snap.rel, destRel); if (r?.error) return { ok: false, error: r.error }; }
      else if (snap.nativeLoc) r = await nativeWorkspaceMove(snap.rel, destRel, snap.nativeLoc);
      else if (destCtx && destCtx.origin === 'cloud' && (destCtx.ws || '') !== (snap.root || '')) r = await api.moveFile(snap.rel, destRel, destCtx.ws || '', snap.root || '');
      else r = await api.moveFile(snap.rel, destRel, snap.root);
      snap.movedTo = { dir: destRel, name: r?.name || snap.name, ws: destCtx ? destCtx.ws || '' : snap.root };
    } catch (e) { return { ok: false, error: e.body?.error || e.message || '' }; }
    return { ok: true };
  }
  // 整叠搬完统一对账：面板还在才动（不在就没人看了）。搬走的那几份已经飞进落点了，这里不再给它们留影
  async function afterMove(snaps) {
    if (!alive) return;
    const gone = new Set(snaps.filter((s) => s.movedTo).map((s) => s.rel));
    const pg = P.top;
    if (pg && gone.size) P.reflow(() => { pg.items = pg.items.filter((x) => !gone.has(P.itemRel(x))); }, { exit: false });
    if (pg) await P.fetchPage(pg, { quiet: true });
  }
  // 与 aiMaterial 同一条服务端链路，但只吃快照——源面板卸载后照样能把素材备出来。
  async function materialOf(snap, direct = false) {
    const kind = snap.isDir ? 'folder' : (kindOf(snap.name) === 'img' ? 'image' : 'file');
    try {
      if (nativeLocLocalOnly(snap.nativeLoc)) return await pcLocalMaterial({ rel: snap.rel, name: snap.name, isDir: snap.isDir, locationId: snap.nativeLoc, forClaude: direct });
      if (snap.local) {
        if (snap.isDir) return null;      // 手机本地文件夹没有可发送的形态
        let up;
        try {
          const resp = await fetch(localFileUrl(snap.rel));
          if (!resp.ok) throw new Error('本地流不可用');   // i18n-ignore 内部信号：下面 catch 吞掉，不上屏
          up = await api.uploadBlob(snap.name, await resp.blob(), { timeout: 600000 });
        } catch {
          // 原生流不可用 → 经 JS 桥分块读成 Blob，照样分段上传（不再走 20MB 封顶的 base64 单发）
          const blob = await localReadBlob(snap.rel);
          if (!blob) throw new Error('读取失败');   // i18n-ignore 外层 catch 只回 null，不上屏
          up = await api.uploadBlob(snap.name, blob, { timeout: 600000 });
        }
        return { path: up.path, name: up.name, kind, url: kind === 'image' ? localImgDataUrl(snap.rel, snap.name) : null };
      }
      const up = await api.fileToUpload(snap.rel, !direct, snap.root);
      return { path: up.path, name: up.name, kind, url: kind === 'image' ? cloudFileUrl(snap.rel, { ws: snap.root }) : null };
    } catch { return null; }
  }
  const inView = (r) => { const a = rootRect(); return r.bottom > a.top && r.top < a.bottom && r.right > a.left && r.left < a.right && r.width > 0; };
  // 手里那张图标从列表里哪块矩形接过来 / 放回哪儿（不在屏上给 null）
  const slotRect = (rel, page) => {
    if (page !== P.top) return null;
    const el = elOf(rel, page), ic = el && icoOf(el);
    if (!ic) return null;
    const r = ic.getBoundingClientRect();
    return inView(r) ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  };
  function startDrag() {
    const g = G; clearTimers(g);
    const l = L;
    if (!l || !canDragAway()) { g.phase = 'menu'; return; }
    g.phase = 'drag';
    L = null;
    P.closeItemMenu('drag');
    dimFast = true; dimOn = false;
    const touch = g.type !== 'mouse', size = CARD_SIZE[touch ? 'above' : 'cursor'], page = l.page;
    const snaps = l.group.map(liftSnap);
    // 领头那张：从浮起的那一份现在的位置接过来（文件行收拢成图标；图标视图里已经抬大了 8%）
    const lic = icoOf(l.el).getBoundingClientRect(), k = l.isRow ? 1 : 1.08;
    const cards = l.group.map((item, i) => ({
      html: P.iconHtml(item, size, page), name: item.name,
      rect: i === 0 ? { x: lic.left + lic.width / 2 - lic.width * k / 2, y: lic.top + lic.height / 2 + l.dy - lic.height * k / 2, w: lic.width * k, h: lic.height * k } : slotRect(snaps[i].rel, page),
    }));
    const payload = wsFilePayload({
      items: snaps, ctx: untrack(() => dragCtx),
      moveOne: (s, destRel, destCtx) => moveSnapInto(s, destRel, destCtx),
      materialOne: (s, direct) => materialOf(s, direct),
      afterMove: () => afterMove(snaps),
    });
    payload.owner = me;
    const ok = beginDrag(payload, {
      x: g.x, y: g.y, pointerId: g.pid, pointerType: g.type, sourceEl: l.el, touchId: g.touchId, moved: true,
      hold: touch ? 'above' : 'cursor', cards,
      srcRect: (i) => slotRect(payload.items[i]?.rel, page),
      onLand: (i) => { const s = new Set(liftRels); s.delete(payload.items[i]?.rel); liftRels = s; },
    });
    l.el.classList.remove('hide');
    if (!ok) { l.clone.remove(); G = null; return; }
    liftRels = new Set(snaps.map((s) => s.rel));
    // 浮起的那一份交给手里那张：文件行收拢成图标
    if (l.isRow) M.done(M.to(l.clone, { opacity: 0, transform: `translateY(${l.dy}px) scale(.94)` }, { duration: 170, easing: M.EA.in })).then(() => l.clone.remove());
    else { const ic = icOf(l.clone); if (ic) ic.style.visibility = 'hidden'; M.done(M.to(l.clone, { opacity: 0 }, { duration: 120 })).then(() => l.clone.remove()); }
  }
  // 拎着一份时另一根手指点到别的文件＝加进这一叠
  function stackToDrag(item, el) {
    const p = dragPayload();
    if (p?.owner !== me) return;
    const snap = liftSnap(item), ic = el && icoOf(el), size = CARD_SIZE[drag.hold] || 64;
    if (addToDrag(snap, { name: item.name, isDir: !!item.isDir, html: P.iconHtml(item, size, P.top), rect: ic ? rectV(ic) : null })) liftRels = new Set([...liftRels, snap.rel]);
  }

  // ───────── 落点：某个文件夹 / 路径上的某一级 / 返回键（上一级）/ 当前目录 / 底下的落点坞 ─────────
  // 落点不认来源是谁，只按作用域判能不能接；文件夹、路径段带 spring——鼠标拎着东西悬停一会儿就自动进去（触屏不做，见 dragdrop）。
  const moveLabel = (name) => (p) => (p?.count > 1
    ? (name ? t('移动 {n} 项到「{name}」', { n: p.count, name }) : t('移动 {n} 项到此处', { n: p.count }))
    : (name ? t('移动到「{name}」', { name }) : t('移动到此处')));
  const moveZone = ({ key, name, rel, hot = null, spring = null, fx = null }) => ({
    key, effect: 'move', hot, spring, disabled: P.readonly,
    label: moveLabel(name),
    accept: (p) => canMoveInto(p, dragCtx, rel),
    drop: (p, pt) => dropMove(p, rel, name, fx, pt),
  });
  // 拖源卸载以后落点对象还可能被读到：这些都只吃当时的值，不回读已经没了的 props
  const hereZone = $derived(moveZone({ key: 'ws-here', name: P.title, rel: P.path }));
  // rel 由页面交进来：这一格挂上的时候它那一页未必是栈顶（从深处起步时，下面那一页也挂着），P.itemRel 按栈顶的路径算会算错
  const folderZone = (f, node, rel = P.itemRel(f)) => moveZone({
    key: 'ws-dir:' + rel, name: f.name, rel, spring: () => P.enterDir(f),
    hot: { el: () => icoOf(node), pull: .3, scale: .84, endScale: .18 }, fx: () => icoOf(node),
  });
  // depth：栈里的第几层（0＝位置根）
  const crumbZone = (depth, node) => { const pg = P.stack[depth]; return moveZone({ key: 'ws-crumb:' + depth, name: pg?.title || '', rel: pg?.path || '', spring: () => P.popTo(depth), hot: { el: () => node, pull: .35, scale: .9, endScale: .2 } }); };
  const upZone = (node) => { const pg = P.stack[P.stack.length - 2]; return { ...moveZone({ key: 'ws-up', name: pg?.title || '', rel: pg?.path || '', hot: { el: () => node, pull: .35, scale: .9, endScale: .2 } }), disabled: P.readonly || !pg || pg.kind !== 'dir' }; };
  async function dropMove(p, destRel, name, fx, pt) {
    const mine = p.owner === me, n = p.count || 1, first = p.name;
    const tgt = fx?.();
    if (tgt?.isConnected) { foldOpen(tgt.closest('.it'), false); setTimeout(() => { gulp(tgt); plusN(P.layerEl, ctr(tgt), n); }, 260 * M.scale); }
    const r = await p.moveInto(destRel, dragCtx);
    const where = name || t('目标文件夹');
    if (!r?.moved) { P.toast(r?.error ? t('移动失败：{reason}', { reason: tr(r.error) }) : t('移动失败')); return; }
    if (!mine && alive && P.top) P.fetchPage(P.top, { quiet: true });   // 别处拎来的：这一页是目标，搬完对一下账
    if (mine && P.selecting) P.exitSelect();
    if (!r.ok) { P.toast(r.error ? t('{n} 项已移到「{name}」，{f} 项失败：{reason}', { n: r.moved, f: r.failed, name: where, reason: tr(r.error) }) : t('{n} 项已移到「{name}」，{f} 项失败', { n: r.moved, f: r.failed, name: where })); return; }
    const text = r.moved > 1 ? t('已移动 {n} 项到「{name}」', { n: r.moved, name: where }) : t('已将「{file}」移到「{name}」', { file: first, name: where });
    // 撤销＝原样搬回去：只对自己拎出去的这一叠给（别处拎来的，回去的路不归这块面板管）
    if (mine) P.offerUndo(text, () => P.undoMoves(p.items.filter((s) => s.movedTo)));
    else P.toast(text);
    void pt;
  }
  // 落点坞：普通态＝新建文件夹 / 发给 AI / 分享；选择器态＝选为工作空间（单文件夹时）/ 移入新文件夹 / 复制到 / 删除
  const dockAccept = (p) => p?.type === WS_FILE && p.owner === me && sameFs(p.ctx, dragCtx);
  const itemsOf = (p) => p.items.map((s) => ({ name: s.name, isDir: s.isDir, rel: s.rel, ...(P.top?.items.find((x) => P.itemRel(x) === s.rel) || {}) }));
  const dockZone = (act, node) => ({
    key: 'ws-dock:' + act, effect: act === 'newdir' ? 'move' : act === 'copy' ? 'copy' : 'send', label: '', disabled: P.readonly,
    hot: { el: () => node, pull: .5, scale: .76, endScale: .25 },
    accept: (p) => dockAccept(p) && (act !== 'pick' || (p.items?.length === 1 && !!p.items[0]?.isDir)),
    async drop(p) {
      M.play(node, [{ transform: 'scale(1.1)' }, { transform: 'scale(.9)' }, { transform: 'scale(1)' }], { duration: 300, fill: 'none' });
      if (act === 'pick') {
        const s = p.items?.[0];
        if (s?.isDir) { P.haptic('click'); P.onPickWs?.(P.absOfRel(s.rel, s.root)); }
        return;
      }
      if (act === 'copy') return P.itemAct('copy', itemsOf(p));
      if (act === 'delete') return P.itemAct('delete', itemsOf(p));
      if (act === 'ai') return P.sendAi(itemsOf(p));
      if (act === 'share') return P.shareAuto(itemsOf(p));
      // 先长出一个新文件夹，手里的装进去，接着原地改名
      const d = await P.makeFolder();
      if (!d) return;
      const r = await p.moveInto(d.rel, dragCtx);
      if (P.selecting) P.exitSelect();
      const el = elOf(d.rel), ic = el && icoOf(el);
      if (ic && r?.moved) { gulp(ic); plusN(P.layerEl, ctr(ic), r.moved); }
      if (!r?.moved) P.toast(r?.error ? t('移动失败：{reason}', { reason: tr(r.error) }) : t('移动失败'));
      setTimeout(() => P.startRename(d.item, { undo: false }), 260 * M.scale);
    },
  });
  // 手里有东西、而且是工作空间里的文件：底栏让位给落点坞
  const dockOn = $derived(drag.on && !drag.phase && !P.readonly && untrack(() => { const p = dragPayload(); return p?.type === WS_FILE && p.owner === me; }));
  const dragSingleDir = $derived(dockOn && untrack(() => { const p = dragPayload(); return p?.items?.length === 1 && !!p.items[0]?.isDir; }));

  // ───────── 连选：在勾选圈那一列按住滑 ─────────
  function startPaint() {
    const g = G; clearTimers(g); unpress(g.el);
    g.phase = 'paint';
    g.items = [...g.page.inner.querySelectorAll('.it')]; g.anchor = g.items.indexOf(g.el);
    g.target = !P.selected.has(g.item.name); g.snap = new Set(P.selected); g.lastIdx = -1; g.isRow = g.el.classList.contains('row');
    paintAt(g);
    M.frame((dt, dtR) => {
      if (G !== g || g.phase !== 'paint') return false;
      const sc = g.page.sc, a = rootRect(), top = a.top + 140, bot = a.bottom - 150;
      const v = g.y < top ? -(top - g.y) / 50 : g.y > bot ? (g.y - bot) / 50 : 0;
      if (v && sc) sc.scrollTop += M.clamp(v, -1, 1) * dtR * .7;
      paintAt(g);
    });
  }
  function paintAt(g) {
    let el = document.elementFromPoint(g.x, g.y);
    el = el?.closest ? el.closest('.it') : null;
    const card = g.page.inner?.querySelector('.filecard');
    if ((!el || !g.page.el.contains(el)) && g.isRow && card) { const r = card.getBoundingClientRect(); const e2 = document.elementFromPoint(r.left + 24, M.clamp(g.y, r.top + 2, r.bottom - 2)); el = e2?.closest ? e2.closest('.row') : null; }
    if (!el || !g.page.el.contains(el)) return;
    const idx = g.items.indexOf(el);
    if (idx < 0 || idx === g.lastIdx) return;
    g.lastIdx = idx;
    const a = Math.min(g.anchor, idx), b = Math.max(g.anchor, idx);
    let changed = false;
    g.items.forEach((e, i) => {
      const it = itemOf(e, g.page); if (!it) return;
      const want = i >= a && i <= b ? g.target : g.snap.has(it.name);
      if (want !== P.selected.has(it.name)) { P.toggleSel(it.name, e); changed = true; }
    });
    if (changed) P.haptic('tick');
  }

  // ───────── 桌面壳：鼠标拖行 / 格＝Windows 原生文件拖拽（可拖进资源管理器 / 微信输入框 / 聊天输入栏）─────────
  // 只在壳里、非手机本地盘、非选择器形态时挂 draggable。多选态拖其中一个已选项＝整组一起拖。拖回本页文件夹＝内部移动。
  // Windows DoDragDrop 是模态——promise resolve 即这场拖拽结束，在此清态并对账刷新（外部 Shift 移动会把源文件搬走）。
  const dragOutOn = $derived(canDragOut() && !P.isLocal && !P.wsPick && !P.readonly);
  // 起拖时连来源一起拍下：拖着的时候可以切去别的目录、别的位置（右键顶替左键，见 lib/dragRightTap.js）
  let nativeDrag = null;                      // { snaps, ctx }
  // 搬得过去的才算内部移动：同一个位置，或两边都在服务器上。别的情形当成从系统拖进来的文件
  const ownNative = () => (nativeDrag && (sameFs(nativeDrag.ctx, dragCtx) || crossCloud(nativeDrag.ctx, dragCtx)) ? nativeDrag : null);
  const joinPath = (a, b) => [a, b].filter(Boolean).join('/');
  const parentRel = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  function dragOutSrc(rels) {
    if (P.desktopNative) return { rels, locationId: P.desktopLocationId };
    if (P.cloudRoot) return { paths: rels.map((r) => joinAbs(P.cloudRoot, r)) };
    return { rels, locationId: 'primary' };   // 身份文件根＝桌面壳 primary 位置（server 形态同一处 vaultPath）
  }
  function rowDragStart(e, item) {
    e.preventDefault();
    if (!dragOutOn) return;
    e.stopPropagation();
    // 原生拖拽接手了这根指针：自己的按压 / 浮起到此为止
    P.closeItemMenu('drag');
    if (G) { clearTimers(G); unpress(G.el); G = null; }
    if (L) { const l = L; L = null; dimOn = false; l.clone.remove(); l.el.classList.remove('hide'); }
    const rels = P.selecting && P.selected.has(item.name) ? [...P.selected].map((n) => joinPath(P.path, n)) : [P.itemRel(item)];
    const own = nativeDrag = { snaps: rels.map((rel) => ({ rel, name: rel.split('/').pop(), local: false, root: P.desktopNative ? '' : P.cloudRoot || '', nativeLoc: P.desktopNative ? P.desktopLocationId : '' })), ctx: dragCtx };
    startDragOut(dragOutSrc(rels)).catch(() => {}).finally(() => {
      if (nativeDrag === own) { nativeDrag = null; dropOn = null; if (alive) P.load(P.path); }
    });
  }
  async function moveNativeDragged({ snaps, ctx }, destRel) {
    const dest = dragCtx, same = sameFs(ctx, dest);
    let ok = 0, fail = 0;
    for (const s of snaps) {
      if (same && (s.rel === destRel || destRel.startsWith(s.rel + '/') || parentRel(s.rel) === destRel)) continue;
      const r = await moveSnapInto(s, destRel, same ? null : dest);
      if (r.ok) ok++; else fail++;
    }
    if (fail) P.toast(t('{n} 项移动失败', { n: fail })); else if (ok) P.toast(ok > 1 ? t('已移动 {n} 项', { n: ok }) : t('已移动'));
    if (P.selecting) P.exitSelect();
    if (alive) await P.load(P.path);
  }

  // ───────── 从系统拖文件进来上传（网盘式：拖在某个文件夹上就传进那个文件夹，拖在空白处传进当前目录）─────────
  // 只在云端工作空间生效：手机本地(SAF)那侧没有这条通路，只读分享空间更不该能写。
  // dropOn：null=没在拖 / ''=当前目录 / '<文件夹名>'=某个文件夹（用来点亮目标）。
  let dropOn = $state(null);
  const canDrop = $derived(!P.readonly && !P.isLocal && !P.desktopNative);
  function dragOverRoot(e) {
    if (ownNative()) return;      // 自己拖出去的项：落点由 dragOverNative 定
    if (!canDrop || !dtHasFiles(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch {}
    const f = e.target?.closest?.('.it.dirt');
    const item = f ? itemOf(f) : null;
    dropOn = item ? item.name : '';
  }
  function dragLeaveRoot(e) { if (!e.currentTarget.contains(e.relatedTarget)) dropOn = null; }
  function dragOverNative(e) {
    const own = ownNative();
    if (!own) return;
    const same = sameFs(own.ctx, dragCtx);
    // 自己拖出去的项拖回文件夹＝内部移动（不能进自己 / 自己的子目录）
    const f = e.target?.closest?.('.it.dirt'), item = f ? itemOf(f) : null;
    const dest = item ? joinPath(P.path, item.name) : P.path;
    // 空白处＝当前目录：还在原来那个目录里就不算落点
    if (!item && same && own.snaps.every((s) => parentRel(s.rel) === dest)) { dropOn = null; return; }
    if (same && own.snaps.some((s) => s.rel === dest || dest.startsWith(s.rel + '/'))) { dropOn = null; return; }
    e.preventDefault(); e.stopPropagation();
    try { e.dataTransfer.dropEffect = 'move'; } catch {}
    dropOn = item ? item.name : '';
  }
  async function onDropUpload(e) {
    const own = ownNative();
    if (own) {
      e.preventDefault(); e.stopPropagation();
      const target = dropOn;
      dropOn = null; nativeDrag = null;
      if (target !== null) await moveNativeDragged(own, target ? joinPath(P.path, target) : P.path);
      return;
    }
    if (!canDrop || !dtHasFiles(e)) { dropOn = null; return; }
    e.preventDefault(); e.stopPropagation();
    const target = dropOn;                       // 先取：dropOn 马上要清
    dropOn = null;
    const baseDir = target ? joinPath(P.path, target) : P.path;
    const entries = entriesFromDrop(e);          // 同步取，await 之后 dataTransfer 就废了
    const loose = [...(e.dataTransfer.files || [])];
    if (!entries.length) { for (const f of loose) P.uploadOne(f, baseDir); return; }  // 老浏览器兜底
    // 与输入框挂文件夹同一套上限（DIR_LIMITS），截断提示里的数字才对得上
    const { items, stat } = await walkEntries(entries);
    if (!items.length) return;
    const note = skipNote(stat);
    if (note) P.toast(tr(note));   // 文案出自 dirDrop.js（别的模块）：显示点兜一层 tr()
    for (const g of groupByRoot(items)) {
      if (g.isDir) uploadTree(g.name, g.items, baseDir);
      else for (const it of g.items) await P.uploadOne(it.file, baseDir);
    }
  }
  // 整个文件夹作为【一条】传输任务（几百个文件铺成几百行没法看）：进度按累计字节算。
  function uploadTree(rootName, items, baseDir) {
    const list = items.map((it) => ({ file: it.file, dir: joinPath(baseDir, it.rel.split('/').slice(0, -1).join('/')) }));   // rel 含顶层文件夹名
    startTreeUpload(rootName, list, { ws: P.cloudRoot, baseDir });
  }

  return {
    get cancelPress() { return cancelPress; },
    get crumbZone() { return crumbZone; },
    get dimFast() { return dimFast; },
    get dimOn() { return dimOn; },
    get dockOn() { return dockOn; },
    get dockZone() { return dockZone; },
    get dragLeaveRoot() { return dragLeaveRoot; },
    get dragOutOn() { return dragOutOn; },
    get dragSingleDir() { return dragSingleDir; },
    get dragOverNative() { return dragOverNative; },
    get dragOverRoot() { return dragOverRoot; },
    get dropOn() { return dropOn; }, set dropOn(v) { dropOn = v; },
    get elOf() { return elOf; },
    get folderZone() { return folderZone; },
    get gestureBusy() { return gestureBusy; },
    get gestureHolds() { return gestureHolds; },
    get hereZone() { return hereZone; },
    get liftRels() { return liftRels; }, set liftRels(v) { liftRels = v; },
    get onCtxMenu() { return onCtxMenu; },
    get onDimClick() { return () => { if (P.menuOpen) P.closeItemMenu(); else if (L) unlift(); }; },
    get onDown() { return onDown; },
    get onDropUpload() { return onDropUpload; },
    get onLiftMenuClosed() { return onLiftMenuClosed; },
    get onPageClick() { return onPageClick; },
    get rowDragStart() { return rowDragStart; },
    get tapItem() { return tapItem; },
    get upZone() { return upZone; },
  };
}
