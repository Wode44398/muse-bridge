<script>
  // 工作空间 · 电脑版（桌面壳整页、浏览器里的宽屏、工作台侧栏内嵌，都是它）。形态 = Finder / Explorer 杂交：
  // 左侧位置栏 + 浮在列表上的玻璃工具栏 + 高密度列表 / 图标双视图 + 右键菜单 + 全键盘 + 剪贴板 + 拖放 + 预览窗格 + 快速查看。
  // 设计稿：bridge build/bridge前端设计/workspace-redesign-demo（电脑形态）。外框是「墨与象牙」（components/files/wsInk.css），
  // 浮着的是玻璃、底下的是纸；每一次状态切换都是「同一批东西在变」——进出文件夹有方向、换视图是图标从行飞到格、
  // 排序和增删是补位、预览和快速查看从原位长出来再收回去。这一页四个分页共用，不带哪一家的颜色。
  //
  // 这个文件只做编排：状态、数据通道、位置落位在这里；怎么动、怎么点、怎么画都在 files/desktop/ 下（样式在 fd.css）。
  import './files/wsInk.css';
  import './files/wsGlass.css';
  import './files/desktop/fd.css';
  import { onMount, setContext, untrack } from 'svelte';
  import { me, ui } from '../lib/state.svelte.js';
  import { closePage } from '../lib/pageMorph.js';
  import { api } from '../lib/api.js';
  import { openPreview as openPreviewRaw } from '../lib/preview.svelte.js';
  import { filterFilesByName, makeFileComparator, normalizeFileQuery } from '../lib/files-business.js';
  import { hasNativeWorkspaceDropImport, hasNativeWorkspaceOps, hasNativeWorkspaceRecent, hasPcDropImport, hasPcLocalFs, isNativeDesktop, nativeWorkspaceCreateFile, nativeWorkspaceInspect, nativeWorkspaceList, nativeWorkspaceLocations, nativeWorkspaceMkdir, nativeWorkspaceRecent, nativeWorkspaceRelease, nativeWorkspaceRename, nativeWorkspaceSearch, nativeWorkspaceTrash, onNativeWorkspaceChanged, serverOnThisMachine } from '../lib/nativeDesktop.js';
  import { onAgentFs, onAgentGoto, reportUi } from '../lib/uiReport.js';
  import { drag, dropZone } from '../lib/dragdrop.svelte.js';
  import { WS_FILE } from '../lib/fileDrag.js';
  import { liquidPress } from '../lib/liquid/press.js';
  import { locale, t, tr } from '../lib/i18n.js';
  import { extOf, iconKindOf } from '../lib/fileKinds.js';
  import { fmtDur, loadSortPref, saveSortPref, watchMeta } from '../lib/fileGrid.js';
  import { fmtSize, kindOf } from '../lib/files/common.js';
  import { notifyCrossWindowFs, shouldRefreshCloudFilesOnVisible } from '../lib/files/fsBroadcast.js';
  import { AiSend } from '../lib/files/aiSend.svelte.js';
  import { M } from '../lib/files/wsMotion.js';
  import { saveWsSession, takeWsSession, touchWsSession, claimInitialOpen } from '../lib/files/wsSession.js';
  import { baseName, foldAbs, folderIconHtml, joinPath, ln, normAbs, relUnder, splitAbs } from './files/desktop/fdLook.js';
  import { createListFlip, ghostIn, hitR } from './files/desktop/fdMotion.js';
  import { createFdCrumbs } from './files/desktop/fdCrumbs.svelte.js';
  import { createFdDirSizes } from './files/desktop/fdDirSizes.svelte.js';
  import { createFdLayout } from './files/desktop/fdLayout.svelte.js';
  import { createFdLiquid } from './files/desktop/fdLiquid.svelte.js';
  import { createFdSelect } from './files/desktop/fdSelect.svelte.js';
  import { createFdThumbs } from './files/desktop/fdThumbs.svelte.js';
  import { createFdNav } from './files/desktop/fdNav.svelte.js';
  import { ICON_MAX, ICON_MIN, createFdZoom } from './files/desktop/fdZoom.svelte.js';
  import { createFdView } from './files/desktop/fdView.svelte.js';
  import { createFdQuick } from './files/desktop/fdQuick.svelte.js';
  import { createFdOps } from './files/desktop/fdOps.svelte.js';
  import { createFdMenus } from './files/desktop/fdMenus.svelte.js';
  import { createFdDrag } from './files/desktop/fdDrag.svelte.js';
  import { createFdKeys } from './files/desktop/fdKeys.svelte.js';
  import FdToolbar from './files/desktop/FdToolbar.svelte';
  import FdSide from './files/desktop/FdSide.svelte';
  import FdList from './files/desktop/FdList.svelte';
  import FdStatus from './files/desktop/FdStatus.svelte';
  import FdPeek from './files/desktop/FdPeek.svelte';
  import FdMenus from './files/desktop/FdMenus.svelte';
  import FdQuickLook from './files/desktop/FdQuickLook.svelte';
  import FdDialogs from './files/desktop/FdDialogs.svelte';

  const BASE = import.meta.env.BASE_URL;

  // —— 形态与数据通道 ——
  // 本组件原本是「桌面壳独占 + 原生 IPC」的整页工作空间。为了让【工作台侧栏】在电脑上也用上
  // 同一套电脑化 UI（而不是塞一份手机版 FilesPanel 进去），加了两件事：
  //   ① embedded：挂进侧栏的紧凑形态——返回交还宿主、窄了自动收起位置栏、全局键盘只在
  //      面板真正持有焦点时生效（否则在 Claude 会话里按个 Delete 就把文件删了）。
  //   ② 全盘：workspaceRoot（会话工作目录的绝对路径）只是【起点】，不是围栏。左侧位置栏恒在——
  //      桌面壳＝主进程授权的本机位置（Claude / E:\ / D:\ …），网页＝服务端 /api/project/locations
  //      （工作空间 / 主目录 / 各盘符）；起点按绝对路径落进【最深】的那个位置。哪个位置都不含它时
  //      （桌面壳没添加那个盘），补一个以它为根的临时位置，走 bridge 服务端 /api/files?ws=（与手机版
  //      同一条链路、同一套权限）。数据通道按【当前位置】分流：原生位置走 IPC，云端位置走服务端；
  //      原生独占的能力（回收站/资源管理器/系统缩略图/另存为）在云端位置按 caps 自动隐藏，不做半吊子模拟。
  //      路径条是「位置 + 位置里的各级」；点空白处可直接输入完整路径跳转（位置根之上的目录也去得了）。
  const {
    embedded = false, theme = '', workspaceRoot = '', rootName = '', initialPath = null, initialOpen = '',
    previewHost = '', onExit = null,
    // sessionKey：工作区文件卡的挂载键——同一个键重挂（工作区换形态）时接着刚才的文件夹、initialOpen 不重放（lib/files/wsSession.js）
    sessionKey = '',
    // home：宿主会话的工作目录（绝对路径），侧栏「通用」里给一行直达；缺省＝workspaceRoot。
    home = '',
    // hostChrome：宿主自带卡片标题行（放大 / 关闭）——工具栏不再摆「返回工作台」，收起只认宿主那颗 ✕，
    // 与工作台里其它卡片同一套手势；↑ 只管上一级。
    hostChrome = false,
    // picker：宽屏「选择工作空间文件夹」弹窗形态——强制走服务端云端通道（含 Dimensio Projects），
    // 不污染 workspace.view 与 wsSession，底部带确认栏（支持单击选中 / Ctrl+Enter / 拖拽文件夹到主钮）。
    picker = false, pickerLocations = [], pickerRecents = [], ctaVerb = '', onPick = null, onClosePicker = null,
  } = $props();
  // P：本页状态与动作的视图（getter / setter 直通这里的 $state），交给拆出去的逻辑模块（files/desktop/*.svelte.js）
  // 与子组件（files/desktop/*.svelte）；模块各自的状态与动作建好后也挂到 P 上（expose），彼此都经 P 互相够得着。
  // 组件入参（embedded、theme、hostChrome…）在 P 上只给读口。
  const P = {
    get BASE() { return BASE; },
    get absOfItem() { return absOfItem; },
    get absOk() { return absOk; },
    get ai() { return ai; },
    get anchorRel() { return anchorRel; }, set anchorRel(v) { anchorRel = v; },
    get anyDialog() { return anyDialog; },
    get atHome() { return atHome; },
    get barEl() { return barEl; }, set barEl(v) { barEl = v; },
    get bodyEl() { return bodyEl; }, set bodyEl(v) { bodyEl = v; },
    get busyLabel() { return busyLabel; }, set busyLabel(v) { busyLabel = v; },
    get dark() { return dark; },
    get canDropImport() { return canDropImport; },
    get canPaste() { return canPaste; },
    get canRecent() { return canRecent; },
    get canUp() { return canUp; },
    get clipboard() { return clipboard; }, set clipboard(v) { clipboard = v; },
    get closeFloat() { return closeFloat; },
    get confirmPick() { return confirmPick; },
    get createPickDlg() { return createPickDlg; }, set createPickDlg(v) { createPickDlg = v; },
    get ctaVerb() { return ctaVerb; },
    get curAbs() { return curAbs; },
    get curLoc() { return curLoc; },
    get cutSet() { return cutSet; },
    get dropOn() { return dropOn; }, set dropOn(v) { dropOn = v; },
    get duplicateItem() { return duplicateItem; },
    get durOf() { return durOf; },
    get effSort() { return effSort; },
    get embedded() { return embedded; },
    get enterDir() { return enterDir; },
    get focusAt() { return focusAt; }, set focusAt(v) { focusAt = v; },
    get focusEl() { return focusEl; }, set focusEl(v) { focusEl = v; },
    get fsMkdir() { return fsMkdir; },
    get fsNewFile() { return fsNewFile; },
    get fsRemove() { return fsRemove; },
    get fsRename() { return fsRename; },
    get ghostsEl() { return ghostsEl; }, set ghostsEl(v) { ghostsEl = v; },
    get goAbs() { return goAbs; },
    get goHome() { return goHome; },
    get goHomeDir() { return goHomeDir; },
    get goRoot() { return goRoot; },
    get goUp() { return goUp; },
    get hidSwitch() { return hidSwitch; },
    get hidTotal() { return hidTotal; },
    get hideNote() { return hideNote; },
    get homeAbs() { return homeAbs; },
    get homeLabel() { return homeLabel; },
    get hostChrome() { return hostChrome; },
    get iconSize() { return iconSize; }, set iconSize(v) { iconSize = v; },
    get inBrowse() { return inBrowse; },
    get infoDlg() { return infoDlg; }, set infoDlg(v) { infoDlg = v; },
    get items() { return items; }, set items(v) { items = v; },
    get itemsEl() { return itemsEl; }, set itemsEl(v) { itemsEl = v; },
    get listBusy() { return listBusy; },
    get listFlip() { return listFlip; },
    get load() { return load; },
    get loadRecent() { return loadRecent; },
    get locName() { return locName; },
    get locOn() { return locOn; },
    get locationId() { return locationId; }, set locationId(v) { locationId = v; },
    get locations() { return locations; }, set locations(v) { locations = v; },
    get mainEl() { return mainEl; }, set mainEl(v) { mainEl = v; },
    get marqEl() { return marqEl; }, set marqEl(v) { marqEl = v; },
    get metaOf() { return metaOf; },
    get mode() { return mode; }, set mode(v) { mode = v; },
    get nativeAny() { return nativeAny; },
    get nativeFs() { return nativeFs; },
    get nativeOk() { return nativeOk; },
    get notify() { return notify; },
    get onClosePicker() { return onClosePicker; },
    get openCreatePick() { return openCreatePick; },
    get openPreview() { return openPreview; },
    get openRecent() { return openRecent; },
    get parentOf() { return parentOf; },
    get path() { return path; }, set path(v) { path = v; },
    get pcFs() { return pcFs; },
    get pcOk() { return pcOk; },
    get pcSide() { return pcSide; },
    get peekOn() { return peekOn; }, set peekOn(v) { peekOn = v; },
    get pendingUps() { return pendingUps; }, set pendingUps(v) { pendingUps = v; },
    get pickDir() { return pickDir; },
    get picker() { return picker; },
    get pickerRecents() { return pickerRecents; },
    get prefs0() { return prefs0; },
    get query() { return query; }, set query(v) { query = v; },
    get recentItems() { return recentItems; }, set recentItems(v) { recentItems = v; },
    get recentSort() { return recentSort; }, set recentSort(v) { recentSort = v; },
    get refresh() { return refresh; },
    get refreshLocations() { return refreshLocations; },
    get renaming() { return renaming; }, set renaming(v) { renaming = v; },
    get rootEl() { return rootEl; }, set rootEl(v) { rootEl = v; },
    get rootLabel() { return rootLabel; },
    get runCreatePick() { return runCreatePick; },
    get rowOf() { return rowOf; },
    get rows() { return rows; },
    get rowsEl() { return rowsEl; }, set rowsEl(v) { rowsEl = v; },
    get savePrefs() { return savePrefs; },
    get scopedTo() { return scopedTo; },
    get searchEl() { return searchEl; }, set searchEl(v) { searchEl = v; },
    get searchItems() { return searchItems; }, set searchItems(v) { searchItems = v; },
    get searching() { return searching; },
    get segs() { return segs; },
    get selSize() { return selSize; },
    get selectLocation() { return selectLocation; },
    get selected() { return selected; }, set selected(v) { selected = v; },
    get serverOps() { return serverOps; },
    get shareDlg() { return shareDlg; }, set shareDlg(v) { shareDlg = v; },
    get showHidden() { return showHidden; },
    get showParentCol() { return showParentCol; },
    get showSide() { return showSide; },
    get sortDir() { return sortDir; }, set sortDir(v) { sortDir = v; },
    get sortKey() { return sortKey; }, set sortKey(v) { sortKey = v; },
    get srvRoot() { return srvRoot; },
    get srvSide() { return srvSide; },
    get statusNote() { return statusNote; },
    get thumbs() { return thumbs; }, set thumbs(v) { thumbs = v; },
    get tileSub() { return tileSub; },
    get toast() { return toast; },
    get toggleHidden() { return toggleHidden; },
    get userRefresh() { return userRefresh; },
    get view() { return view; }, set view(v) { view = v; },
    get wsRoot() { return wsRoot; },
    get wsRootLocal() { return wsRootLocal; },
    get zipDlg() { return zipDlg; }, set zipDlg(v) { zipDlg = v; },
  };
  const expose = (o) => Object.defineProperties(P, Object.getOwnPropertyDescriptors(o));

  // 明暗：宿主有自己的明暗档（dimensio）时经 theme 强制，否则跟全站。ios27 那套控件（分段、滑块、开关、菜单）按这个上下文挑明暗，墨色模式
  const dark = $derived(theme === 'dark' || (theme !== 'light' && ui.theme !== 'light'));
  setContext('ios27', { get dark() { return dark; }, ink: true });

  // —— 位置与数据通道 ——
  const isPicker = untrack(() => !!picker);
  const nativeOk = !isPicker && isNativeDesktop() && hasNativeWorkspaceOps();
  // 「这台电脑」：桌面客户端连的是远端服务端时，位置栏在服务器的位置之外再列一组本机授权过的文件夹
  // （壳的原生位置，同手机 App 的本地 SAF）——本机直接列目录、本地协议直读预览，字节不经过服务器。
  // 这组位置服务端不认识：分享链接 / 解压 / 零拷贝发给 AI 都没有，发给 AI 改成现读现传（lib/pcLocal.js）。
  const pcOk = !isPicker && !nativeOk && isNativeDesktop() && hasPcLocalFs();
  const nativeAny = nativeOk || pcOk;
  const idLocId = nativeOk ? 'primary' : 'ws';   // 身份文件根所在的位置（桌面壳 primary＝服务端 vaultPath）
  // [{ id, name, kind:'native'|'cloud', root（云端 ws 作用域，''=身份根）, abs（根的绝对路径）, removable, hidden, pc（这台电脑）}]
  // 上次拿到的列表按形态缓存在 window 上：每次换会话侧栏都会重挂，进来即出、不晚一拍冒出侧栏。
  const LOC_LIST = (window.__bridgeFdLocList ||= { native: null, cloud: null, pc: null });
  const mapPickerLocs = (arr) => (arr || []).filter((l) => l && l.id && l.path)
    .map((l) => ({ id: l.id, name: l.name, kind: 'cloud', root: l.id === 'ws' ? '' : l.path, abs: l.path, removable: false }));
  const initLocs = isPicker ? mapPickerLocs(untrack(() => pickerLocations)) : nativeOk ? (LOC_LIST.native || []) : [...(LOC_LIST.cloud || []), ...((pcOk && LOC_LIST.pc) || [])];
  let locations = $state(initLocs);
  // 有起点时先不认任何位置：位置列表（含各根绝对路径）到齐、按路径落好位再说，免得先闪一下身份根
  let locationId = $state(untrack(() => workspaceRoot) ? '' : (isPicker ? (initLocs[0]?.id || 'ws') : idLocId));
  const curLoc = $derived(locations.find((l) => l.id === locationId) || null);
  // 列表没到之前 primary 先按原生算（独立分页老路，首屏不等位置列表）
  const nativeFs = $derived(nativeOk ? (curLoc ? curLoc.kind === 'native' : locationId === 'primary') : pcOk && curLoc?.kind === 'native');
  const pcFs = $derived(pcOk && nativeFs);   // 此刻在「这台电脑」的某个位置里
  // 按绝对路径落位时只在同一边找：服务器和这台电脑的路径长得一样（都是 C:\…），混着找会把会话目录落进本机的盘
  const absKind = $derived(pcOk ? (curLoc?.kind || 'cloud') : '');
  // 云端通道的作用域根（/api/files?ws=）：'' = 身份文件根
  const wsRoot = $derived(!nativeFs && curLoc?.kind === 'cloud' ? curLoc.root : '');
  const scopedTo = (url, root) => (root ? url + (url.includes('?') ? '&' : '?') + 'ws=' + encodeURIComponent(root) : url);
  // 内嵌时预览留在侧栏（host='dock'），独立分页与选择器弹窗仍是全屏（压在弹窗 z:96 之上）
  const openPreview = (list, idx, opts = {}) => openPreviewRaw(list, idx, { host: previewHost || (embedded && !picker ? 'dock' : 'app'), ...opts });

  // 本组件从头到尾拿 rel（根相对路径）当每一项的【主键】：选中、剪贴板、重命名、拖拽、
  // data-rel 全靠它。原生 IPC 每项自带 rel，云端 /api/files 只给 name（+ 搜索结果的 parent），
  // 不补的话所有 rel 都是 undefined——最直接的后果是 `renaming?.rel === it.rel` 变成
  // undefined===undefined 恒真，整列表当场渲染成一排重命名输入框。
  const withRel = (list, base) => (list || []).map((it) => {
    if (it.rel) return it;
    const dir = it.parent ?? base ?? '';
    return { ...it, rel: dir ? dir + '/' + it.name : it.name };
  });

  // 统一数据入口：上面这两条通道的唯一分叉处，其余代码只认 fs*。
  // fresh：用户主动刷新时让主进程跳过列表缓存（云端通道本来就现拉）；云端写操作完成后广播给同源其它窗口重列
  const cloudMut = (p, rel = '') => p.then((r) => { notifyCrossWindowFs({ rel, ws: wsRoot, source: 'user' }); return r; });
  const fsList = (p, fresh = false) => (nativeFs ? nativeWorkspaceList(p, locationId, fresh ? { fresh: true } : null) : api.files(p, wsRoot));
  const fsMkdir = (p, name) => (nativeFs ? nativeWorkspaceMkdir(p, name, locationId) : cloudMut(api.mkdir(p, name, wsRoot), p));
  const fsNewFile = (p, name) => (nativeFs ? nativeWorkspaceCreateFile(p, name, '', locationId) : cloudMut(api.newFile(p, name, wsRoot), p));
  const fsRename = (rel, name) => (nativeFs ? nativeWorkspaceRename(rel, name, locationId) : cloudMut(api.renameFile(rel, name, wsRoot), rel));
  const fsRemove = (rel) => (nativeFs ? nativeWorkspaceTrash(rel, locationId) : cloudMut(api.deleteFile(rel, wsRoot), rel));

  // —— 核心状态 ——
  let mode = $state('browse');          // browse | recent
  let path = $state('');
  let items = $state([]);
  let loading = $state(true);
  let truncated = $state(false);
  let recentItems = $state([]);
  let recentLoading = $state(false);
  let query = $state('');
  let searchEl = $state();
  let searchItems = $state([]);
  let searchBusy = $state(false);
  let searchTruncated = $state(false);
  let selected = $state(new Set());     // 以 rel 为键
  let anchorRel = $state('');           // shift 连选的锚点
  let focusAt = $state('');             // 键盘焦点落在哪一项（焦点框画在它上面）
  let renaming = $state(null);          // { rel, value }
  let clipboard = $state(null);         // { mode:'cut'|'copy', locationId, rels, id, sys }（sys=已同步写进系统剪贴板）
  let infoDlg = $state(null);
  let shareDlg = $state(null);
  let zipDlg = $state(null);            // 内置压缩选项 { rels, sub, name, format, level, formats, busy, note }
  let createPickDlg = $state(null);     // 选择器：新建并直接选定 { name, parentLabel, busy, err }
  // 「发送给 AI」的状态与流程（lib/files/aiSend.svelte.js，与手机版共用）；素材怎么备见 aiMaterial / aiTextContent
  const ai = new AiSend({ kindOf, material: (it, direct) => P.aiMaterial(it, direct), readText: (it) => P.aiTextContent(it), toast: (m) => toast(m) });
  let busyLabel = $state('');
  let dropOn = $state(null);            // null=没在拖 / ''=当前目录 / rel=某个文件夹 / 'crumb:rel'=路径条上的一段（HTML5 拖放：从系统拖进来、壳里原生拖回来）
  let pendingUps = $state([]);          // 正在上传、先占一行的那些（见 fdOps）
  // 元素：都由子组件 bind 进来
  let rootEl = $state(), mainEl = $state(), barEl = $state(), bodyEl = $state(), rowsEl = $state(), itemsEl = $state();
  let ghostsEl = $state(), focusEl = $state(), marqEl = $state();
  let thumbs = $state({});              // rel@size → 图地址（跨目录缓存，位置切换清空）
  let sortKey = $state('name');         // name | mtime | size | type
  let sortDir = $state(1);              // 1 升 / -1 降
  let view = $state('list');            // list | grid
  let iconSize = $state(96);            // 图标视图的图标边长，连续可调（Ctrl+滚轮 / 状态栏滑块；小到头再往小就回列表）
  let peekOn = $state(false);           // 右侧预览窗格（Alt+P，默认关）
  // 隐藏项（. 开头）：默认收起，状态栏上有开关（Ctrl+H）；与手机版共用一份偏好。搜索时不收（找的就是它）
  const HID_KEY = 'bridge.files.showHidden';
  let showHidden = $state((() => { try { return localStorage.getItem(HID_KEY) === '1'; } catch { return false; } })());

  let prefs0 = {};
  {
    // 排序与手机版共用一份（bridge.files.sort，规则同 makeFileComparator）；没记过时沿用本页旧偏好
    const old = { key: 'name', dir: 1 };
    try {
      prefs0 = JSON.parse(localStorage.getItem('bridge.fd.prefs') || '{}') || {};
      if (prefs0.view === 'grid' || prefs0.view === 'list') view = prefs0.view;
      if (['name', 'mtime', 'size', 'type'].includes(prefs0.sortKey)) old.key = prefs0.sortKey;
      if (prefs0.sortDir === -1) old.dir = -1;
      if (prefs0.iconSize >= ICON_MIN && prefs0.iconSize <= ICON_MAX) iconSize = Math.round(prefs0.iconSize);
      if (prefs0.peek === true) peekOn = true;
    } catch {}
    const s = loadSortPref(old);
    sortKey = s.key; sortDir = s.dir;
  }
  function savePrefs() {
    try { localStorage.setItem('bridge.fd.prefs', JSON.stringify({ view, sortKey, sortDir, iconSize, peek: peekOn, side: P.sideOn, sideW: Math.round(P.sideW), peekW: Math.round(P.peekW), cols: { ...P.cols } })); } catch {}
    saveSortPref({ key: sortKey, dir: sortDir });
  }

  // 「最近」是本机索引（每个原生位置一份）：人在云端临时位置里点它，落到 primary 的最近。
  const canRecent = $derived(nativeOk && hasNativeWorkspaceRecent());
  // 从桌面拖文件进来：原生走 importPaths（零拷贝拿本机路径），云端走分块上传。
  const canDropImport = $derived(nativeFs ? (pcOk ? hasPcDropImport() : hasNativeWorkspaceDropImport()) : true);
  // 云端作用域的绝对根只有服务端在本机时才是本机路径（系统剪贴板 / 拖出 / 文件夹大小 / 压缩向导都按本机路径干活）；
  // 连远端时那是服务器上的路径，交给壳就成了这台电脑上同名的别的东西
  const wsRootLocal = $derived(Boolean(wsRoot) && serverOnThisMachine());
  // srvRoot = bridge 服务端摸这份文件时用的 ws 作用域（发给 AI / 分享链接 / 解压都要它），null＝摸不到。
  // 云端通道本身就是服务端；原生 primary 就是服务端的身份文件根；其余原生位置（各盘、外加目录）
  // 对 admin 按根的绝对路径交给服务端 ws 作用域（服务端 authorizeProjectPath 再判一次）。
  // 这台电脑的位置（连远端时的原生位置）服务端一律摸不到。
  const srvRoot = $derived(!nativeFs ? wsRoot : !nativeOk ? null : locationId === 'primary' ? '' : (me.kind === 'admin' && curLoc?.abs) || null);
  const serverOps = $derived(srvRoot !== null);
  const locName = (l) => (/^drive-/.test(l?.id || '') ? t('{d} 盘', { d: String(l.name || '').replace(/:$/, '') }) : tr(l?.name || ''));
  const rootLabel = $derived((curLoc && locName(curLoc)) || tr(rootName) || t('工作空间'));
  const segs = $derived(path ? path.split('/').filter(Boolean) : []);
  const searching = $derived(query.trim().length > 0);
  const q = $derived(normalizeFileQuery(query));
  const inBrowse = $derived(mode === 'browse' && !searching);

  // 绝对路径落进哪个位置：取【最深】的那个（D:\Notes\x 落 Claude，不落 E:\）
  // kind：只在服务器（'cloud'）或这台电脑（'native'）那一边找；''＝不限（只有一边的形态）
  function resolveAbs(abs, kind = absKind) {
    let best = null;
    for (const loc of locations) {
      if (!loc.abs || (kind && loc.kind !== kind)) continue;
      const rel = relUnder(loc.abs, abs);
      if (rel == null) continue;
      if (!best || normAbs(loc.abs).length > normAbs(best.loc.abs).length) best = { loc, rel };
    }
    return best;
  }
  // 给不给看完整路径（地址编辑、右键复制地址）：桌面壳（本机自己的盘）或 admin；沙箱身份的绝对路径不出服务器
  const absOk = $derived(Boolean(curLoc?.abs) && (nativeOk || curLoc.kind === 'native' || me.kind === 'admin'));
  // 人在「哪个位置都不含」的临时位置里（桌面壳没添加那个盘）：admin 的服务端 ws 作用域对任意已存在
  // 目录放行，↑ 就让临时位置跟着往上漂，而不是在会话目录根上卡死。
  const canFloat = $derived((curLoc?.id === 'session' || /^abs:/.test(curLoc?.id || '')) && me.kind === 'admin');
  const curAbs = $derived(curLoc?.abs ? joinPath(curLoc.abs, path) : '');
  const homeAbs = $derived(home || workspaceRoot);
  const homeLabel = $derived(home ? baseName(home) : (tr(rootName) || baseName(workspaceRoot)));
  const atHome = $derived(Boolean(homeAbs && curAbs && inBrowse && !pcFs && foldAbs(curAbs) === foldAbs(homeAbs)));   // 会话目录在服务器上，这台电脑里同名路径不算
  // 侧栏：桌面壳恒在；网页上只有一个可去处（非 admin 只拿到自己那条）就不摆
  const sideLocs = $derived(locations.filter((l) => !l.hidden));
  const srvSide = $derived(sideLocs.filter((l) => !l.pc));
  const pcSide = $derived(sideLocs.filter((l) => l.pc));
  const showSide = $derived(nativeAny || locations.length > 1 || (picker && pickerRecents.length > 0));
  // 位置行的选中态：正停在会话目录时让给「会话目录」那一行，侧栏只亮一处
  const locOn = (loc) => locationId === loc.id && (mode === 'browse' || searching) && !atHome;

  expose(createFdLayout(P));
  expose(createFdLiquid(P));
  expose(createFdSelect(P));
  expose(createFdCrumbs(P));
  expose(createFdDirSizes(P));

  // —— 行数据（排序：文件夹恒在前，组内按列排）——
  // 「最近」视图有独立排序态（天然 mtime 倒序），不吃浏览视图的持久化列排序。
  let recentSort = $state({ key: 'mtime', dir: -1 });
  const effSort = $derived(mode === 'recent' && !searching ? recentSort : { key: sortKey, dir: sortDir });
  const parentOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  // 正在传的文件：列表里还没有就先占一行；已经有了（覆盖同名文件）就把进度挂在那一行上
  const listRaw = $derived.by(() => {
    const src = searching ? searchItems : mode === 'recent' ? recentItems : items;
    const here = inBrowse ? pendingUps.filter((p) => parentOf(p.rel) === path) : [];
    if (!here.length) return src;
    const busy = new Map(here.map((p) => [p.rel, p]));
    const out = src.map((it) => (busy.has(it.rel) ? { ...it, busy: busy.get(it.rel).busy } : it));
    for (const p of here) if (!src.some((it) => it.rel === p.rel)) out.push(p);
    return out;
  });
  const isHid = (it) => String(it?.name || '').startsWith('.');
  const hidTotal = $derived(inBrowse ? listRaw.filter(isHid).length : 0);
  const hidSwitch = $derived(hidTotal > 0 && hidTotal < listRaw.length);   // 有隐藏项、也有普通项：才有「收起」这回事（整个目录全是隐藏项时照常列出）
  const listSource = $derived(hidSwitch && !showHidden ? listRaw.filter((i) => !isHid(i)) : listRaw);
  function toggleHidden() {
    showHidden = !showHidden;
    try { localStorage.setItem(HID_KEY, showHidden ? '1' : '0'); } catch {}
    if (!showHidden) selected = new Set([...selected].filter((rel) => !isHid({ name: rel.split('/').pop() })));
  }
  // 比较器与手机版、服务端列表顺序同一套（files-business.js makeFileComparator）：名称自然序（file2 < file10），
  // 类型按「图标大类.扩展名」，文件夹大小没算出来的排在算出来的后面、不随方向翻转。
  const rows = $derived.by(() => [...listSource].sort(makeFileComparator({
    key: effSort.key, dir: effSort.dir, locale: locale(),
    typeOf: (it) => iconKindOf(it.name) + '.' + extOf(it.name),
    dirSize: (it) => P.dirSizeOf(it)?.size ?? null,
  })));
  const rowMap = $derived(new Map(rows.map((r) => [r.rel, r])));
  const rowOf = (rel) => (rel ? rowMap.get(rel) || null : null);
  const showParentCol = $derived(searching || mode === 'recent');
  const cutSet = $derived(clipboard?.mode === 'cut' && clipboard.locationId === locationId ? new Set(clipboard.rels) : new Set());
  const canPaste = $derived(Boolean(clipboard && clipboard.locationId === locationId && inBrowse));
  const listBusy = $derived(searching ? searchBusy : mode === 'recent' ? recentLoading : loading);
  const anyDialog = $derived(Boolean(P.menu?.open || P.drop?.open || infoDlg || shareDlg || zipDlg || createPickDlg || ai.item || renaming));
  const selSize = $derived.by(() => { let n = 0; for (const r of rows) if (selected.has(r.rel)) n += r.isDir ? P.dirSizeOf(r)?.size || 0 : r.size || 0; return n; });

  expose(createFdThumbs(P));
  expose(createFdZoom(P));
  expose(createFdNav(P));

  // —— 去哪儿（怎么过去在 fdNav）——
  // 位置根之上的上级：D:\Notes（工作空间位置的根）→ D:\Notes 落进 E 盘位置。
  const upAbs = $derived.by(() => {
    if (segs.length || !absOk) return '';
    const parts = splitAbs(curLoc.abs);
    if (parts.length < 2) return '';
    const p = parts[parts.length - 2].abs;
    return canFloat || resolveAbs(p) ? p : '';
  });
  const canUp = $derived(inBrowse ? segs.length > 0 || Boolean(upAbs) : true);
  async function goUp() {
    if (!inBrowse) { await P.navTo({ mode: 'browse' }); return; }
    if (segs.length) await P.navTo({ path: segs.slice(0, -1).join('/') });
    else if (upAbs) await goAbs(upAbs, { float: canFloat });
  }
  const enterDir = (rel) => P.navTo({ mode: 'browse', path: rel });
  const goRoot = () => P.navTo({ mode: 'browse', path: '' });
  // 「最近」是原生位置的索引：人在云端临时位置里时落到 primary 的最近
  const openRecent = () => P.navTo({ mode: 'recent', locationId: nativeFs ? locationId : 'primary' });
  const selectLocation = (id) => { if (id !== locationId || mode !== 'browse' || path) P.navTo({ locationId: id, mode: 'browse', path: '' }); };
  // 独立分页＝回主页；内嵌态＝把返回交还宿主（工作台菜单 / 收起侧栏）。
  function goHome() { if (onExit) { onExit(); return; } closePage('files'); }

  // 起点不在任何位置里时补的临时位置：以它为根、走服务端 ws 作用域（与从前侧栏挂会话目录同一条链路）。
  // 不进侧栏「位置」列表——侧栏「通用」那一行（会话目录）就是它的入口。
  function sessionLocFor(abs) {
    let loc = locations.find((l) => l.id === 'session');
    if (loc && foldAbs(loc.abs) === foldAbs(abs)) return loc;
    loc = { id: 'session', name: (foldAbs(abs) === foldAbs(workspaceRoot) && rootName) || baseName(abs), kind: 'cloud', root: abs, abs, removable: false, hidden: true };
    locations = [...locations.filter((l) => l.id !== 'session'), loc];
    return locations.find((l) => l.id === 'session');
  }
  // 临时位置往上漂出来的上级：每个目录一个独立 id（不复用 'session'——导航历史里记的是 位置 id + 相对路径，
  // 换掉同一个 id 的根，后退就会落到错的目录）。同样不进侧栏。
  function floatLocFor(abs) {
    const id = 'abs:' + foldAbs(abs);
    if (!locations.some((l) => l.id === id)) {
      locations = [...locations, { id, name: baseName(abs), kind: 'cloud', root: abs, abs, removable: false, hidden: true }];
    }
    return locations.find((l) => l.id === id);
  }
  // 按绝对路径跳转（地址栏输入 / 位置根之上的上级 / 侧栏「会话目录」）
  // float：没有位置含它时，让临时位置换成以它为根（见 canFloat）
  // kind：在哪一边找（见 resolveAbs）——会话目录恒在服务器那边；临时位置也只在服务器那边漂
  async function goAbs(abs, { float = false, kind = absKind } = {}) {
    let hit = resolveAbs(abs, kind);
    const onSrv = kind !== 'native';
    if (!hit && onSrv && homeAbs && foldAbs(abs) === foldAbs(homeAbs)) hit = { loc: sessionLocFor(homeAbs), rel: '' };
    if (!hit && onSrv && float && me.kind === 'admin') hit = { loc: floatLocFor(abs), rel: '' };
    if (!hit) {
      toast(nativeOk || kind === 'native' ? t('「{path}」不在已添加的位置中，可通过左侧「添加位置…」授权访问', { path: abs }) : t('「{path}」不在可访问的位置中', { path: abs }));
      return false;
    }
    await P.navTo({ locationId: hit.loc.id, mode: 'browse', path: hit.rel });
    return true;
  }
  const goHomeDir = () => { if (!atHome) goAbs(homeAbs, { kind: pcOk ? 'cloud' : '' }); };

  let loadSeq = 0;
  let lastCloudLoadAt = 0;
  let lastCloudLoadFailed = false;
  async function load(p = path, { keepSel = false, fresh = false } = {}) {
    const my = ++loadSeq;
    loading = true;
    try {
      const r = await fsList(p, fresh);
      if (my !== loadSeq) return;   // 已被更新的导航替代（跨位置连点时旧结果别落进新位置）
      path = r.path ?? p;
      items = withRel(r.items, path); truncated = Boolean(r.truncated);
      if (!nativeFs) { lastCloudLoadAt = Date.now(); lastCloudLoadFailed = false; }
      P.hydrateEager(items);
      if (keepSel) {
        const rels = new Set(items.map((x) => x.rel));
        selected = new Set([...selected].filter((x) => rels.has(x)));
      }
    } catch (e) {
      if (my !== loadSeq) return;
      if (!nativeFs) lastCloudLoadFailed = true;
      items = []; truncated = false; toast(t('加载失败：{reason}', { reason: tr(e.body?.error || e.message || '') }));
    }
    loading = false;
  }
  async function loadRecent() {
    if (!canRecent) { recentItems = []; recentLoading = false; return; }
    recentLoading = true;
    try { const r = await nativeWorkspaceRecent(locationId, 80); recentItems = withRel(r.items, ''); P.hydrateEager(recentItems); }
    catch { recentItems = []; }
    recentLoading = false;
  }
  const refresh = (fresh = false) => (mode === 'recent' && !searching ? loadRecent() : load(path, { keepSel: true, fresh: fresh === true }));
  // 用户主动刷新（F5 / 右键「刷新」）：文件夹大小丢缓存重算，列表也跳过主进程缓存现读盘。
  const userRefresh = () => { P.requestDirSizes({ fresh: true }); return refresh(true); };

  // 各原生位置根的绝对路径：位置列表故意不带 path（renderer 只拿不透明 id 做写操作），
  // 地址要显示完整路径、起点要按路径落位，就向主进程 inspect 一次根目录（与「简介」同一个口子），按 id 缓存。
  const LOC_ABS = (window.__bridgeFdLocAbs ||= new Map());
  async function nativeLocAbs(id) {
    if (LOC_ABS.has(id)) return LOC_ABS.get(id);
    try {
      const abs = (await nativeWorkspaceInspect('', id))?.absolutePath || '';
      if (abs) LOC_ABS.set(id, abs);
      return abs;
    } catch { return ''; }
  }
  async function refreshLocations() {
    let list = null;
    if (isPicker) {
      if (pickerLocations?.length) {
        list = mapPickerLocs(pickerLocations);
      } else {
        const srv = await api.projectLocations().catch(() => null);
        list = mapPickerLocs(srv?.locations || []);
      }
      if (!list.length) list = [{ id: 'ws', name: t('工作空间'), kind: 'cloud', root: '', abs: '', removable: false }];
    } else if (nativeOk) {
      try {
        const raw = (await nativeWorkspaceLocations()) || [];
        const abs = await Promise.all(raw.map((l) => nativeLocAbs(l.id)));
        list = raw.map((l, i) => ({ ...l, kind: 'native', abs: abs[i] || '' }));
        LOC_LIST.native = list;
      } catch {}
    } else {
      // 与手机版「电脑位置」同一份：admin＝工作空间 + 主目录 + 各盘符，其余身份只有自己那一条。
      // Dimensio Projects 是「新建项目」的捷径，在文件管理器里它只是主目录下的一个文件夹。
      // 这台电脑那组（pcOk）与服务器那份并行拉，各自失败互不拖累。
      const [srv, pc] = await Promise.all([
        api.projectLocations().catch(() => null),
        pcOk ? nativeWorkspaceLocations().then(async (raw) => {
          const abs = await Promise.all((raw || []).map((l) => nativeLocAbs(l.id)));
          return (raw || []).map((l, i) => ({ ...l, kind: 'native', pc: true, abs: abs[i] || '' }));
        }).catch(() => null) : null,
      ]);
      list = (srv?.locations || []).filter((l) => l && l.id && l.path && l.id !== 'dimensio')
        .map((l) => ({ id: l.id, name: l.name, kind: 'cloud', root: l.id === 'ws' ? '' : l.path, abs: l.path, removable: false }));
      if (!list.length) list = [{ id: 'ws', name: t('工作空间'), kind: 'cloud', root: '', abs: '', removable: false }];
      LOC_LIST.cloud = list;
      if (pc) LOC_LIST.pc = pc;
      if (pcOk) list = [...list, ...(LOC_LIST.pc || [])];
    }
    if (!list) return;
    // 临时位置（会话目录 + 往上漂出来的上级）不在服务端列表里，刷新时原样留着
    locations = [...list, ...locations.filter((l) => l.id === 'session' || /^abs:/.test(l.id))];
    // 当前位置没了（被移除 / 那个盘拔掉了）：回身份根。locationId 为空＝起点还在落位，不动它
    if (locationId && !locations.some((l) => l.id === locationId)) { locationId = isPicker ? (list[0]?.id || 'ws') : idLocId; mode = 'browse'; await load(''); }
  }
  // 起点落位：没有绝对路径起点（独立分页 / 工作空间就在身份根里）＝身份根 + 相对路径，位置列表后台到；
  // 有起点＝等位置（含各根绝对路径）到齐，落进最深的那个位置；哪个都不含它就补一个临时位置。
  // keep：从另一套外壳（手机版）接过来的现场——窗口宽度跨过分界时 App 换外壳，路径、选中、滚动位置接着刚才的。
  async function startAt(p0, keep = null) {
    if (keep) {
      await refreshLocations();
      const hit = resolveAbs(keep.abs, pcOk ? 'cloud' : '');
      if (hit) {
        locationId = hit.loc.id; path = hit.rel;
        await load(hit.rel);
        const names = new Set(keep.names);
        selected = new Set(items.filter((x) => names.has(x.name)).map((x) => x.rel));
        requestAnimationFrame(() => { if (rowsEl) { rowsEl.scrollTop = keep.top; P.syncEdge(); } });
        return;
      }
    }
    if (!workspaceRoot) {
      if (!keep) await refreshLocations();
      if (isPicker && !locationId) locationId = locations[0]?.id || 'ws';
      path = p0;
      return load(p0);
    }
    await refreshLocations();
    const hit = resolveAbs(joinPath(workspaceRoot, p0), pcOk ? 'cloud' : '');   // 会话目录在服务器上
    if (isPicker) {
      const loc = hit ? hit.loc : locations[0];
      let rel = hit ? hit.rel : '';
      locationId = loc?.id || 'ws';
      if (rel) {
        try { await api.files(rel, loc?.root || ''); }
        catch { rel = ''; }
      }
      path = rel;
      return load(rel);
    }
    const loc = hit ? hit.loc : sessionLocFor(workspaceRoot);
    const rel = hit ? hit.rel : p0;
    locationId = loc.id; path = rel;
    return load(rel);
  }

  onMount(() => {
    // initialPath：内嵌宿主指定的起始目录（工作台侧栏按会话工作空间挂载时用，相对 workspaceRoot）；
    // 没传才吃 ui.filesPath 那份一次性预置（独立分页老路）。
    const preset = isPicker ? (initialPath ?? '') : (initialPath ?? ui.filesPath);
    const p0 = preset ?? '';
    if (!isPicker && initialPath == null) ui.filesPath = null;
    // 独立分页、又没有指定去处：接上另一套外壳留下的现场；工作区文件卡刚卸下又挂上（同一个挂载键）也接着刚才
    const keep = isPicker ? null : (sessKey ? takeWsSession(sessKey) : standalone && preset == null ? takeWsSession() : null);
    const first = startAt(p0, keep);
    // initialOpen：列表就位后自动打开指定文件的预览（产物卡「在工作区里打开」走它）。同一个定位目标只开一次（见 claimInitialOpen）
    if (initialOpen) Promise.resolve(first).then(() => {
      if (!claimInitialOpen(sessKey)) return;
      // 收起来的「.」开头文件不在 rows 里；目录太大、列表只给了前一批时按路径直接开
      const named = (f) => !f.isDir && f.name === initialOpen;
      const it = rows.find(named) || items.find(named) || (truncated && !items.some((f) => f.name === initialOpen) ? withRel([{ name: initialOpen, isDir: false }], path)[0] : null);
      if (it) P.openItem(it);
    }).catch(() => {});
    if (!nativeAny) return;
    let browseTimer = 0, recentTimer = 0, searchTimer = 0;
    // 壳按目录推 { locationId, type, path, dir }：dir＝变化落在哪个目录；type='resync'＝系统通知缓冲区溢出，
    // 壳把有人看过的目录各推一条「整体作废」。整盘位置上后台写盘（编译、同步盘）能一秒几十条，
    // 只认跟眼前这一屏有关的，免得每条都重列当前目录、重算文件夹大小、重跑搜索。
    const under = (dir, base) => !base || dir === base || dir.startsWith(base + '/');
    const off = onNativeWorkspaceChanged((event) => {
      if (!nativeFs || String(event?.locationId || 'primary') !== locationId) return;
      const dir = String(event?.dir || '');
      const resync = event?.type === 'resync';
      if (mode === 'recent' && !searching) {
        clearTimeout(recentTimer); recentTimer = setTimeout(loadRecent, 600);
        return;
      }
      if (searching) { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(q), 300); return; }
      // 文件夹大小：当前目录或它下面任意一层变了，列表里某个文件夹的大小才可能变
      if (P.canDirSize && under(dir, path)) P.requestDirSizesSoon();
      // 列表本身：当前目录里增删改，或直接子目录里有变化（那一行的修改时间跟着变）；resync 无条件重列
      if (!resync && dir !== path && !(dir && parentOf(dir) === path)) return;
      clearTimeout(browseTimer);
      browseTimer = setTimeout(() => load(path, { keepSel: true }), 34);
    });
    return () => { clearTimeout(browseTimer); clearTimeout(recentTimer); clearTimeout(searchTimer); off?.(); };
  });
  // 换位置 / 组件卸载：告诉壳这个位置的目录监听可以先淘汰（老壳没这个方法就跳过）
  $effect(() => {
    const id = locationId;
    if (!nativeFs || !id) return;
    return () => nativeWorkspaceRelease(id);
  });

  // 云端通道：改由 agent 的 fs 事件驱动刷新（原生通道那条 watcher 在这儿不存在），
  // 顺带上报当前目录，让 agent 的 workspace.view 知道用户在看哪儿——选择器弹窗不上报、不被 goto 抢跳。
  $effect(() => {
    if (nativeFs || picker) return;
    reportUi({ files: { path, ws: wsRoot, query: q || '' } });
  });
  $effect(() => {
    if (nativeFs) return;
    let fsTimer = 0;
    const offFs = onAgentFs(() => { clearTimeout(fsTimer); fsTimer = setTimeout(() => load(path, { keepSel: true }), 350); });
    const offGoto = picker ? () => {} : onAgentGoto((rootRel) => P.navTo({ locationId: idLocId, mode: 'browse', path: rootRel }));
    // 云端通道没有本机 watcher：窗口从后台回到前台时按间隔（或上次失败）静默重列当前目录
    const onVis = () => {
      if (typeof document === 'undefined') return;
      if (!shouldRefreshCloudFilesOnVisible({ hidden: document.hidden, loading, lastLoadedAt: lastCloudLoadAt, lastLoadFailed: lastCloudLoadFailed })) return;
      if (lastCloudLoadFailed && workspaceRoot && !locationId) startAt(path);
      else load(path, { keepSel: true });
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(fsTimer);
      offFs();
      offGoto();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    };
  });

  // 两套外壳共用的现场（lib/files/wsSession.js）：独立分页记一份，工作区文件卡带了挂载键的按键记；这台电脑的位置不记（那不是服务器上的路径）
  const standalone = !untrack(() => embedded) && !untrack(() => workspaceRoot) && !isPicker;
  const sessKey = untrack(() => (isPicker ? '' : sessionKey));
  function keepSession() {
    if (isPicker || (!standalone && !sessKey) || !curAbs || pcFs || mode !== 'browse') return;
    saveWsSession({ abs: curAbs, names: [...selected].filter((rel) => parentOf(rel) === path).map((rel) => rel.split('/').pop()), top: rowsEl?.scrollTop || 0 }, sessKey);
  }
  $effect(() => { curAbs; selected; mode; untrack(keepSession); });
  // 带键的现场只认刚卸下的：卸载这一刻把时间戳挪过来（现场本身随走随记，已是最新）
  $effect(() => () => { if (sessKey) touchWsSession(sessKey); });

  // —— 宽屏选择器：选定目标 / 新建并选定 / 同目录副本 / 拖到底栏主钮 ——
  const defaultWsAbs = $derived(locations.find((l) => l.id === 'ws')?.abs || '');
  const absOfItem = (it) => {
    if (!it) return '';
    const base = curLoc?.abs || defaultWsAbs;
    return base ? joinPath(base, it.rel) : '';
  };
  const pickTarget = $derived.by(() => {
    if (!picker) return null;
    if (selected.size === 1) {
      const only = rowOf([...selected][0]);
      if (only?.isDir) {
        const abs = absOfItem(only);
        const relDisp = rootLabel + (only.rel ? ' / ' + only.rel.split('/').join(' / ') : '');
        return { name: only.name, abs, displayPath: absOk ? abs : relDisp, isSelected: true };
      }
    }
    const nm = segs.length ? segs[segs.length - 1] : rootLabel;
    const relDisp = rootLabel + (path ? ' / ' + path.split('/').join(' / ') : '');
    return { name: nm, abs: curAbs, displayPath: absOk ? curAbs : relDisp, isSelected: false };
  });
  function pickDir(it) {
    if (!it?.isDir) return;
    const abs = absOfItem(it);
    if (abs) onPick?.(abs);
  }
  function confirmPick() {
    if (pickTarget?.abs) onPick?.(pickTarget.abs);
  }
  function openCreatePick() {
    if (!inBrowse) return;
    const relDisp = rootLabel + (path ? ' / ' + path.split('/').join(' / ') : '');
    createPickDlg = { name: '', parentLabel: absOk ? curAbs : relDisp, busy: false, err: '' };
  }
  async function runCreatePick() {
    const d = createPickDlg;
    if (!d || d.busy) return;
    const name = d.name.trim();
    if (!name) return;
    if (/[\\/]/.test(name) || name === '.' || name === '..') { d.err = t('文件夹名称不能包含斜杠，也不能为「.」或「..」'); return; }
    d.busy = true; d.err = '';
    const dir = path;
    try {
      await fsMkdir(dir, name);
    } catch (e) {
      d.busy = false;
      d.err = tr(e?.body?.error || e?.message) || t('新建失败');
      return;
    }
    const base = curLoc?.abs || defaultWsAbs;
    const targetAbs = base ? joinPath(base, dir ? dir + '/' + name : name) : '';
    createPickDlg = null;
    if (targetAbs) onPick?.(targetAbs);
    else await load(dir);
  }
  async function duplicateItem(it) {
    if (!it || nativeFs) return;
    const destDir = parentOf(it.rel);
    toast(t('正在创建副本…'));
    try {
      const r = await api.copyFile(it.rel, destDir, wsRoot);
      await refresh();
      toast(t('已创建副本「{name}」', { name: r?.name || it.name }));
    } catch (e) {
      toast(t('创建副本失败：{reason}', { reason: tr(e?.body?.error || e?.message || '') }));
    }
  }
  const pickFootZone = {
    key: 'fd-pick-foot',
    effect: 'send',
    get disabled() { return !picker; },
    label: (p) => (p?.items?.[0]?.name ? t('选定「{name}」', { name: p.items[0].name }) : ctaVerb || t('选为工作空间')),
    accept: (p) => p?.type === WS_FILE && p.items?.length === 1 && !!p.items[0]?.isDir && p.ctx?.origin === 'cloud',
    drop: (p) => {
      const it = p.items?.[0];
      if (!it?.isDir) return;
      const base = p.ctx?.ws || defaultWsAbs || curLoc?.abs || '';
      const abs = base ? joinPath(base, it.rel) : '';
      if (abs) onPick?.(abs);
    },
  };
  let scrollRaf = 0;
  function onScroll() {
    P.syncEdge();
    if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; keepSession(); });
  }

  // —— 搜索（原生索引，防抖 + 序号守卫）——
  let searchSeq = 0;
  async function runSearch(needle) {
    const seq = ++searchSeq;
    if (!needle) { searchItems = []; searchBusy = false; searchTruncated = false; return; }
    // 云端没有服务端全局索引：就地过滤当前目录（与手机版工作空间同一套语义）。
    if (!nativeFs) {
      searchItems = withRel(filterFilesByName(items, needle), path);
      searchTruncated = false; searchBusy = false;
      return;
    }
    searchBusy = true;
    try {
      const r = await nativeWorkspaceSearch(needle, locationId);
      if (seq !== searchSeq) return;
      searchItems = withRel(r?.items, ''); searchTruncated = Boolean(r?.truncated);
      P.hydrateEager(searchItems);
    } catch { if (seq === searchSeq) searchItems = []; }
    if (seq === searchSeq) searchBusy = false;
  }
  $effect(() => {
    const needle = q;
    // 换了要找的词：上一份结果里的选中不作数了
    untrack(() => { if (selected.size) P.clearSel(); });
    if (!needle) { searchSeq++; searchItems = []; searchBusy = false; searchTruncated = false; return; }
    // 云端是就地筛，没有等待：边打边出，结果的增减靠补位接住；原生索引要等，防抖一下
    if (!untrack(() => nativeFs)) { untrack(() => runSearch(needle)); return; }
    searchBusy = true;
    const timer = setTimeout(() => runSearch(needle), 160);
    return () => clearTimeout(timer);
  });

  expose(createFdView(P));
  expose(createFdQuick(P));
  expose(createFdOps(P));
  expose(createFdMenus(P));
  expose(createFdDrag(P));
  expose(createFdKeys(P));

  // 浮着的东西一起收（要换一屏内容、要起拖的时候）
  function closeFloat() {
    P.closeMenu(); P.closeDrop();
    if (P.ql) P.closeQuick();
    if (renaming) P.commitRename();
  }

  // 补充元数据（/api/files/meta：图片宽高、视频时长、文件夹项目数、里面有没有 .git）——服务端摸得到这个目录时才有（srvRoot）；换目录清空
  let meta = $state({});
  let metaKey = '';
  const metaOn = $derived(inBrowse && serverOps && !loading && items.length > 0);
  $effect(() => {
    const on = metaOn, p = path, root = srvRoot, key = locationId + '\x1f' + (root ?? '') + '\x1f' + p;
    return untrack(() => {
      if (key !== metaKey) { metaKey = key; meta = {}; }
      if (!on) return;
      return watchMeta(() => api.filesMeta(p, root), (m) => { if (metaKey === key) meta = { ...meta, ...m }; });
    });
  });
  const metaOf = (it) => (inBrowse && it && parentOf(it.rel) === path ? meta[it.name] || null : null);
  const durOf = (it) => { const d = metaOf(it)?.dur; return d > 0 ? fmtDur(d) : ''; };
  // 图标视图名字下面那行：正在传＝百分比，文件夹＝项目数，图片＝像素尺寸，其余＝大小
  function tileSub(it) {
    if (it.busy) return t('正在上传 {p}%', { p: Math.round(it.busy.p * 100) });
    const m = metaOf(it);
    if (it.isDir) return m?.n != null ? t('{n} 项', { n: m.n }) : '';
    if (m?.w > 0 && m?.h > 0) return `${m.w} × ${m.h}`;
    return fmtSize(it.size);
  }
  const statusNote = $derived(searching && searchTruncated ? t('结果超过 200 条，仅显示前 200 条') : !searching && mode === 'browse' && truncated ? t('文件夹内超过 2000 项，仅显示前 2000 项') : '');

  // —— 提示与撤销条（落在主区正中、状态栏上方；真发生了一件事、还能反悔时才带「撤销」）——
  let note = $state({ text: '', undo: null });
  let noteOn = $state(false);
  let noteTimer = 0;
  function showNote(text, undo, ms) {
    note = { text, undo };
    noteOn = true;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (noteOn = false), ms * M.scale);
  }
  const toast = (m) => showNote(m, null, 2400);
  const notify = (m, undo = null) => showNote(m, undo, undo ? 6000 : 2400);
  function hideNote() { clearTimeout(noteTimer); noteOn = false; }
  function runUndo() { const fn = note.undo; hideNote(); fn?.(); }
  // 倒计时那一圈：每来一条新的重画一遍
  function countdown(node) {
    const run = () => { node.getAnimations().forEach((a) => a.cancel()); node.animate([{ strokeDashoffset: 0 }, { strokeDashoffset: 50.3 }], { duration: 6000 * M.scale, fill: 'forwards' }); };
    run();
    return { update: run };
  }

  // —— 列表的补位：留下来的从旧位置滑到新位置，新来的长出来，走掉的收拢（两段式，见 fdMotion）——
  // 放在所有模块建好之后：$effect.pre 在声明时就同步跑一次，rows 依赖的东西此刻必须都在。
  const listFlip = createListFlip({
    els: () => P.itemEls(), keyOf: (el) => el.dataset.rel, order: () => rows.map((r) => r.rel),
    clip: () => (bodyEl ? P.bodyRect() : null), find: (k) => P.elOf(k),
    onEnter: (el) => { M.play(el, [{ opacity: 0, transform: view === 'grid' ? 'scale(.6)' : 'scaleY(.3)' }, { opacity: 1, transform: 'none' }], { spring: 'soft', fill: 'backwards' }); },
    onExit: (el, r, j, c) => {
      if (!ghostsEl || !hitR(r, c)) return;
      el.classList.remove('hot', 'pressed', 'opening');
      ghostIn(ghostsEl, el, r);
      M.done(M.play(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: view === 'grid' ? 'scale(.7)' : 'scaleY(.4)' }], { duration: 150, easing: M.EA.in })).then(() => el.remove());
    },
  });
  $effect.pre(() => { rows; untrack(() => listFlip.snapshot()); });
  $effect(() => { rows; untrack(() => { const moved = listFlip.play()?.moved.length; P.refocus(!moved); P.syncSbw(); P.syncEdge(); }); });
  $effect(() => () => { listFlip.destroy(); clearTimeout(noteTimer); cancelAnimationFrame(scrollRaf); });
