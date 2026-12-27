// 工作空间 · 桌面版（FilesDesktop）的按下之后：单击选中、按住拖走、框选；内部拖放（移动 / Ctrl＝复制）与从系统拖文件进来。
// 拖放有两条路：
//   · 桌面壳里（能原生拖出时）：行是 draggable，dragstart 换成 Windows 原生文件拖拽——可拖进资源管理器 / 微信 / 聊天输入栏；
//     拖回本页文件夹＝内部移动（原生拖在自己窗口上同样触发 HTML5 dragover / drop）。这条通道原样保留。
//   · 浏览器里：指针事件 + 全应用共用的拖拽层（lib/dragdrop）：按住移动超过 4px 起拖，选中的几项一起走，
//     落点是文件夹（会张开）、侧栏位置、路径条上的祖先段，按住 Ctrl 是复制，Esc 取消。
// 框选：从空白处、或一行里图标和名字以外的地方按下拖动；矩形用缩放跟手、按帧合并，行的位置在起拖时量一次、滚动时补偿，拖到上下边自动滚。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { joinAbs } from '../../../lib/dragOut.js';
import { hasNativeDragOut, nativeDragPaths, nativeDragWorkspace, nativePathForFile, nativeWorkspaceImportPaths, pcPathForFile } from '../../../lib/nativeDesktop.js';
import { canMoveInto, crossCloud, sameFs, wsFilePayload } from '../../../lib/fileDrag.js';
import { CARD_SIZE, beginDrag, drag } from '../../../lib/dragdrop.svelte.js';
import { t, tr } from '../../../lib/i18n.js';
import { M } from '../../../lib/files/wsMotion.js';
import { dtHasFiles } from '../../../lib/files/common.js';
import { fileIconHtml, folderIconHtml, iconShape } from './fdLook.js';
import { hitR } from './fdMotion.js';

const DRAG_AT = 4, MARQ_AT = 5;

