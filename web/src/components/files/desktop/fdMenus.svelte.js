// 工作空间 · 桌面版（FilesDesktop）的菜单：右键菜单（从光标那一点长出来）与工具栏上的下拉（从按钮长出来）共用一份状态与条目格式；
// 关闭还焦点、在别处再右键时重放；条目、空白处、位置三套右键菜单，以及排序 / 新建 / 位置 / 路径「…」四个下拉的条目。
// 菜单的底是 ios27/MorphMenu 的实时玻璃，内容是 FdMenu.svelte。条目：{ label, icon（fdLook 的线稿名）| iconHtml, hint, checked, danger, bold, disabled, act } | { sep } | { cap }。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { tick } from 'svelte';
import { me, pluginOn } from '../../../lib/state.svelte.js';
import { hasNativeFileClipboard, nativeWorkspaceReveal } from '../../../lib/nativeDesktop.js';
import { t, tc } from '../../../lib/i18n.js';
import { kindOf as fkKind } from '../../../lib/fileKinds.js';
import { kindOf } from '../../../lib/files/common.js';
import { fdPluginOpenEntries } from './fdPluginOpen.js';
import { ctxFrame, folderIconHtml, locIconHtml } from './fdLook.js';
import { glassOf } from './fdGlass.js';

export function createFdMenus(P) {
  // menu：右键菜单 { open, entries, point（视口坐标，交给 MorphMenu）, frame（定位框，根节点局部坐标）, w, ret }
  // drop：按钮下拉 { open, key, anchor, entries, w }。关的时候只把 open 置假：条目留着，收起动画里还要画
  let menu = $state(null);
  let drop = $state(null);
  // 下拉把工具栏上旁边的玻璃件融进液滴的那一段（MorphMenu 的 onfuse，按菜单计数）：根节点挂 .fusing，那排玻璃件抬到菜单之上
  let fuseN = $state(0);
  const onFuse = (on) => { fuseN = Math.max(0, fuseN + (on ? 1 : -1)); };

  // 菜单多宽、多高：按文字量（MorphMenu 的自定义内容要先知道宽；高只用来决定往下开还是往上开）
  let measCtx = null;
  function textW(s, font) {
    if (!measCtx) { try { measCtx = document.createElement('canvas').getContext('2d'); } catch { return String(s).length * 8; } }
    measCtx.font = font;
    return measCtx.measureText(String(s)).width;
  }
  function menuSize(entries) {
    const fam = (P.rootEl && getComputedStyle(P.rootEl).fontFamily) || 'sans-serif';
    const hasIc = entries.some((x) => x.icon || x.iconHtml);
    let w = 0, h = 12;
    for (const x of entries) {
      if (x.sep) { h += 10.5; continue; }
      if (x.cap) { h += 25; w = Math.max(w, 18 + textW(x.cap, `400 11.5px ${fam}`)); continue; }
      h += 30;
      // 快捷键那一截是等宽字：按字数估
      w = Math.max(w, (hasIc ? 33 : 12) + textW(x.label, `${x.bold ? 600 : 400} 13px ${fam}`) + 10 + (x.hint ? 18 + x.hint.length * 6.9 : x.checked ? 34 : 0));
    }
    return { w: Math.round(Math.max(196, Math.min(360, w + 20))), h: Math.round(h) };
  }
  // 焦点移到第一个可用项：↑↓ 直接能选。菜单刚开的头几帧内容还没显形（不可聚焦），逐帧试到聚上为止
  function focusFirst() {
    // 菜单刚长出来的头几帧，内容会在「可聚焦」与「藏着」之间来回一次（头一回开还要等玻璃备好，更久）：
    // 聚上了也再盯一小会儿，被收回去就再聚；菜单关了就停
    const t0 = performance.now();
    const go = () => {
      if (!menu?.open && !drop?.open) return;
      const el = P.rootEl?.querySelector('.fd-menu.live .fd-mi:not(:disabled)');
      const inside = !!el?.closest('.fd-menu').contains(document.activeElement);
      if (el && !inside) try { el.focus({ preventScroll: true }); } catch {}
      const dt = performance.now() - t0;
      if (dt < (inside ? 420 : 1500)) requestAnimationFrame(go);
    };
    tick().then(go);
  }

  // —— 右键菜单 ——
  function popupMenu(e, entries) {
    e.preventDefault(); e.stopPropagation();
    if (!entries.length || !P.rootEl) return;
    // 坐标换算到根节点：内嵌进工作台侧栏时外面那层带 transform，fixed 的包含块不是视口
    const box = P.rootEl.getBoundingClientRect();
    const { w, h } = menuSize(entries);
    const cx = e.clientX - box.left, cy = e.clientY - box.top;
    // 定位框：MorphMenu 的按压点形态会把菜单夹进它所在的容器。给它一个贴着光标的容器，菜单的左上角（放不下就右上角）就正落在光标上，
    // 展开也就是从光标那一点长出来
    const frame = ctxFrame(cx, w, box.width);
    const below = cy + h <= box.height - 12;
    // 记下打开前的焦点（通常是右键的那一行），关菜单时还回去
    const a = document.activeElement;
    const ret = a?.closest?.('.fd-menu') ? menu?.ret : a;
    closeDrop();
    menu = { open: true, entries, point: { x: e.clientX, y: e.clientY + (below ? -14 : 14) }, frame, w, ret };
    focusFirst();
  }
  function closeMenu(restore = false) {
    if (!menu?.open) return;
    const ret = menu.ret;
    menu.open = false;
    if (!restore) return;
    const el = ret?.isConnected && ret !== document.body ? ret : P.rowsEl;
    try { el?.focus({ preventScroll: true }); } catch {}
  }
  // 菜单开着（或正在收）时在别处再右键：在落点下面的元素上重放一次 contextmenu——落在行上就在那一行弹、
  // 落在空白处弹空白菜单、落在路径条上弹地址菜单（资源管理器同款）
  function reMenu(e) {
    // 挡板：MorphMenu 的，以及工具栏下拉从胶囊里倒出来那一种（fdLiquid）的
    if (!e.target.closest?.('.mm-barrier, .fd-pour-barrier')) return;
    e.preventDefault(); e.stopPropagation();
    const x = e.clientX, y = e.clientY;
    closeMenu(); closeDrop();
    const hit = document.elementsFromPoint(x, y).find((el) => !el.closest('.mm, .fd-pour-barrier') && P.rootEl?.contains(el));
    if (hit) hit.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, buttons: 2 }));
  }
  function runEntry(entry) {
    if (!entry || entry.disabled) return;
    if (menu?.open) closeMenu(true);
    closeDrop();
    entry.act?.();
  }

  // —— 按钮下拉 ——
  function openDrop(key, anchor, entries) {
    if (drop?.open && drop.key === key) { closeDrop(); return; }
    // 菜单从按钮所在的那块玻璃长出来：胶囊里的排序、新建是整枚胶囊（玻璃是胶囊，不是里面那颗钮）
    const btn = anchor;
    anchor = glassOf(anchor);
    if (!anchor || !entries.length) return;
    closeMenu();
    // pour：这块玻璃由液态皮肤画着（fdLiquid）——菜单从胶囊里倒出来；否则（路径条的「…」、没有 WebGL2）照旧是 MorphMenu
    drop = { open: true, key, anchor, btn, entries, w: menuSize(entries).w, pour: !!P.canPour?.(anchor) };
    focusFirst();
  }
  function closeDrop() { if (drop?.open) drop.open = false; }

  const SORTS = () => [['name', t('名称')], ['mtime', t('修改时间')], ['type', t('类型')], ['size', t('大小')]];
  function sortEntries() {
    const s = P.effSort;
    return [
      ...SORTS().map(([k, label]) => ({ label, checked: s.key === k, act: () => { if (s.key !== k) P.setSort(k); } })),
      { sep: true },
      { label: t('升序'), checked: s.dir === 1, act: () => P.setSort(s.key, 1) },
      { label: t('降序'), checked: s.dir === -1, act: () => P.setSort(s.key, -1) },
    ];
  }
  function addEntries(withSort = false) {
    const off = !P.inBrowse;
    const out = [
      { label: t('新建文件夹'), icon: 'folderAdd', hint: 'Ctrl+Shift+N', disabled: off, act: P.newFolder },
      ...(P.picker ? [{ label: t('新建并选定…'), icon: 'folderCheck', disabled: off, act: P.openCreatePick }] : []),
      { label: t('新建 Markdown 文件'), icon: 'fileAdd', disabled: off, act: P.newMarkdown },
      { sep: true },
      { label: P.nativeFs ? t('导入文件…') : t('上传文件…'), icon: 'upload', disabled: off, act: () => P.importFiles(false) },
      { label: P.nativeFs ? t('导入文件夹…') : t('上传文件夹…'), icon: 'folderUp', disabled: off, act: () => P.importFiles(true) },
    ];
    if (P.nativeFs) out.push({ sep: true }, { label: t('添加电脑位置…'), icon: 'plus', act: P.addLocation });
    if (withSort) out.push({ sep: true }, { cap: t('排序') }, ...sortEntries());
    return out;
  }
  function locEntries() {
    const out = [];
    if (P.homeAbs) out.push({ label: P.homeLabel, iconHtml: locIconHtml({ id: 'session' }, 16), checked: P.atHome, act: P.goHomeDir });
    if (P.canRecent) out.push({ label: t('最近'), icon: 'clock', checked: P.mode === 'recent' && !P.searching, act: P.openRecent });
    if (out.length) out.push({ sep: true });
    if (P.pcOk) out.push({ cap: t('服务器') });
    for (const loc of P.srvSide) out.push({ label: P.locName(loc), iconHtml: locIconHtml(loc, 16), checked: P.locOn(loc), act: () => P.selectLocation(loc.id) });
    if (P.pcOk) {
      out.push({ sep: true }, { cap: t('这台电脑') });
      for (const loc of P.pcSide) out.push({ label: P.locName(loc), iconHtml: locIconHtml(loc, 16), checked: P.locOn(loc), act: () => P.selectLocation(loc.id) });
    }
    if (P.nativeAny) out.push({ sep: true }, { label: P.pcOk ? t('添加这台电脑上的文件夹…') : t('添加位置…'), icon: 'plus', act: P.addLocation });
    return out;
  }
  const moreEntries = () => P.crumbHidden.map((c) => ({ label: c.label, iconHtml: folderIconHtml(c.label, 16), act: () => P.gotoCrumb(c) }));

  function openItemMenu(e, it) {
    if (P.renaming) P.commitRename();
    if (!P.selected.has(it.rel)) P.single(it.rel);
    const multi = P.selected.size > 1;
    const k = kindOf(it.name);
    const previewable = it.isDir || fkKind(it.name) !== 'other';
    const entries = [];
    if (!multi) {
      if (P.picker && it.isDir) {
        entries.push({ label: P.ctaVerb || t('选为工作空间'), icon: 'folderCheck', hint: 'Ctrl+Enter', bold: true, act: () => P.pickDir(it) });
        entries.push({ sep: true });
      }
      // 不可预览类型（zip/exe/未知）不出「预览」——它们的打开动作就是下面的默认应用/定位。
      if (previewable) entries.push({ label: it.isDir ? t('打开') : t('预览'), icon: it.isDir ? 'folderLn' : 'external', hint: 'Enter', act: () => P.openItem(it), bold: !(P.picker && it.isDir) });
      if (!it.isDir) entries.push({ label: t('快速查看'), icon: 'eye', hint: t('空格'), act: () => P.openQuick(it) });
      if (P.nativeFs && !it.isDir) {
        entries.push({ label: t('用默认应用打开'), icon: 'external', act: () => P.doOpen(it) });
        entries.push({ label: t('打开方式…'), icon: 'openWith', act: () => P.doOpenWith(it) });
      }
      if (P.nativeFs) entries.push({ label: t('在文件资源管理器中显示'), icon: 'reveal', act: () => P.doReveal(it) });
      if (!P.picker) entries.push(...fdPluginOpenEntries(P, it));
      entries.push({ sep: true });
      if (!P.picker && (P.serverOps || P.pcFs)) {
        entries.push({ label: t('发送给 AI…'), icon: 'sendAi', act: () => P.ai.open(it) });
        if (P.serverOps && pluginOn('share')) entries.push({ label: t('分享链接…'), icon: 'link', act: () => P.openShare(it) });
        if (P.serverOps && !it.isDir && k === 'zip') entries.push({ label: t('解压到当前文件夹'), icon: 'unzip', act: () => P.doExtract(it) });
        entries.push({ sep: true });
      } else if (P.picker && P.serverOps && !it.isDir && k === 'zip') {
        entries.push({ label: t('解压到当前文件夹'), icon: 'unzip', act: () => P.doExtract(it) });
      }
      if (P.picker && P.absOk) entries.push({ label: t('复制路径'), icon: 'link', act: () => P.copyText(P.absOfItem(it), t('已复制路径')) });
      if (!it.isDir && !P.picker) entries.push(P.nativeFs ? { label: t('另存为…'), icon: 'download', act: () => P.doSaveAs(it) } : { label: t('下载到本地'), icon: 'download', act: () => P.doDownload(it) });
    }
    // 多选同样能压（一起打进一个存档）；搜索结果跨目录，服务端只收同一文件夹里的项，搜索态不出
    if (P.canCompress && P.inBrowse) entries.push({ label: multi ? t('压缩 {n} 项…', { n: P.selected.size }) : t('压缩…'), icon: 'zip', act: P.doCompress });
    entries.push({ label: t('剪切'), icon: 'cut', hint: 'Ctrl+X', act: () => P.setClipboard('cut') });
    entries.push({ label: t('复制'), icon: 'copy', hint: 'Ctrl+C', act: () => P.setClipboard('copy') });
    if (!multi && P.picker && !P.nativeFs && P.inBrowse) {
      entries.push({ label: t('创建副本'), icon: 'copy', act: () => P.duplicateItem(it) });
    }
    if (!multi) {
      entries.push({ label: t('重命名'), icon: 'rename', hint: 'F2', act: () => P.startRename(it) });
      entries.push({ label: tc('explorer', '简介'), icon: 'info', act: () => P.showInfo(it) });
    }
    entries.push({ sep: true });
    const n = P.selected.size;
    const delLabel = P.nativeFs
      ? (multi ? t('移到回收站（{n} 项）', { n }) : t('移到回收站'))
      : (multi ? t('删除（{n} 项）', { n }) : t('删除'));
    entries.push({ label: delLabel, icon: 'trash', hint: 'Del', act: () => P.doTrash(), danger: true });
    popupMenu(e, entries);
  }
  function openBlankMenu(e) {
    if (e.target.closest('.fd-it, input')) return;
    const entries = [];
    if (P.inBrowse) {
      entries.push({ label: t('新建文件夹'), icon: 'folderAdd', hint: 'Ctrl+Shift+N', act: P.newFolder });
      if (P.picker) entries.push({ label: t('新建并选定…'), icon: 'folderCheck', act: P.openCreatePick });
      entries.push({ label: t('新建 Markdown 文件'), icon: 'fileAdd', act: P.newMarkdown });
      entries.push({ label: P.nativeFs ? t('导入文件…') : t('上传文件…'), icon: 'upload', act: () => P.importFiles(false) });
      entries.push({ label: P.nativeFs ? t('导入文件夹…') : t('上传文件夹…'), icon: 'folderUp', act: () => P.importFiles(true) });
      entries.push({ label: t('粘贴'), icon: 'paste', hint: 'Ctrl+V', act: P.doPaste, disabled: !P.canPaste && !(P.nativeFs && hasNativeFileClipboard()) });
      entries.push({ sep: true });
    }
    entries.push({ label: t('全选'), icon: 'select', hint: 'Ctrl+A', act: P.selectAll });
    if (P.hidSwitch) entries.push({ label: t('显示隐藏项'), icon: 'eye', hint: 'Ctrl+H', checked: P.showHidden, act: P.toggleHidden });
    entries.push({ label: t('刷新'), icon: 'refresh', hint: 'F5', act: P.userRefresh });
    popupMenu(e, entries);
  }
  function openLocMenu(e, loc) {
    const entries = [];
    if (loc.kind === 'native') entries.push({ label: t('在文件资源管理器中显示'), icon: 'reveal', act: () => nativeWorkspaceReveal('', loc.id).catch(() => {}) });
    if (loc.abs && (P.nativeOk || loc.pc || me.kind === 'admin')) entries.push({ label: t('复制地址'), icon: 'copy', act: () => P.copyText(loc.abs, t('已复制路径')) });
    if (loc.removable) entries.push({ label: t('移除位置'), icon: 'trash', act: () => P.removeLocation(loc), danger: true });
    if (!entries.length) { e.preventDefault(); return; }
    popupMenu(e, entries);
  }
  function itemCtx(e) {
    if (e.target.closest('input')) return;
    P.kb = false;   // 鼠标点出来的菜单：键盘焦点框收起
    const el = e.target.closest('.fd-it');
    const it = el?.dataset.rel != null ? P.rowOf(el.dataset.rel) : null;
    if (it) openItemMenu(e, it); else openBlankMenu(e);
  }

  return {
    get addEntries() { return addEntries; },
    get closeDrop() { return closeDrop; },
    get closeMenu() { return closeMenu; },
    get drop() { return drop; },
    get fuseN() { return fuseN; },
    get itemCtx() { return itemCtx; },
    get locEntries() { return locEntries; },
    get menu() { return menu; },
    get moreEntries() { return moreEntries; },
    get openDrop() { return openDrop; },
    get onFuse() { return onFuse; },
    get openLocMenu() { return openLocMenu; },
    get popupMenu() { return popupMenu; },
    get reMenu() { return reMenu; },
    get runEntry() { return runEntry; },
    get sortEntries() { return sortEntries; },
  };
}
