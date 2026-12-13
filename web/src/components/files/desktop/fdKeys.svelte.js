// 工作空间 · 桌面版（FilesDesktop）的全局键盘（Explorer 式快捷键、键入定位）与排序的切换。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { ui } from '../../../lib/state.svelte.js';
import { preview } from '../../../lib/preview.svelte.js';

export function createFdKeys(P) {
  // —— 全局键盘 ——
  // 内嵌态不能吃整窗的键盘：工作台侧栏旁边就是 Claude 会话，用户在那儿按 Delete/F2
  // 不该动文件。所以只有焦点真的落在本面板内时才接管（点一下列表即获得焦点）。
  const kbdMine = () => (P.picker ? !!P.rootEl : P.embedded ? !!P.rootEl && P.rootEl.contains(document.activeElement) : ui.screen === 'files');
  function onKey(e) {
    if (preview.open) return;                       // 沉浸查看器优先
    if (!kbdMine()) return;
    const inField = e.target.closest?.('input, textarea, [contenteditable]');
    const k = e.key;
    if (k === 'Escape') {
      if (P.createPickDlg) { if (!P.createPickDlg.busy) P.createPickDlg = null; return; }
      if (P.menu?.open) { P.closeMenu(true); return; }
      if (P.drop?.open) { P.closeDrop(); return; }
      if (P.ai.item) { P.ai.close(); return; }
      if (P.shareDlg) { if (!P.shareDlg.busy) P.shareDlg = null; return; }
      if (P.zipDlg) { if (!P.zipDlg.busy) P.zipDlg = null; return; }
      if (P.infoDlg) { P.infoDlg = null; return; }
      if (P.renaming) { P.renaming = null; return; }
      if (P.ql) { P.closeQuick(); return; }
      if (inField && inField === P.searchEl) { P.closeSearch(); return; }
      if (P.query || P.searchOpen) { P.closeSearch(); return; }
      P.hideNote(); P.hideFocus(); P.kb = false;
      if (P.selected.size) { P.clearSel(); return; }
      if (P.picker) P.onClosePicker?.();
      return;
    }
    // 菜单开着、焦点却不在菜单里（极少见：被别的脚本挪走）：方向键把焦点送回菜单，其余键不动列表
    if (P.menu?.open || P.drop?.open) {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        const its = P.rootEl?.querySelectorAll('.fd-menu.live .fd-mi:not(:disabled)') || [];
        try { its[k === 'ArrowDown' ? 0 : its.length - 1]?.focus({ preventScroll: true }); } catch {}
      }
      return;
    }
    if (inField || P.anyDialog) return;
    const ctrl = e.ctrlKey || e.metaKey, alt = e.altKey;
    // 空格：快速查看，再按收回去（键入定位途中的空格仍算名字的一部分）
    if (k === ' ' && !ctrl && !alt && !P.typing()) {
      e.preventDefault();
      if (e.repeat) return;
      if (P.ql) P.closeQuick(); else P.quickLookSel();
      return;
    }
    // 快速查看开着：方向键换一个，回车进真正的查看器，别的键不动
    if (P.ql) {
      if (k === 'Enter') { e.preventDefault(); const it = P.ql.item; P.closeQuick(); P.openItem(it); return; }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(k)) return;
    }
    // 图标大小：焦点在列表区时 Ctrl+= / Ctrl+− 一路变（列表 ⇄ 最小图标 ⇄ … ⇄ 最大），拦掉浏览器缩放
    if (ctrl && !alt && P.rowsEl?.contains(document.activeElement)
      && (k === '=' || k === '+' || k === '-' || k === '_' || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract')) {
      e.preventDefault();
      P.stepIconSize(k === '-' || k === '_' || e.code === 'NumpadSubtract' ? -1 : 1);
      return;
    }
    if (ctrl) {
      if (k === 'Enter' && P.picker) { e.preventDefault(); P.confirmPick?.(); return; }
      const c = k.toLowerCase();
      if (c === 'a') { e.preventDefault(); P.selectAll(); return; }
      if (c === 'c') { e.preventDefault(); P.setClipboard('copy'); return; }
      if (c === 'x') { e.preventDefault(); P.setClipboard('cut'); return; }
      if (c === 'v') { e.preventDefault(); P.doPaste(); return; }
      if (c === 'f') { e.preventDefault(); P.openSearch(); return; }
      if (c === 'h') { e.preventDefault(); if (P.hidSwitch) P.toggleHidden(); return; }
      if (c === 'n' && e.shiftKey) { e.preventDefault(); P.newFolder(); return; }
      if (c === 'l') { e.preventDefault(); P.startAddr(); return; }
    }
    if (alt) {
      if (k.toLowerCase() === 'd') { e.preventDefault(); P.startAddr(); return; }
      if (k === 'ArrowUp') { e.preventDefault(); if (P.canUp) { P.kbNav = true; P.goUp(); } return; }
      if (k === 'ArrowLeft') { e.preventDefault(); P.kbNav = true; P.goBack(); return; }
      if (k === 'ArrowRight') { e.preventDefault(); P.goFwd(); return; }
      if (!ctrl && e.code === 'KeyP') { e.preventDefault(); if (P.peekFits) P.togglePeek(); return; }
      return;
    }
    if (k === 'F5') { e.preventDefault(); P.userRefresh(); return; }
    if (k === 'F2') { e.preventDefault(); const it = P.selectedRows()[0]; if (it && P.selected.size === 1) P.startRename(it); return; }
    if (k === 'Delete') { e.preventDefault(); P.doTrash(); return; }
    if (k === 'Backspace') { e.preventDefault(); if (P.canUp) { P.kbNav = true; P.goUp(); } return; }
    if (k === 'Enter') { e.preventDefault(); const it = P.rowOf(P.focusAt) || P.selectedRows()[0]; if (it) P.openItem(it); return; }
    const grid = P.view === 'grid';
    let moved = null;
    switch (k) {
      case 'ArrowDown': e.preventDefault(); moved = P.moveFocus(0, 1, e); break;
      case 'ArrowUp': e.preventDefault(); moved = P.moveFocus(0, -1, e); break;
      // 列表里左右不管事；快速查看开着时左右也是上一个 / 下一个
      case 'ArrowRight': e.preventDefault(); moved = grid && !P.ql ? P.moveFocus(1, 0, e) : P.ql ? P.moveFocus(grid ? 1 : 0, grid ? 0 : 1, e) : null; break;
      case 'ArrowLeft': e.preventDefault(); moved = grid && !P.ql ? P.moveFocus(-1, 0, e) : P.ql ? P.moveFocus(grid ? -1 : 0, grid ? 0 : -1, e) : null; break;
      case 'Home': e.preventDefault(); moved = P.moveFocus(0, -99, e); break;
      case 'End': e.preventDefault(); moved = P.moveFocus(0, 99, e); break;
      case 'PageDown': e.preventDefault(); moved = P.moveFocus(0, 9, e); break;
      case 'PageUp': e.preventDefault(); moved = P.moveFocus(0, -9, e); break;
      default:
        // 键入定位（Explorer 式首字母跳转）
        if (k.length === 1 && !ctrl && !alt) { e.preventDefault(); P.typeAhead(k); }
        return;
    }
    if (moved && P.ql) P.swapQuick(P.rowOf(moved));
  }

  // dir 不给：点同一列是反过来，换一列按那一列习惯的方向起（时间、大小先看新的 / 大的）
  function setSort(key, dir) {
    const recent = P.mode === 'recent' && !P.searching;
    const cur = recent ? P.recentSort : { key: P.sortKey, dir: P.sortDir };
    const next = { key, dir: dir ?? (cur.key === key ? -cur.dir : key === 'mtime' || key === 'size' ? -1 : 1) };
    if (recent) { P.recentSort = next; return; }
    P.sortKey = next.key; P.sortDir = next.dir;
    P.savePrefs();
  }

  return {
    get onKey() { return onKey; },
    get setSort() { return setSort; },
  };
}