export function createFdDrag(P) {
  // 能原生拖出（桌面壳、文件就在这台电脑上）就走原生那条；选择器与浏览器走指针拖放（支持拖到底栏按钮选定）
  const dragOutOn = $derived(!P.picker && hasNativeDragOut() && (P.nativeFs || P.wsRootLocal));

  // —— 按下：选中 / 起拖 / 框选 ——
  let press = null, pressGrab = false;
  let MQ = null;
  let marquee = $state(false);
  function paneDown(e) {
    if (e.button !== 0 || e.target.closest('input, textarea')) return;
    try { P.rowsEl?.focus({ preventScroll: true }); } catch {}
    P.kb = false; P.hideFocus(); P.stopScroll();
    const el = e.target.closest('.fd-it');
    pressGrab = false;
    addEventListener('pointermove', onMove, true);
    addEventListener('pointerup', onUp, true);
    addEventListener('pointercancel', onUp, true);
    if (!el || el.dataset.rel == null || !P.itemsEl?.contains(el)) return startMarquee(e);
    const rel = el.dataset.rel, was = P.selected.has(rel), mod = e.ctrlKey || e.metaKey;
    // 只有图标和名字「抓得住」；这一项里其余的地方，按住拖是框选
    pressGrab = !!e.target.closest('.fd-ic, .fd-nm');
    if (e.shiftKey) P.rangeTo(rel, mod); else if (!mod && !was) P.single(rel);
    press = { rel, el, x: e.clientX, y: e.clientY, was, mod, shift: e.shiftKey, grab: pressGrab, id: e.pointerId };
  }
  function onMove(e) {
    if (MQ) { MQ.x = e.clientX; MQ.y = e.clientY; if (!MQ.on && Math.hypot(MQ.x - MQ.x0, MQ.y - MQ.y0) > MARQ_AT) beginMarquee(); return; }
    if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_AT) return;
    const p = press;
    if (p.grab) {
      if (dragOutOn) return;                  // 原生拖出：等浏览器发 dragstart（rowDragStart）
      press = null;
      startPointerDrag(p, e);
      return;
    }
    press = null;                             // 从这一项的空白处起手：矩形从按下的那一点拉出来
    startMarquee({ clientX: p.x, clientY: p.y, ctrlKey: p.mod, metaKey: false, shiftKey: p.shift }, true);
    MQ.x = e.clientX; MQ.y = e.clientY; beginMarquee();
  }
  function unlisten() {
    removeEventListener('pointermove', onMove, true);
    removeEventListener('pointerup', onUp, true);
    removeEventListener('pointercancel', onUp, true);
  }
  function onUp() {
    unlisten();
    if (MQ) return endMarquee();
    const p = press; press = null;
    if (!p) return;
    if (p.mod && !p.shift) P.toggle(p.rel);
    else if (!p.shift && p.was && P.selected.size > 1) P.single(p.rel);
  }
  function paneDbl(e) {
    if (e.target.closest('input, textarea') || P.renaming) return;
    const el = e.target.closest('.fd-it');
    const it = el?.dataset.rel != null ? P.rowOf(el.dataset.rel) : null;
    if (it) P.openItem(it);
  }

  // —— 框选 ——
  function startMarquee(e, keepSel = false) {
    const sc = P.rowsEl; if (!sc) return;
    const add = e.ctrlKey || e.metaKey || e.shiftKey;
    if (!add && !keepSel) P.clearSel();
    MQ = { sc, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, st0: sc.scrollTop, on: false, base: add ? new Set(P.selected) : new Set(), rects: null, loop: null, last: '' };
  }
  function beginMarquee() {
    const m = MQ, sc = m.sc, box = P.marqEl;
    if (!box) return;
    m.on = true; marquee = true;
    // 行矩形只在起拖时量一次（内容坐标，滚动不影响）
    m.rects = P.itemEls().map((el) => ({ rel: el.dataset.rel, l: el.offsetLeft, t: el.offsetTop, r: el.offsetLeft + el.offsetWidth, b: el.offsetTop + el.offsetHeight }));
    const [f, tp, bt, lf, rt] = box.children;
    box.classList.add('on');
    m.loop = M.frame((dt, dtR) => {
      if (MQ !== m) return false;
      const sr = sc.getBoundingClientRect();
      // 贴着上下边：自动滚。看得见的顶边在工具栏（和表头）下面
      const edge = 26, vt = sr.top + P.topInset();
      let v = 0;
      if (m.y < vt + edge) v = -Math.min(1, (vt + edge - m.y) / 40);
      else if (m.y > sr.bottom - edge) v = Math.min(1, (m.y - (sr.bottom - edge)) / 40);
      if (v) sc.scrollTop += v * dtR * .7;
      // 两个角都换到内容坐标：滚动了，起点跟着内容走
      const ax = m.x0 - sr.left, ay = m.y0 - sr.top + m.st0, bx = M.clamp(m.x - sr.left, 0, sc.clientWidth), by = m.y - sr.top + sc.scrollTop;
      const L = Math.min(ax, bx), T = Math.min(ay, by), W = Math.max(1, Math.abs(bx - ax)), H = Math.max(1, Math.abs(by - ay));
      box.style.transform = `translate3d(${L}px, ${T}px, 0)`;
      const kx = W / 100, ky = H / 100;       // 基准是 100px 的块：1px 的块在非整数缩放屏上会被对齐到设备像素，放大后就不准了
      f.style.transform = `scale(${kx}, ${ky})`; tp.style.transform = `scaleX(${kx})`; bt.style.transform = `translateY(${H - 1}px) scaleX(${kx})`;
      lf.style.transform = `scaleY(${ky})`; rt.style.transform = `translateX(${W - 1}px) scaleY(${ky})`;
      const next = new Set(m.base);
      for (const q of m.rects) if (q.r > L && q.l < L + W && q.b > T && q.t < T + H) next.add(q.rel);
      const key = [...next].join('\n');
      if (key !== m.last) { m.last = key; P.selected = next; }
    });
  }
  function endMarquee() {
    const m = MQ; MQ = null;
    if (!m) return;
    m.loop?.stop();
    if (!m.on) return;
    marquee = false;
    P.marqEl?.classList.remove('on');        // 淡出，不是直接消失
    const picked = P.rows.filter((r) => P.selected.has(r.rel));
    P.anchorRel = picked.length ? picked[picked.length - 1].rel : '';
    P.focusAt = P.anchorRel;
  }

  // —— 指针拖放（浏览器里）——
  const dragCtx = $derived({ origin: P.nativeFs ? 'native' : 'cloud', ws: P.nativeFs ? '' : P.wsRoot || '', locationId: P.nativeFs ? P.locationId : '' });
  let liftRels = $state(new Set());           // 正被拎着的那几项（原位淡下去）；幽灵落地 / 飞回后才恢复
  let copyMode = $state(false);               // 拎着的时候按着 Ctrl：复制
  $effect(() => { if (!drag.on && liftRels.size) { liftRels = new Set(); copyMode = false; } });
  const onCtrl = (e) => { if (e.key === 'Control' || e.key === 'Meta') copyMode = e.type === 'keydown'; };
  $effect(() => {
    if (!liftRels.size) return;
    addEventListener('keydown', onCtrl, true); addEventListener('keyup', onCtrl, true);
    return () => { removeEventListener('keydown', onCtrl, true); removeEventListener('keyup', onCtrl, true); };
  });
  // 起拖那一刻把「这一份是谁、在哪个作用域」拍成快照：拖到一半人可能已经翻去别的目录
  const snapOf = (it) => ({ rel: it.rel, name: it.name, isDir: !!it.isDir, size: it.size, mtime: it.mtime });
  function startPointerDrag(p, e) {
    if (P.renaming) return;
    if (!P.selected.has(p.rel)) { if (p.mod) P.toggle(p.rel); else P.single(p.rel); }
    const rows = P.selectedRows().filter((r) => !r.busy);
    const lead = rows.find((r) => r.rel === p.rel) || rows[0];
    if (!lead) return;
    P.closeFloat();
    const ctx = dragCtx, at = P.aiScope(), items = [lead, ...rows.filter((r) => r !== lead)].map(snapOf);
    const payload = wsFilePayload({
      items, ctx,
      moveOne: (s, destRel, destCtx) => P.moveVia(ctx, s.rel, destCtx || ctx, destRel).then(() => ({ ok: true }), (err) => ({ ok: false, error: err?.body?.error || err?.message || '' })),
      materialOne: (s, direct) => P.aiMaterial(s, direct, at),
      afterMove: () => P.refresh(),
    });
    // 手里那一叠（全应用共用的拖拽层画）：每一张按拖拽层要的大小现拼图标，从自己那一行的图标位置接过去；
    // 不克隆行里的图标——它的缩略图样式挂在本页根下，出了页面根就失效。滚出视野的那几张从领头那张底下冒出来
    const size = CARD_SIZE.cursor, byRel = new Map([lead, ...rows].map((r) => [r.rel, r]));
    const icRect = (rel) => {
      const r = P.elOf(rel)?.querySelector('.fd-ic')?.getBoundingClientRect();
      return r && r.width && hitR(r, P.visRect()) ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
    };
    const cardHtml = (it) => {
      if (it.isDir) return folderIconHtml(it.name, size, { repo: !!P.metaOf(it)?.repo, empty: P.metaOf(it)?.n === 0 });
      const svg = fileIconHtml(it.name, size), url = P.thumbUrl(it);
      if (!url) return svg;
      const img = document.createElement('img');   // 地址经属性写入再取标记：不手拼引号
      img.className = 'ok now'; img.alt = ''; img.draggable = false; img.src = url;
      return `<span class="wsthb${iconShape(it.name) === 'card' ? '' : ' doc'}" style="--s:${size}px">${svg}${img.outerHTML}</span>`;
    };
    const cards = items.map((s0) => { const it = byRel.get(s0.rel) || s0; return { html: cardHtml(it), name: it.name, rect: icRect(it.rel) }; });
    const ok = beginDrag(payload, {
      x: e.clientX, y: e.clientY, pointerId: p.id, pointerType: 'mouse', sourceEl: p.el, hold: 'cursor', cards,
      // 放回去那一刻现量：拖的过程中列表可能滚过、补过位；那一行不在视野里了就原地淡掉
      srcRect: (i) => icRect(items[i]?.rel),
      onLand: (i) => { const rel = items[i]?.rel; if (liftRels.has(rel)) { const n = new Set(liftRels); n.delete(rel); liftRels = n; } },
    });
    if (!ok) return;
    liftRels = new Set(items.map((x) => x.rel));
    copyMode = !!e.ctrlKey;
  }
  // 放进 dest 作用域的 destRel 行不行：同一处文件系统，或者两边都在服务器上（跨根由服务端一次搬完）；不能放进自己或自己的子目录
  function canCopyInto(p, ctx, destRel) {
    if (!p?.items?.length || !p.moveInto) return false;
    const same = sameFs(p.ctx, ctx);
    if (!same && !(p.ctx?.origin === 'cloud' && ctx?.origin === 'cloud')) return false;
    return !same || p.items.every((it) => destRel !== it.rel && !String(destRel).startsWith(it.rel + '/'));
  }
  // 落点（给 use:dropZone）：键、提示语、接不接都现读——拎着的时候按下 / 松开 Ctrl，同一个落点要跟着从「移到」换成「复制到」
  function makeZone(baseKey, { name, rel, ctx = () => dragCtx, off = () => false }) {
    return {
      get key() { return baseKey + (copyMode ? '|c' : ''); },
      get effect() { return copyMode ? 'copy' : 'move'; },
      get disabled() { return off(); },
      label: (p) => {
        const n = p?.count || 1, nm = name();
        if (copyMode) return n > 1 ? t('复制 {n} 项到「{name}」', { n, name: nm }) : t('复制到「{name}」', { name: nm });
        return n > 1 ? t('移动 {n} 项到「{name}」', { n, name: nm }) : t('移动到「{name}」', { name: nm });
      },
      accept: (p) => (copyMode ? canCopyInto(p, ctx(), rel()) : canMoveInto(p, ctx(), rel())),
      drop: (p) => P.transfer({ rels: p.rels, src: p.ctx, dest: ctx(), destRel: rel(), copy: copyMode, name: name() }),
    };
  }
  const zoneHot = (baseKey) => drag.on && !drag.phase && (drag.overKey === baseKey || drag.overKey === baseKey + '|c');
  const notBrowse = () => !P.inBrowse;
  const hereZone = makeZone('fd-here', { name: () => (P.segs.length ? P.segs[P.segs.length - 1] : P.rootLabel), rel: () => P.path, off: notBrowse });
  const dirZones = new Map();
  const OFF = { disabled: true };
  function dirZone(it) {
    if (!it.isDir || it.linkType === 'external-link' || it.busy) return OFF;
    let z = dirZones.get(it.rel);
    if (!z) { const rel = it.rel, nm = it.name; z = makeZone('fd-dir:' + rel, { name: () => nm, rel: () => rel }); dirZones.set(rel, z); if (dirZones.size > 4000) dirZones.clear(); }
    return z;
  }
  const crumbZone = (c) => (c?.rel == null || c.cur ? OFF : makeZone('fd-crumb:' + c.rel, { name: () => c.label, rel: () => c.rel, off: notBrowse }));
  const locCtx = (loc) => ({ origin: loc.kind === 'native' ? 'native' : 'cloud', ws: loc.kind === 'cloud' ? loc.root || '' : '', locationId: loc.kind === 'native' ? loc.id : '' });
  const sideZone = (loc) => makeZone('fd-side:' + loc.id, { name: () => P.locName(loc), rel: () => '', ctx: () => locCtx(loc) });

  // —— 原生拖出（桌面壳）+ 拖回本页的内部移动 ——
  // 拖着的时候可以切去别的位置（右键顶替左键点侧栏，见 lib/dragRightTap.js），所以起拖时连「从哪个位置拎的」一起记下
  let dragFrom = null;                        // { rels, ctx }
  // 搬得过去的才算内部移动：同一个位置，或两边都在服务器上。换到了别的盘就当成从系统拖进来的文件（复制进去）
  const ownDrag = () => (dragFrom && (sameFs(dragFrom.ctx, dragCtx) || crossCloud(dragFrom.ctx, dragCtx)) ? dragFrom : null);
  function rowDragStart(e, it) {
    // 不是从图标 / 名字上起手的：那是框选，不是拖
    if (P.renaming || !dragOutOn || !pressGrab) { e.preventDefault(); return; }
    press = null;
    if (!P.selected.has(it.rel)) P.single(it.rel);
    const own = dragFrom = { rels: [...P.selected], ctx: dragCtx };
    // 换成原生 OS 拖拽：可拖进 Explorer / 微信 / Word，也可拖进聊天输入栏（零拷贝直接引用）。拖回本页时 dragFrom 仍在，
    // 内部移动分支照旧接管。Windows DoDragDrop 是模态——promise resolve＝拖拽结束，在此清态并兜底刷新（外部 Shift 移动会把源文件搬走）。
    // 云端作用域（项目目录不在 primary 位置内）同样原生拖出：服务端在本机，绝对路径就是本机路径。
    e.preventDefault();
    const rels = own.rels;
    const run = P.nativeFs ? nativeDragWorkspace(rels, P.locationId) : nativeDragPaths(rels.map((r) => joinAbs(P.wsRoot, r)));
    run.catch(() => {}).finally(() => {
      if (dragFrom === own) { dragFrom = null; P.dropOn = null; }
      P.refresh();
    });
  }
  function rowDragEnd() { dragFrom = null; P.dropOn = null; }
  function dirDropOk(destRel) {
    const own = ownDrag();
    if (!own) return false;
    return !sameFs(own.ctx, dragCtx) || own.rels.every((rel) => rel !== destRel && !destRel.startsWith(rel + '/'));
  }
  // 悬在列表上：落在某个文件夹上就是放进它，否则是当前目录
  function dragOverList(e) {
    const own = ownDrag();
    const el = e.target.closest?.('.fd-it');
    const it = el?.dataset.rel != null ? P.rowOf(el.dataset.rel) : null;
    if (it?.isDir && it.linkType !== 'external-link') {
      if (own ? dirDropOk(it.rel) : dtHasFiles(e) && P.canDropImport && P.inBrowse) {
        e.preventDefault();
        try { e.dataTransfer.dropEffect = own && !e.ctrlKey ? 'move' : 'copy'; } catch {}
        P.dropOn = it.rel;
        return;
      }
    }
    if (own) {
      if (!P.inBrowse) return;
      if (sameFs(own.ctx, dragCtx) && !own.rels.some((rel) => P.parentOf(rel) !== P.path) && !e.ctrlKey) { P.dropOn = null; return; }   // 拖回原地无意义
      e.preventDefault();
      try { e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; } catch {}
      P.dropOn = '';
    } else if (dtHasFiles(e) && P.canDropImport && P.inBrowse) {
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch {}
      P.dropOn = '';
    }
  }
  function dragLeaveList(e) { if (!e.currentTarget.contains(e.relatedTarget)) P.dropOn = null; }
  function dragOverCrumb(e, destRel) {
    if (destRel == null || destRel === P.path || !dirDropOk(destRel)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; } catch {}
    P.dropOn = 'crumb:' + destRel;
  }
  async function onDrop(e) {
    const target = P.dropOn; P.dropOn = null;
    if (target === null) return;
    e.preventDefault(); e.stopPropagation();
    const destRel = target.startsWith('crumb:') ? target.slice(6) : (target ? target : P.path);
    const own = ownDrag();
    if (own) {
      dragFrom = null;
      await P.transfer({ rels: own.rels, src: own.ctx, dest: dragCtx, destRel, copy: e.ctrlKey });
      return;
    }
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    if (!P.nativeFs) { await P.uploadFiles(files, destRel); return; }
    const paths = files.map(P.pcOk ? pcPathForFile : nativePathForFile).filter(Boolean);
    if (!paths.length) { P.toast(t('无法读取拖入的文件路径')); return; }
    P.busyLabel = t('正在导入…');
    try {
      const r = await nativeWorkspaceImportPaths(destRel, paths, P.locationId);
      const n = r.items?.length || 0, f = r.errors?.length || 0;
      P.toast(n ? (f ? t('已导入 {n} 项，{f} 项失败', { n, f }) : t('已导入 {n} 项', { n })) : (r.errors?.[0] ? tr(r.errors[0]) : t('导入失败')));
    } catch (err) { P.toast(t('导入失败：{reason}', { reason: tr(err.message || '') })); }
    P.busyLabel = '';
    await P.refresh();
  }
  // 从系统拖文件进来时那行提示：放到哪儿
  const dropTag = $derived.by(() => {
    const d = P.dropOn;
    if (d == null) return '';
    const name = d === '' ? (P.segs.length ? P.segs[P.segs.length - 1] : P.rootLabel) : d.startsWith('crumb:') ? (d.slice(6).split('/').pop() || P.rootLabel) : d.split('/').pop();
    return t('放入「{name}」', { name });
  });

  $effect(() => () => { unlisten(); MQ?.loop?.stop(); MQ = null; press = null; });

  return {
    get crumbZone() { return crumbZone; },
    get dirZone() { return dirZone; },
    get dragLeaveList() { return dragLeaveList; },
    get dragOutOn() { return dragOutOn; },
    get dragOverCrumb() { return dragOverCrumb; },
    get dragOverList() { return dragOverList; },
    get dropTag() { return dropTag; },
    get hereZone() { return hereZone; },
    get liftRels() { return liftRels; },
    get marquee() { return marquee; },
    get onDrop() { return onDrop; },
    get paneDbl() { return paneDbl; },
    get paneDown() { return paneDown; },
    get rowDragEnd() { return rowDragEnd; },
    get rowDragStart() { return rowDragStart; },
    get sideZone() { return sideZone; },
    get zoneHot() { return zoneHot; },
  };
}
