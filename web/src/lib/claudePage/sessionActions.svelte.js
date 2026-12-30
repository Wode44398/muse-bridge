// Claude 页·会话与项目的操作：归档 / 取消归档、搜索、行尾 ⋮ 菜单、收藏、重命名、删除。

import { api } from '../api.js';
import { uiAlert, uiConfirm } from '../dialogs.js';
import { ui, session } from '../state.svelte.js';
import { untrack } from 'svelte';
import { newConversation } from '../chat.svelte.js';
import { isStarred, toggleStar, titleFor, renameSession, forgetSession } from '../library.svelte.js';
import { cacheSessions, removeCachedMessages } from '../cache.js';
import { pointer } from '../layout.svelte.js';
import { t, tr } from '../i18n.js';
import { arch, setArchivedIds, archiveProject, closeArchivedView, dropArchivedRow, markArchivedSeen } from '../sessionArchive.svelte.js';
import { pushBackLayer } from '../nav.js';
import { descendantsOf } from '../sessionArchiveView.js';
import { reportUi } from '../uiReport.js';
import { runPluginUi, pluginUi, workspaceMenuItems } from '../pluginUi.svelte.js';   // 插件的会话动作（ctx.ui.sessionAction）；估菜单有几行
import { isNewChatKey } from '../quickChat.js';
import { palette, openPalette } from '../palette.svelte.js';
import { inGroup } from '../collab/pages.svelte.js';
import { canAct } from '../collab/groupActs.svelte.js';
import { removeFromTree } from '../collab/api.js';
import { peerFamily, reloadPeerFamily } from '../sessionFamily.svelte.js';
import { removePeer } from './sessionTree/removePeer.js';
import { spaceSwitch, runSpaceSwitch } from '../collab/spaceSwitch.svelte.js';   // 项目菜单里的「设为 / 取消协作空间」（四个分页共用的判断）