</script>

<svelte:window onkeydown={P.onKey} />

<!-- 根节点是这一页所有玻璃的「底」：实时玻璃（菜单、透镜）和它们的装饰层平铺在这里面，中间不再隔层叠上下文 -->
<div class="fd-root wsk {dark ? 'dark fi-dark' : 'fi-light'}" class:embedded class:fd-picker={picker} class:noside={!P.sideShown}
  class:modal={anyDialog || !!P.ql} class:dragging={drag.on && P.liftRels.size > 0} class:marquee={P.marquee} class:fusing={P.fuseN > 0} class:mopen={!!P.drop?.open}
  data-view={view} data-w={P.wTier || undefined} bind:this={rootEl} role="presentation"
  oncontextmenu={(e) => e.preventDefault()} oncontextmenucapture={P.reMenu}>
  {#if picker}
    <div class="fd-pick-stage">
      {#if showSide}
        <FdSide {P} />
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="fd-split" class:off={!P.sideShown} onpointerdown={(e) => P.splitDown(e, 'side')} ondblclick={() => P.splitReset('side')}></div>
      {/if}
      <div class="fd-paper">
        <section class="fd-main" bind:this={mainEl}>
          <FdList {P} {onScroll} />
          <FdToolbar {P} />
          <FdStatus {P} />
        </section>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="fd-split" class:off={!P.peekShown} onpointerdown={(e) => P.splitDown(e, 'peek')} ondblclick={() => P.splitReset('peek')}></div>
        <FdPeek {P} />
      </div>
    </div>
    <footer class="fd-pick-foot">
      <div class="fd-pick-tgt">
        <span class="fd-pick-ic">{@html folderIconHtml(pickTarget?.name || '', 24)}</span>
        <div class="fd-pick-tx">
          <div class="fd-pick-nm">
            <b>{pickTarget?.name || rootLabel}</b>
            <span class="fd-pick-tag">{pickTarget?.isSelected ? t('已选文件夹') : t('当前目录')}</span>
          </div>
          <div class="fd-pick-path" title={pickTarget?.displayPath || ''}>{pickTarget?.displayPath || ''}</div>
        </div>
      </div>
      <div class="fd-pick-acts">
        <button type="button" class="fd-pick-btn sub-create" disabled={!inBrowse} use:liquidPress title={t('新建并选定…')} onclick={openCreatePick}>
          {@html ln('folderAdd', 15)}<span>{t('新建并选定…')}</span>
        </button>
        <button type="button" class="fd-pick-btn" use:liquidPress onclick={() => onClosePicker?.()}>{t('取消')}</button>
        <button type="button" class="fd-pick-btn prom" class:hot={drag.on && !drag.phase && drag.overKey === 'fd-pick-foot'}
          disabled={!pickTarget?.abs} use:liquidPress use:dropZone={pickFootZone} onclick={confirmPick}>
          {@html ln('folderCheck', 15, 1.9)}<span>{ctaVerb || t('选为工作空间')}</span><kbd>Ctrl+↵</kbd>
        </button>
      </div>
    </footer>
  {:else}
    <!-- 侧栏：通用（会话目录 / 最近）+ 位置。无论挂在哪个会话、起点在哪个盘，都是同一份全盘位置。窄了自动收起，入口挪到工具栏上的位置下拉 -->
    {#if showSide}
      <FdSide {P} />
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="fd-split" class:off={!P.sideShown} onpointerdown={(e) => P.splitDown(e, 'side')} ondblclick={() => P.splitReset('side')}></div>
    {/if}

    <div class="fd-paper">
      <!-- 主区里的先后就是叠放的先后：列表 → 滚动边缘效果 → 表头 → 工具栏 → 状态栏（容器都不带 z-index） -->
      <section class="fd-main" bind:this={mainEl}>
        <FdList {P} {onScroll} />
        <FdToolbar {P} />
        <FdStatus {P} />
      </section>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="fd-split" class:off={!P.peekShown} onpointerdown={(e) => P.splitDown(e, 'peek')} ondblclick={() => P.splitReset('peek')}></div>
      <FdPeek {P} />
    </div>
  {/if}

  <FdMenus {P} />
  <FdQuickLook {P} />
  <FdDialogs {P} />

  <div class="fd-note wg wg-cap wg-frost" class:on={noteOn} class:undo={!!note.undo} role="status" aria-live="polite">
    {#if note.undo}<svg class="cd" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" transform="rotate(-90 10 10)" stroke-dasharray="50.3" use:countdown={note} /></svg>{/if}
    <span class="tx">{note.text}</span>
    {#if note.undo}<button type="button" onclick={runUndo}>{t('撤销')}</button>{/if}
  </div>

  {#if !nativeFs}
    <input class="fd-hidden-input" bind:this={P.fileUploadInput} type="file" multiple onchange={P.onUploadPick} />
    <input class="fd-hidden-input" bind:this={P.dirUploadInput} type="file" webkitdirectory multiple onchange={P.onUploadPick} />
  {/if}
</div>