/** @param {any} pc 页面上下文：各区段经它互相取用（getter / setter，见 ClaudePage.svelte） */
export function createSessionActions(pc) {
  // —— 归档 / 取消归档（2026-10-20，对齐官方 Claude Desktop 的 Archive）——
  // 归档 = 从侧栏收起（不停会话、不删转录、不动 worktree）；在工作 / 在等回答的不归档。
  // 有子会话时问一句：只归档这一条（子会话移到顶层：不再缩进挂在它下面，它以后取消归档也不挂回来）
  // 还是一家子全部归档（官方同款二选一）。
  // 已归档的会话在侧栏底部「已归档」里找，能取消归档；取消过归档的以后不再被自动归档（服务端记着）。
  let archAsk = $state(null);       // { id, title, kids:[id], working }
  const focusBtn = (el) => { requestAnimationFrame(() => el.focus()); };   // 默认焦点在「仅归档此会话」（官方同款）
  // 弹窗开着：系统返回键 / Esc 先关它（不然返回键被下层抽屉吃掉、弹窗还盖在正文上）
  $effect(() => {
    if (!archAsk) return;
    const offBack = pushBackLayer(() => { archAsk = null; });
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); archAsk = null; } };
    window.addEventListener('keydown', onKey, true);
    return () => { offBack(); window.removeEventListener('keydown', onKey, true); };
  });
  function doArchive(s) {
    closeMenu();
    if (!s) return;
    const kids = descendantsOf(pc.sessions, s.id).filter((k) => !arch.hidden[k.id]);
    if (kids.length) { archAsk = { id: s.id, title: titleFor(s.id, s.title) || '', kids: kids.map((k) => k.id), working: kids.filter((k) => k.thinking || k.pending).length }; return; }
    runArchive([s.id]);
  }
  async function runArchive(ids, opts) {
    archAsk = null;
    pc.older = pc.older.filter((s) => !ids.includes(s.id));
    try {
      const r = await setArchivedIds(ids, true, opts);
      if (r.skipped.length && r.skipped.length === ids.length) uiAlert(t('无法归档运行中的会话'));
    } catch (e) { libFail(t('归档失败，请重试'))(e); }
  }
  // 项目 ⋮「归档全部会话」（官方 Archive all sessions in "{group}"?）：收藏的不动、在工作的跳过；列表随 archive 事件重拉
  async function doArchiveProject(p) {
    closeMenu();
    if (!p) return;
    const ok = await uiConfirm(t('归档「{name}」中的全部会话？', { name: tr(p.name || '') }), {
      detail: t('已收藏与运行中的会话不受影响。已归档的会话可在侧栏底部的「已归档」中找回。'), okLabel: t('全部归档'),
    });
    if (!ok) return;
    try {
      const r = await archiveProject(p.id);
      pc.dropRows((s) => s.projectId === p.id && !isStarred(s.id) && !s.thinking && !s.pending); delete pc.pager[p.id];
      if (!r.count && r.skipped.length) uiAlert(t('无法归档运行中的会话'));
    } catch (e) { libFail(t('归档失败，请重试'))(e); }
  }
  async function doUnarchive(id) {
    closeMenu();
    try { await setArchivedIds([id], false); } catch (e) { libFail(t('无法取消归档，请重试'))(e); }
  }
  // 已归档视图里点一条 = 打开它看（输入框上方有「此会话已归档」横条）
  function openArchived(s) { markArchivedSeen(s.id); pc.pickSession(s); }
  const projName = (id) => tr(pc.projects.find((p) => p.id === id)?.name || '');
  // 已归档视图在常驻侧栏里看得见时：系统返回先回到会话列表。窄屏抽屉里的那一份由抽屉那一层管（ClaudePage）
  $effect(() => { if (arch.view && pc.pinned) return pushBackLayer(closeArchivedView, { name: 'archived' }); });

  // 开着的会话报给服务端（视图上报 /api/ui/state 的 claudeOpen）：自动归档跳过有人正开着的会话（官方 on_screen）
  $effect(() => {
    if (!pc.who) return;
    const open = ui.screen === 'claude' ? [session.id, pc.splitOn ? pc.paneId : null].filter(Boolean) : [];
    untrack(() => reportUi({ claudeOpen: open }));
  });

  // —— 搜索会话（侧栏「搜索」）：全站的命令面板，一呼出就落在会话范围（Ctrl+K 由面板自己听，见 components/palette/PaletteHost）——
  function openSearch() { openPalette({ scope: 'ses', agent: 'claude' }); }
  const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
  function onSearchKey(e) {
    // defaultPrevented：工作台里的编辑器（md 编辑器 Ctrl+K 插链接）已经接住了，不抢
    if (e.defaultPrevented || ui.screen !== 'claude' || ui.settingsOpen || !pc.who) return;
    // 新对话（官方同款）：网页 Ctrl/⌘+Shift+O；桌面壳另认 Ctrl/⌘+N（lib/quickChat.js 的 isNewChatKey）
    if (isNewChatKey(e, { desktop: pc.IS_DESKTOP_SHELL })) {
      e.preventDefault();
      palette.close();
      pc.newChat();
    }
  }

  // 行尾 ⋮ 菜单：会话（收藏/重命名/删除）与项目（重命名/删除）共用一套。
  // menuFor = { kind: 'session'|'archived'|'project'|'peer', id }（peer：挂在父会话下面的别家子会话，只有「移出会话树」）。
  let menuFor = $state(null);
  let menuPos = $state({ top: null, bottom: null, right: 0, max: 292 });
  let delConfirm = $state(false);
  // 菜单从哪长出来、关了焦点还给谁（lib/menuMotion.js 在进场那一刻来取，不需要响应式）
  let menuAt = null, menuTrigger = null;
  // 这份菜单大概多高：决定往下开还是往上开。只按行数估（行高同 app.css 的 --mm-row-h），宁可估高一点
  function menuHeight(kind, id) {
    let rows = 4, extra = 0;
    if (kind === 'archived') rows = 2;
    else if (kind === 'peer') rows = 1;
    else if (kind === 'project') {
      const p = pc.projects.find((x) => x.id === id);
      extra = p?.path ? workspaceMenuItems('claude', { path: p.path }).length : 0;
      rows = 3 + (projectSwitch(p) ? 1 : 0);
    } else extra = (pc.findSession(id)?.background ? 1 : 0) + pluginUi.sessionActions.length + (canAct() && (inGroup('claude', id) || pc.spaceOfProject.get(pc.findSession(id)?.projectId)) ? 2 : 0);   // 协作空间里的多一两项工作组操作
    return Math.min(292, (rows + extra) * (pointer.fine ? 32 : 40) + 10 + (extra ? 18 : 0));
  }
  function openMenu(e, kind, id) {
    e.stopPropagation?.();
    // 右键（鼠标）/ 触屏原地长按松手（传进来的只有 clientX/Y、没有按钮）：菜单开在指针处，再右键别处直接换过去；
    // ⋮ 照旧锚在按钮下沿、再点一下收起
    const ctx = e.type === 'contextmenu';
    if (ctx) e.preventDefault();
    const atPt = ctx || !e.currentTarget;
    if (!atPt && menuFor && menuFor.kind === kind && menuFor.id === id) { closeMenu(); return; }
    const r = atPt ? { top: e.clientY, bottom: e.clientY, right: Math.min(e.clientX + 176, window.innerWidth - 8) } : e.currentTarget.getBoundingClientRect();
    // 下方放不下整份菜单、上方又更宽裕，就锚到按钮上方（bottom 定位，向上生长）；哪边都放不下时按那一边的余量收矮、菜单里自己滚
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
    const up = menuHeight(kind, id) > below && above > below;
    const max = Math.max(120, Math.min(292, up ? above : below));
    menuPos = up
      ? { top: null, bottom: window.innerHeight - r.top + 4, right: window.innerWidth - r.right, max }
      : { top: r.bottom + 4, bottom: null, right: window.innerWidth - r.right, max };
    // 长出来的那一角：⋮ 就是按钮本身，右键 / 长按是指针那一点。焦点：⋮ 还给按钮，右键还给这一行（键盘能接着走）
    menuAt = atPt ? { left: e.clientX, top: e.clientY, width: 0, height: 0 } : e.currentTarget;
    menuTrigger = atPt ? (e.currentTarget?.querySelector?.('.d-recent') || null) : e.currentTarget;
    menuFor = { kind, id }; delConfirm = false;
  }
  // Esc 关闭、方向键、还焦点都在菜单节点的 use:menuNav 里（它调这里）；「确认删除」的二段态跟着复位
  function closeMenu() { menuFor = null; delConfirm = false; }
  // 系统返回先收行菜单（它盖在抽屉上面；不占这一层的话返回先把底下的抽屉收了，菜单还悬着）
  $effect(() => { if (menuFor) return pushBackLayer(closeMenu, { name: 'row-menu' }); });
  // 行上右键 = 同一个行菜单（项目行没有 ⋮，右键就是它在电脑上的唯一入口）。只认鼠标：触屏长按也会发 contextmenu，
  // 那是「拿起拖动」的手势，菜单由原地松手补出（sideDnd 的 onStay），不抢。事件带 pointerType 就按它认
  // （触屏笔记本、接了鼠标的平板都对），不带（键盘菜单键 / 老内核）才退回看主指针。
  function rowCtx(e, kind, id) {
    if (e.pointerType ? e.pointerType !== 'mouse' : !pointer.fine) return;
    openMenu(e, kind, id);
  }
  const menuProject = () => pc.projects.find((x) => x.id === (menuFor && menuFor.id)) || null;
  // 项目菜单里的协作空间开关：这个项目此刻是「设为 / 取消 / 加入」哪一种（响应式，跟着总览变）。
  // 临时对话桶、协作没开：没有这一项（回 null）
  const projectSwitch = (p) => (p && p.path && !p.quick ? spaceSwitch('claude', { id: p.id, path: p.path, name: tr(p.name || '') }) : null);
  // 点下去：取消之前的确认框在 runSpaceSwitch 里；成了项目行尾的「和谁共用」随总览出现 / 消失，这里不另报；被服务端拒绝说一句原因
  async function doSpaceSwitch(p) {
    closeMenu();
    if (!p) return;
    const r = await runSpaceSwitch('claude', { id: p.id, path: p.path, name: tr(p.name || '') });
    if (!r.ok && !r.cancelled && r.error) uiAlert(r.error, { type: 'error' });
  }
  const menuStyle = $derived(menuFor
    ? (menuPos.top != null ? `top:${menuPos.top}px;` : `bottom:${menuPos.bottom}px;`) + `right:${menuPos.right}px;max-height:${menuPos.max}px;`
    : '');
  const menuSession = () => (menuFor ? pc.findSession(menuFor.id) : null);

  // 收藏 / 改名存服务端（跨设备）：乐观上屏，失败由 library 退回原状，这里只提示。
  const libFail = (msg) => (e) => {
    const detail = typeof e?.body === 'string' ? e.body : (e?.body?.error || e?.message || '');
    uiAlert(msg, { type: 'error', detail: tr(detail) });
  };
  function doStar(id) { toggleStar(id).catch(libFail(t('收藏失败，请重试'))); closeMenu(); }
  // 取消后台：转为普通会话，回到列表
  async function doLeaveBackground(id) {
    closeMenu();
    try { await api.setSessionBackground(id, false); pc.leaveBackground(id); }
    catch (e) { libFail(t('取消后台失败'))(e); }
  }
  // 会话菜单里插件的动作（ctx.ui.sessionAction）
  function runSessionAction(pa, s) {
    closeMenu();
    if (!s) return;
    runPluginUi(pa, 'sessionAction', { sessionId: s.id, title: titleFor(s.id, s.title) || '' });
  }
  // 重命名：应用内小对话框。原来用 window.prompt——Electron 压根不实现 prompt()，
  // 桌面壳里点「重命名」毫无反应；网页端也是浏览器原生弹窗，一并换掉。
  // 同一个对话框也给项目（工作空间）改名用：renameFor.kind 区分。
  let renameFor = $state(null);   // { kind: 'session'|'project', id, name }
  $effect(() => { if (renameFor) return pushBackLayer(() => { renameFor = null; }, { name: 'rename' }); });   // 系统返回 = 取消
  function doRename(s) { closeMenu(); if (s) renameFor = { kind: 'session', id: s.id, name: titleFor(s.id, s.title) || '' }; }
  function doRenameProject(p) { closeMenu(); if (p) renameFor = { kind: 'project', id: p.id, name: p.name || '' }; }
  function commitRename() {
    const r = renameFor; renameFor = null;
    if (!r) return;
    if (r.kind === 'saveQuick') pc.commitSaveQuick(r.id, r.name.trim());
    else if (r.kind === 'project') commitProjectRename(r.id, r.name.trim());
    else renameSession(r.id, r.name.trim()).catch(libFail(t('重命名失败，请重试')));
  }
  // 工作空间改名：只改显示名（服务端存 label），目录与会话都不动；留空 = 恢复成文件夹名。乐观上屏，失败退回。
  async function commitProjectRename(id, name) {
    const prev = pc.projects;
    const cur = prev.find((p) => p.id === id);
    if (!cur || cur.quick || name === cur.name) return;
    if (name) { pc.projects = prev.map((p) => (p.id === id ? { ...p, name } : p)); pc.cacheProjects(pc.projects); }
    try {
      const r = await api.renameClaudeProject(id, name);
      if (r && r.project) { pc.projects = pc.projects.map((p) => (p.id === id ? { ...p, name: r.project.name } : p)); pc.cacheProjects(pc.projects); }
    } catch (e) {
      pc.projects = prev; pc.cacheProjects(prev);
      const detail = typeof e?.body === 'string' ? e.body : (e?.body?.error || e?.message || '');
      uiAlert(t('重命名失败，请重试'), { type: 'error', detail: tr(detail) });
    }
  }
  const renameKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); commitRename(); } else if (e.key === 'Escape') { e.preventDefault(); renameFor = null; } };
  const renameFocus = (el) => { el.focus(); el.select(); };
  async function doDelete(id) {
    // 乐观更新：先关菜单 + 从列表移除（即时反应，不等删除请求经隧道往返的 ~1.5s），
    // 删除请求后台跑；失败再把条目放回去（不留"删不掉的幽灵"）。
    closeMenu();
    const prev = pc.sessions;
    const wasQuick = pc.isQuickSession(pc.findSession(id));
    pc.background.take(id);
    pc.sessions = pc.sessions.filter((x) => x.id !== id);
    try {
      const r = await api.deleteSession(id);
      if (r && r.ok === false) throw new Error(t('服务器未删除该会话'));
      await Promise.all([cacheSessions(pc.sessions), removeCachedMessages(id)]);
      forgetSession(id);   // 服务端删除接口已顺手清掉它的收藏/改名，本地同步摘掉
      dropArchivedRow(id); pc.older = pc.older.filter((x) => x.id !== id);   // 已归档列表 / 翻页拿回来的老会话同步摘掉（服务端归档记录也清了）
      // 删掉的是正开着的临时对话 → 落到当前那只空桶开一张空白的临时对话
      if (session.id === id) newConversation(wasQuick && pc.quickProj ? pc.quickProj.id : undefined);
      if (pc.splitOn && pc.paneId === id) pc.closePane();   // 分屏那一格正开着它：那一格也收掉
    } catch (e) {
      pc.sessions = prev; pc.refreshSoon();
      const detail = typeof e?.body === 'string' ? e.body : (e?.body?.error || e?.body?.message || e?.message || '');
      uiAlert(t('删除失败，请重试'), { type: 'error', detail: tr(detail) });
    }
  }

  // 别家的子会话移出会话树：它升到顶层，会话本身不动。不查它还在不在，确认框对哪种都是同一句（见 sessionTree/removePeer.js）
  function doRemovePeer(id) {
    closeMenu();
    const l = peerFamily.links.find((x) => x.child === id);
    const name = (l && (tr(l.title) || l.name)) || t('无标题');
    return removePeer(id, {
      confirm: () => uiConfirm(t('将「{name}」移出会话树？', { name }), {
        detail: t('会话不会被删除。移出后，它不再向父会话汇报。此操作无法撤销。'), okLabel: t('移出'),
      }),
      remove: removeFromTree,
      reload: reloadPeerFamily,
      fail: libFail(t('移出失败，请重试')),
    });
  }

  // 项目名默认 = 文件夹名（服务端派生），可在 ⋮ 里改名（见 commitProjectRename）。
  // 删项目 = 不再列出该目录的会话（transcript 留在磁盘不删）；默认工作空间项目不可删（服务端也拦）。
  async function doDeleteProject(id) {
    closeMenu();
    const prev = pc.projects;
    pc.projects = pc.projects.filter((p) => p.id !== id);
    pc.cacheProjects(pc.projects);
    try { const r = await api.deleteClaudeProject(id); if (r && r.ok === false) throw 0; }
    catch { pc.projects = prev; pc.cacheProjects(prev); return; }
    pc.dropRows((s) => s.projectId === id); delete pc.pager[id];   // 翻页拿回来的老会话别被兜进默认工作空间组
    pc.refreshSessions();   // 拿回服务端真值（该项目目录的会话不再出现）
  }

  return {
    get archAsk() { return archAsk; }, set archAsk(v) { archAsk = v; },
    get focusBtn() { return focusBtn; },
    doArchive,
    runArchive,
    doArchiveProject,
    doUnarchive,
    openArchived,
    get projName() { return projName; },
    // 老调用方还在写 pc.searchOpen = true / false：转给面板
    get searchOpen() { return false; }, set searchOpen(v) { if (v) openSearch(); else palette.close(); },
    openSearch,
    get IS_MAC() { return IS_MAC; },
    onSearchKey,
    get menuFor() { return menuFor; }, set menuFor(v) { menuFor = v; },
    get delConfirm() { return delConfirm; }, set delConfirm(v) { delConfirm = v; },
    openMenu,
    closeMenu,
    rowCtx,
    get menuProject() { return menuProject; },
    get projectSwitch() { return projectSwitch; },
    doSpaceSwitch,
    get menuStyle() { return menuStyle; },
    get menuAt() { return menuAt; },
    get menuTrigger() { return menuTrigger; },
    get menuSession() { return menuSession; },
    doStar,
    doLeaveBackground,
    runSessionAction,
    get renameFor() { return renameFor; }, set renameFor(v) { renameFor = v; },
    doRename,
    doRenameProject,
    commitRename,
    get renameKey() { return renameKey; },
    get renameFocus() { return renameFocus; },
    doDelete,
    doRemovePeer,
    doDeleteProject,
  };
}
