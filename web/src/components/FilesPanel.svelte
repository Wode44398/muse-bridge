<script>
  // 工作空间（文件管理）· 手机（触屏）形态。设计＝bridge build/bridge前端设计/workspace-redesign-demo（2026-12-02 定稿）：
  // 墨与象牙的外框（四个分页共用，不带哪一家的颜色），浮着的是液态玻璃、底下是纸；每一处状态切换都是「同一批东西在动」。
  // 数据＝真实接 /api/files*（admin=vault，user=沙箱）；admin 另有电脑位置（主目录与各盘符，见 cloudLocs）。
  //
  // 这个文件只做编排：状态、把各块接起来、顶栏 / 底栏 / 浮层的摆放。实现在 files/panel/ 下——
  //   panelPages   页栈（进出文件夹、取列表、骨架、FLIP、横拖返回、下拉刷新）
  //   panelDrag    手势（按压 → 浮起 → 菜单 / 拖走）、落点、选择器的拖进底栏、桌面壳原生拖出、从系统拖文件进来
  //   panelOps     文件操作（改名 / 删除 / 新建 / 移动复制 / 压缩 / 分享 / 发给 AI / 上传下载 / 撤销）
  //   panelView    预览与缩略图     panelMenus  各处菜单里排什么     panelLook / panelFx  纯展示件与一次性小动作
  //   PanelBody    页栈里每一页的内容     PanelMenu  菜单里的内容     PanelSheets  表单页     PanelTransfers  传输列表
  //
  // 形态：独立分页 / 内嵌工作台（onExit、hostChrome、theme）/ 分享只读 readonly / 快照访客 guest / 新建项目选择器 picker
  //      / 手机本地 SAF / 这台电脑 pcLocal / 桌面壳原生位置 desktopNative。
  import { uiConfirm } from '../lib/dialogs.js';
  import { joinAbs } from '../lib/dragOut.js';
  import { flushSync, onMount, setContext, tick, untrack } from 'svelte';
  import MorphMenu from './ios27/MorphMenu.svelte';
  import { lensStrip } from '../lib/liquid/strip.js';
  import { isEn, locale, t, tr } from '../lib/i18n.js';
  import { me, rootScreen, ui } from '../lib/state.svelte.js';
  import { api } from '../lib/api.js';
  import { downloads } from '../lib/downloads.svelte.js';
  import { uploads } from '../lib/uploads.svelte.js';
  import { pushBackLayer, PASS } from '../lib/nav.js';
  import { openPreview as openPreviewRaw } from '../lib/preview.svelte.js';
  import { extOf, iconKindOf } from '../lib/fileKinds.js';
  import { loadSortPref, loadViewPrefs, saveSortPref, saveViewPrefs, withView } from '../lib/fileGrid.js';
  import { hasLocalCopy, hasLocalDelete, hasLocalFs, hasLocalMove, hasLocalRename, hasLocalRoot, hasMultiRoot, hasOpenWith, hasShare, localRootName, localRoots, pickLocalRoot, removeLocalRoot, requestAllFiles } from '../lib/localfs.js';
  import { hasNativeWorkspaceOps, hasPcLocalFs, isNativeDesktop, nativeLocLocalOnly, nativeWorkspaceAddLocation, nativeWorkspaceInspect, nativeWorkspaceLocations, nativeWorkspaceRelease, nativeWorkspaceRemoveLocation, nativeWorkspaceReveal, nativeWorkspaceSearch, nativeWorkspaceThumbnail, onNativeWorkspaceChanged } from '../lib/nativeDesktop.js';
  import { onAgentFs, onAgentGoto, reportUi } from '../lib/uiReport.js';
  import { drag, dropZone, haptic } from '../lib/dragdrop.svelte.js';
  import { makeFileComparator, nextSort, normalizeFileQuery } from '../lib/files-business.js';
  import { kindOf } from '../lib/files/common.js';
  import { shouldRefreshCloudFilesOnVisible } from '../lib/files/fsBroadcast.js';
  import { AiSend } from '../lib/files/aiSend.svelte.js';
  import { recallLocs, rememberLocs } from '../lib/files/lastSeen.js';
  import { saveWsSession, takeWsSession, claimInitialOpen } from '../lib/files/wsSession.js';
  import M from '../lib/files/wsMotion.js';
  import './files/wsInk.css';
  import './files/wsGlass.css';
  import './files/wsThumb.css';
  import './files/panel/panel.css';
  import { ln, locGlyph, locIconOf, locLabel, resolveStart, winAbs } from './files/panel/panelLook.js';
  import { roll, swapText } from './files/panel/panelFx.js';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { glassBtn, glassRow } from './files/panel/panelGlass.js';
  import { estMenuH } from './files/panel/panelUndo.js';
  import { createPanelPages } from './files/panel/panelPages.svelte.js';
  import { createPanelDrag } from './files/panel/panelDrag.svelte.js';
  import { createPanelOps } from './files/panel/panelOps.svelte.js';
  import { createPanelView } from './files/panel/panelView.svelte.js';
  import { createPanelMenus } from './files/panel/panelMenus.svelte.js';
  import PanelBody from './files/panel/PanelBody.svelte';
  import PanelMenu from './files/panel/PanelMenu.svelte';
  import PanelSheets from './files/panel/PanelSheets.svelte';
  import PanelTransfers from './files/panel/PanelTransfers.svelte';
  import PickerBottomBar from './files/panel/PickerBottomBar.svelte';

  const BASE = import.meta.env.BASE_URL;

  // readonly = 公开分享只读模式：隐藏所有写操作入口，只留浏览 + 预览 + 下载。服务端对 share 身份写接口也一律 401。
  // onExit：内嵌宿主（Claude 工作台把本页整体挂进右侧栏）传入——根部返回时交还宿主，并跳过全局 closer 注册。
  // guest = 聊天快照访客（/c/ 链接，工作台内嵌）：文件读写照常（服务端已把 cwd 锁死在快照桶），
  //   但去掉「不属于这个身份」的入口——手机本地切换、分享链接铸造、发送给 AI。
  // picker = 工作空间文件夹选择器形态：保留完整文件管理能力（复制/副本/改名/移动/删除/压缩/预览/搜索/视图排序/多选/撤销/拖拽），
  //   底部改用单行液态玻璃融球底栏（PickerBottomBar），支持三种选定方式：进入目录点底栏主钮 / 长按或「···」顶行 / 拖进底栏落点坞。
  // hostChrome：宿主自带标题行 / 收起钮——顶栏返回键只管「上一级」，到了最上层就不出。
  const {
    readonly = false, guest = false, onExit = null, theme = '', workspaceRoot = '', rootName = '',
    initialPath = null, initialOpen = '', previewHost = '', sessionKey = '',
    picker: wsPick = false, pickerLocations = [], pickerLocationId = '', pickerRecents = [],
    pickerTitle = '', ctaVerb = '', shortVerb = '',
    onPick: onPickWs = null, onClosePicker = null,
    hostChrome = false,
  } = $props();
  // P：本页状态与动作的视图（getter / setter 直通下面的状态），交给拆出去的逻辑模块与子组件；
  // 模块各自的状态与动作建好后也挂到 P 上（expose），彼此都经 P 互相够得着。
  const P = {
    get BASE() { return BASE; },
    get absOfRel() { return absOfRel; },
    get absOk() { return absOk; },
    get addDesktopLocation() { return addDesktopLocation; },
    get ai() { return ai; },
    get atPcLoc() { return atPcLoc; },
    get backEnd() { return pages.backEnd; },
    get backMove() { return pages.backMove; },
    get backStart() { return pages.backStart; },
    get canOpenWith() { return canOpenWith; },
    get canSelect() { return canSelect; },
    get canShare() { return canShare; },
    get closeItemMenu() { return closeItemMenu; },
    get cloudLoc() { return cloudLoc; },
    get cloudLocId() { return cloudLocId; },
    get cloudLocs() { return cloudLocs; },
    get cloudRoot() { return cloudRoot; },
    get convAbs() { return convAbs; },
    get convName() { return convName; },
    get createPickDlg() { return createPickDlg; }, set createPickDlg(v) { createPickDlg = v; },
    get ctaVerb() { return ctaVerb; },
    get desktopExtra() { return desktopExtra; },
    get desktopLocationId() { return desktopLocationId; },
    get desktopLocations() { return desktopLocations; },
    get desktopMatches() { return desktopMatches; },
    get desktopNative() { return desktopNative; },
    get doPickAll() { return doPickAll; },
    get doPickLocal() { return doPickLocal; },
    get doRemove() { return doRemove; },
    get doReselect() { return doReselect; },
    get enterDir() { return enterDir; },
    get enterSelect() { return enterSelect; },
    get estMenuH() { return estMenuH; },
    get exitSelect() { return exitSelect; },
    get fenced() { return fenced; },
    get fetchPage() { return pages.fetchPage; },
    get loadMore() { return pages.loadMore; },
    get fileInput() { return fileInput; },
    get goConv() { return goConv; },
    get goLocal() { return goLocal; },
    get goPcLoc() { return goPcLoc; },
    get gotoDlg() { return gotoDlg; }, set gotoDlg(v) { gotoDlg = v; },
    get guest() { return guest; },
    get haptic() { return haptic; },
    get hydrateDesktopThumbs() { return hydrateDesktopThumbs; },
    get infoItem() { return infoItem; }, set infoItem(v) { infoItem = v; },
    get infoLocation() { return infoLocation; },
    get isLocal() { return isLocal; },
    get itemRel() { return itemRel; },
    get items() { return pages.top?.items ?? []; }, set items(v) { if (pages.top) pages.top.items = v; },
    get jumpToAbs() { return jumpToAbs; },
    get layerEl() { return layerEl; },
    get listMeta() { return pages.top?.listMeta; },
    get load() { return load; },
    get localAvail() { return localAvail; },
    get localOps() { return localOps; },
    get localPicked() { return localPicked; },
    get localPicking() { return localPicking; },
    get menu() { return menu; }, set menu(v) { if (!v) closeItemMenu('pick'); },
    get menuHl() { return menuHl; },
    get menuOpen() { return menuOpen; },
    get meta() { return pages.top?.meta ?? {}; },
    get morphView() { return pages.morphView; },
    get multiRoot() { return multiRoot; },
    get navBusy() { return pages.navBusy; },
    get offerUndo() { return offerUndo; },
    get onPcHome() { return onPcHome; },
    get onPickWs() { return onPickWs; },
    get onRefresh() { return onRefresh; },
    get openBtnMenu() { return openBtnMenu; },
    get openCreatePickDlg() { return openCreatePickDlg; },
    get openGotoDlg() { return openGotoDlg; },
    get openItemMenu() { return openItemMenu; },
    get openPreview() { return openPreview; },
    get openSearch() { return openSearch; },
    get overlayOpen() { return overlayOpen; },
    get pageMount() { return pages.pageMount; },
    get path() { return pages.top?.path ?? ''; },
    get pcAvail() { return pcAvail; },
    get pcHome() { return pcHome; },
    get pcLocAbs() { return pcLocAbs; },
    get pcLocal() { return pcLocal; },
    get pendingUps() { return pendingUps; },
    get pickWs() { return pickWs; },
    get pickerLocationId() { return pickerLocationId; },
    get pickerLocations() { return pickerLocations; },
    get pickerRecents() { return pickerRecents; },
    get popTo() { return popTo; },
    get preview() { return preview; }, set preview(v) { preview = v; },
    get q() { return q; },
    get query() { return query; },
    get readonly() { return readonly; },
    get reflow() { return pages.reflow; },
    get removeDesktopLocation() { return removeDesktopLocation; },
    get removePcLoc() { return removePcLoc; },
    get revealPcLoc() { return revealPcLoc; },
    get rootEl() { return rootEl; },
    get rootIcon() { return rootIcon; },
    get rootLabel() { return rootLabel; },
    get runCreatePickDlg() { return runCreatePickDlg; },
    get runGotoDlg() { return runGotoDlg; },
    get rootMap() { return rootMap; },
    get rootSnapshotOk() { return rootSnapshotOk; },
    get roots() { return roots; },
    get scoped() { return scoped; },
    get scroller() { return pages.top?.sc || null; },
    get searchBusy() { return desktopSearchBusy || srvSearchBusy; },
    get segLabel() { return segLabel; },
    get selectCloudLoc() { return selectCloudLoc; },
    get selectDesktopLocation() { return selectDesktopLocation; },
    get selected() { return selected; },
    get selectedItems() { return selectedItems; },
    get selecting() { return selecting; },
    get setSort() { return setSort; },
    get setView() { return setView; },
    get shareDlg() { return shareDlg; }, set shareDlg(v) { shareDlg = v; },
    get showCloudLocs() { return showCloudLocs; },
    get showFiles() { return pages.top?.showFiles ?? []; },
    get showFolders() { return pages.top?.showFolders ?? []; },
    get showHidden() { return showHidden; },
    get shown() { return pages.shown; },
    get sortCmp() { return sortCmp; },
    get sortPref() { return sortPref; },
    get srvMatches() { return srvMatches; },
    get stack() { return pages.stack; },
    get tasks() { return tasks; }, set tasks(v) { tasks = v; },
    get title() { return pages.top?.title ?? rootLabel; },
    get toast() { return toast; },
    get toggleHidden() { return toggleHidden; },
    get toggleSel() { return toggleSel; },
    get top() { return pages.top; },
    get viaViewer() { return viaViewer; },
    get viewMode() { return pages.top?.viewMode ?? 'list'; },
    get viewPrefs() { return viewPrefs; },
    get ws() { return ws; },
    get wsPick() { return wsPick; },
    get xfers() { return xfers; },
    get zipDlg() { return zipDlg; }, set zipDlg(v) { zipDlg = v; },
  };
  const expose = (o) => Object.defineProperties(P, Object.getOwnPropertyDescriptors(o));
  // 内嵌态的文件预览 / 编辑也留在侧栏（host:'dock' → 侧栏内嵌 MediaViewer 实例接管，不再全屏）；独立分页与选择器维持全屏（压在弹窗 z:96 之上）
  const openPreview = (items, idx, opts = {}) => openPreviewRaw(items, idx, { host: previewHost || (onExit && !wsPick ? 'dock' : 'app'), ...opts });
  const embeddedUi = $derived(!wsPick && (Boolean(onExit) || previewHost === 'dock'));
  // 明暗：宿主强制档（theme）优先，否则跟全站 data-theme。ios27 套件（MorphMenu / Sheet / Alert…）按这个上下文挑材质，ink＝墨色强调
  const iosDark = $derived(theme === 'dark' || (theme !== 'light' && ui.theme !== 'light'));
  setContext('ios27', { get dark() { return iosDark; }, ink: true });
  let rootW = $state(390);
  let rootEl = $state();           // 根元素：浮起来的东西、菜单都按它的局部坐标摆（内嵌时外层带 transform，fixed 的包含块是容器）
  let layerEl = $state();          // 浮起的克隆、走掉的留影、+N 放在这一层

  // —— 电脑位置（admin 的整机访问）——
  // /api/project/locations 给出 工作空间 + 主目录 + 各盘符（授权边界仍由服务端判——普通用户只拿到自己那一条）。
  // 选中「工作空间」时 cloudRoot=''，走身份根；其余位置把绝对路径当 ws 交给 /api/files*。桌面壳走主进程的原生位置，不在这里。
  // workspaceRoot（内嵌工作台按会话目录挂载时的绝对路径）是【起点】不是围栏：挂载时按绝对路径落进【最深】的那个位置；
  // 哪个位置都不含它（非 admin 越界、位置没拉到）才退回老形态：以 ws 为根（fenced）。选择器复用传入的 pickerLocations（含 Dimensio Projects）。
  const LOC_CACHE = (window.__bridgeFilesLocs ||= { list: me.kind === 'admin' ? recallLocs() : null });
  const initPickLocs = untrack(() => (wsPick ? (pickerLocations || []).filter((l) => l && l.id && l.path) : null));
  let cloudLocs = $state(initPickLocs ? initPickLocs : (me.kind === 'admin' ? LOC_CACHE.list || [] : []));
  let cloudLocId = $state(untrack(() => (wsPick && (pickerLocationId || initPickLocs?.[0]?.id)) || 'ws'));
  const cloudLoc = $derived(cloudLocs.find((l) => l.id === cloudLocId) || cloudLocs[0] || null);
  // 挂载时拍下（宿主换 ws 会按 key 重挂）；卸载后不再回读 props
  const isWsPickInit = untrack(() => !!wsPick);
  const startRoot = untrack(() => workspaceRoot);
  const canStart = untrack(() => !!startRoot && !readonly && !guest && !wsPick);
  let fenced = $state(isWsPickInit ? !(initPickLocs && initPickLocs.length > 0) : !!startRoot);  // true＝以 startRoot 为根的老形态（起点尚未 / 无法落进某个位置）
  const cloudRoot = $derived(fenced ? startRoot : (cloudLoc && cloudLoc.id !== 'ws' ? cloudLoc.path : ''));
  const atPcLoc = $derived(!fenced && !!cloudRoot && !desktopNative);   // 此刻在「电脑位置」里，而不是身份工作空间
  const scoped = (url) => cloudRoot ? url + (url.includes('?') ? '&' : '?') + 'ws=' + encodeURIComponent(cloudRoot) : url;
  // 进页默认落在身份工作空间根目录时，可以先摆上次的快照（冷开第一帧就有内容）
  const rootSnapshotOk = untrack(() => !workspaceRoot && !readonly && !wsPick && !(isNativeDesktop() && hasNativeWorkspaceOps()));

  // —— 在哪：服务器（cloud）/ 这台手机（SAF）/ 这台电脑（桌面客户端连远端服务端时的本机文件夹）——
  let ws = $state('cloud');
  const localAvail = $derived(!fenced && !wsPick && hasLocalFs()); // 围栏/选择器形态不混入手机 SAF 位置
  const pcAvail = $derived(!fenced && !readonly && !guest && !wsPick && isNativeDesktop() && hasPcLocalFs());
  const pcLocal = $derived(ws === 'local' && pcAvail);
  const isLocal = $derived(ws === 'local' && !pcLocal);   // 手机本地 SAF
  const canOpenWith = hasOpenWith(); // 原生「打开方式」可用（离线 apk 壳内）
  const canShare = hasShare();       // 原生「分享」可用（同上）
  // 本地写操作能力（新 apk 原生接口）：旧 apk 缺哪个就隐藏哪个菜单项
  const localOps = { del: hasLocalDelete(), rename: hasLocalRename(), move: hasLocalMove(), copy: hasLocalCopy() };
  const multiRoot = hasMultiRoot();  // 新 apk（支持多个本地位置）；旧 apk=false 走单根旧流程
  let localPicked = $state(false);   // 本地工作空间已有 ≥1 个位置
  let localPicking = $state(false);
  let roots = $state([]);            // 本地位置列表 [{id,name,mode}]
  const rootMap = $derived(Object.fromEntries(roots.map((r) => [r.id, r.name]))); // 根 id → 显示名
  const desktopNative = $derived(!wsPick && (pcLocal || (isNativeDesktop() && !workspaceRoot && !readonly && !guest && hasNativeWorkspaceOps())));
  let desktopLocationId = $state('primary');
  let desktopLocations = $state([]);
  let pcLocAbs = $state({});         // 位置 id → 绝对路径（位置主页的副标题）
  const desktopLocation = $derived(desktopLocations.find((item) => item.id === desktopLocationId));
  // 服务端不认识的原生位置（额外授权位置 / 这台电脑）：分享链接、解压、服务端压缩这些要服务端摸文件的动作都没有
  const desktopExtra = $derived(desktopNative && nativeLocLocalOnly(desktopLocationId));
  const cloudLocsOn = $derived(!fenced && !readonly && !guest);   // 这一形态有没有「电脑位置」这回事
  const showCloudLocs = $derived(cloudLocsOn && !desktopNative && cloudLocs.length > 1);
  const convAbs = $derived((canStart || (wsPick && !!startRoot && !!resolveStart(cloudLocs, startRoot))) && !fenced ? startRoot : '');
  const convName = $derived(convAbs ? (String(convAbs).split(/[\\/]/).filter(Boolean).pop() || convAbs) : '');

  // 「发送给 AI」选目标的状态与流程（lib/files/aiSend.svelte.js，与电脑版共用）；素材怎么备见 panelOps
  const ai = new AiSend({ kindOf, material: (it, direct) => P.aiMaterial(it, direct), readText: (it) => P.aiTextContent(it), toast: (m) => toast(tr(m)) });

  // —— 显示方式与排序（lib/fileGrid.js）：两端共用一份偏好；排序规则与电脑版、服务端列表、查看器画廊同一套 ——
  let viewPrefs = $state(loadViewPrefs());
  let sortPref = $state(loadSortPref());
  const HID_KEY = 'bridge.files.showHidden';
  let showHidden = $state((() => { try { return localStorage.getItem(HID_KEY) === '1'; } catch { return false; } })());
  // 种类排序：先按图标大类（图片 / 视频 / 文稿 / 表格…），同类再按扩展名
  const sortCmp = $derived(makeFileComparator({ ...sortPref, locale: locale(), typeOf: (it) => iconKindOf(it.name) + '.' + extOf(it.name) }));

  // —— 搜索：底下那条搜索框一直在；敲的字隔 90ms 落到列表上（结果的增减走 FLIP）——
  let query = $state('');          // 已经落到列表上的搜索词
  let draft = $state('');          // 输入框里的字
  let searching = $state(false);
  let searchEl = $state();
  const q = $derived(normalizeFileQuery(query));
  let desktopMatches = $state([]);
  let desktopSearchBusy = $state(false);
  let srvMatches = $state(null);     // 服务端筛出来的结果；null＝这次搜索没走服务端
  let srvSearchBusy = $state(false);

  let selecting = $state(false);
  let selected = $state(new Set());
  let infoItem = $state(null);     // 「显示简介」
  let preview = $state(null);      // 接不住的类型的兜底预览（压缩包等）
  let shareDlg = $state(null);     // 分享链接设置 { item, items, pwOn, password, ttl, busy, result }
  let zipDlg = $state(null);       // 压缩选项
  let createPickDlg = $state(null);// 选择器：新建并直接选为工作空间 { name, parentAbs, busy, err }
  let gotoDlg = $state(null);      // 选择器：直达路径 { value, placeholder, busy, err }
  let addOpen = $state(false);     // 选择器：底部液态玻璃融球「添加」菜单是否展开
  let morphActive = $state(false); // 选择器：PickerBottomBar 是否正在跑 MorphGlass 实时折射
  let pickFocusSearch = null;
  let tasks = $state([]);          // 分享页的跟踪下载（传输面板；上传行在 uploads 引擎里）
  let fileInput = $state();

  // —— 页栈 ——
  const pages = createPanelPages(P);
  const pcHome = $derived(pcLocal && pages.top?.kind === 'pchome');
  const rootLabel = $derived(readonly ? t('分享空间') : isLocal ? (multiRoot ? t('这台手机') : localRootName())
    : (tr(desktopLocation?.name) || (fenced ? tr(rootName) : '') || (atPcLoc ? locLabel(cloudLoc) : '') || t('工作空间')));   // rootName 出自服务端：显示点兜 tr()
  // 路径首段（本地多根时是根 id）翻译成显示名；其余段原样
  const segLabel = (s, i) => (isLocal && multiRoot && i === 0 ? (rootMap[s] || s) : s);
  const itemRel = (item) => item?.rel || (P.path ? P.path + '/' + item.name : item?.name || '');
  const canSelect = $derived(!readonly && !(desktopNative && !!q) && !!pages.top && !pages.top.isHome);

  // —— 导航（实现在 panelPages；这里只是进出时顺手收掉搜索 / 多选）——
  const load = (p, o) => pages.load(p, o);
  function enterDir(item, el) { if (addOpen) addOpen = false; if (searching || query) closeSearch(true); pages.enterDir(item, el); }
  function popTo(depth) { if (addOpen) addOpen = false; if (searching || query) closeSearch(true); if (selecting) exitSelect(); pages.popTo(depth); }
  function onPcHome() { if (selecting) exitSelect(); closeSearch(true); }
  function onRefresh(pg) { if (isLocal && multiRoot) refreshRoots(); return pages.fetchPage(pg, { quiet: true }); }
  // 切电脑位置（p = 在那个位置里直接去的相对路径，agent 的 goto 用）。多选 / 搜索都属于上一个位置，一并收掉
  function selectCloudLoc(id, p = '') {
    if (addOpen) addOpen = false;
    if (!cloudLocs.some((l) => l.id === id)) id = cloudLocs[0]?.id || 'ws';
    if (ws !== 'cloud' || id !== cloudLocId) {
      if (selecting) exitSelect();
      closeSearch(true);
      ws = 'cloud'; cloudLocId = id;
      return pages.reset(p);
    }
    return load(p);
  }
  function goConv() {
    const hit = resolveStart(cloudLocs, convAbs);
    if (hit) selectCloudLoc(hit.loc.id, hit.rel);
  }
  async function jumpToAbs(abs) {
    const raw = String(abs || '').trim();
    if (!raw) return false;
    const hit = resolveStart(cloudLocs, raw);
    if (!hit) { toast(t('「{path}」不在可访问的位置里', { path: raw })); return false; }
    const root = hit.loc.id === 'ws' ? '' : hit.loc.path;
    try {
      await api.files(hit.rel, root);
    } catch (e) {
      toast(t('无法打开该路径：{reason}', { reason: tr(e?.body?.error || e?.message || '') }));
      return false;
    }
    await selectCloudLoc(hit.loc.id, hit.rel);
    return true;
  }
  function openCreatePickDlg() {
    addOpen = false;
    createPickDlg = { name: '', parentAbs: absOk ? curAbs : displayCurPath, busy: false, err: '' };
  }
  async function runCreatePickDlg() {
    const d = createPickDlg;
    if (!d || d.busy) return;
    const name = d.name.trim();
    if (!name) return;
    if (/[\\/]/.test(name) || name === '.' || name === '..') { d.err = t('文件夹名不能包含斜杠或点路径'); return; }
    d.busy = true; d.err = '';
    const dir = P.path;
    try {
      await api.mkdir(dir, name, cloudRoot);
    } catch (e) {
      d.busy = false;
      d.err = tr(e?.body?.error || e?.message) || t('新建失败');
      return;
    }
    const targetAbs = absOfRel(dir ? dir + '/' + name : name);
    createPickDlg = null;
    if (targetAbs) onPickWs?.(targetAbs);
    else await load(dir);
  }
  function openGotoDlg() {
    addOpen = false;
    gotoDlg = { value: absOk ? curAbs : P.path, placeholder: absOk ? (curAbs || 'E:\\Projects') : t('例如 docs/api'), busy: false, err: '' };
  }
  async function runGotoDlg() {
    const d = gotoDlg;
    if (!d || d.busy) return;
    const raw = d.value.trim();
    if (!raw) return;
    d.busy = true; d.err = '';
    let targetLoc = cloudLoc;
    let targetRel = '';
    const isAbsInput = /^([A-Za-z]:|\\\\|\/)/.test(raw);
    if (isAbsInput) {
      const hit = resolveStart(cloudLocs, raw);
      if (!hit) { d.busy = false; d.err = t('不在当前账号已授权的位置内'); return; }
      targetLoc = hit.loc;
      targetRel = hit.rel;
    } else {
      const cleaned = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (cleaned.split('/').some((s) => s === '..')) { d.busy = false; d.err = t('路径不能包含 ..'); return; }
      targetRel = cleaned;
    }
    const root = targetLoc && targetLoc.id !== 'ws' ? targetLoc.path : '';
    try {
      await api.files(targetRel, root);
    } catch (e) {
      d.busy = false;
      d.err = tr(e?.body?.error || e?.message) || t('文件夹不存在或无权访问');
      return;
    }
    gotoDlg = null;
    if (targetLoc) await selectCloudLoc(targetLoc.id, targetRel);
    else await load(targetRel);
  }
  function goUpPicker() {
    if (addOpen) { addOpen = false; return; }
    if (searching || query) { closeSearch(); return; }
    if (selecting) { exitSelect(); return; }
    if (deep) { pages.popTo(pages.stack.length - 2); return; }
    if (parentHit) selectCloudLoc(parentHit.loc.id, parentHit.rel);
  }
  function closePicker() { (onClosePicker || onExit)?.(); }
  // 位置根之上的上级（D:\Notes 工作空间根 → D:\Notes 落进 E 盘），落不进任何位置＝null
  const parentHit = $derived.by(() => {
    if (pages.stack.length > 1 || isLocal || !cloudLocsOn || desktopNative || !cloudLoc?.path) return null;
    const s = String(cloudLoc.path).replace(/[\\/]+$/, '');
    const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    if (i < 0) return null;
    let up = s.slice(0, i);
    if (/^[A-Za-z]:$/.test(up)) up += '\\';
    else if (!up) up = '/';
    return resolveStart(cloudLocs, up);
  });
  const deep = $derived(pages.stack.length > 1);
  // hostChrome 下返回键出不出：还有地方可退（搜索 / 多选 / 子目录 / 位置根之上）才出
  const canBack = $derived(searching || selecting || deep || Boolean(parentHit));
  const showBack = $derived(hostChrome ? canBack : !readonly || deep);
  function goHome() {
    if (onExit) { onExit(); return; }   // 内嵌在 Claude 工作台里：根部返回=回工作台菜单
    ui.screen = rootScreen();           // 单 agent 模式没有主页：回那一页
  }
  // 浮着的东西、搜索、多选：开着哪样就收哪样（一次一样，最上面的先收）。收了回 true
  function closeInner() {
    if (createPickDlg) { if (!createPickDlg.busy) createPickDlg = null; return true; }
    if (gotoDlg) { if (!gotoDlg.busy) gotoDlg = null; return true; }
    if (ai.item) { if (ai.view === 'chat') ai.chatBack(); else if (ai.view === 'video') ai.view = 'studio'; else if (ai.view === 'studio') ai.view = 'root'; else ai.item = null; return true; }
    if (infoItem) { infoItem = null; return true; }
    if (P.picker) { P.picker = null; return true; }
    if (preview) { preview = null; return true; }
    if (menu) { closeItemMenu(); return true; }
    if (bmenu) { bmenu = null; return true; }
    if (addOpen) { addOpen = false; return true; }
    if (zipDlg) { P.closeZipDlg(); return true; }
    if (shareDlg) { shareDlg = null; return true; }
    if (P.renaming) { P.endRename('esc'); return true; }
    if (transferOpen) { transferOpen = false; return true; }
    if (searching || query) { closeSearch(); return true; }
    if (selecting) { exitSelect(); return true; }
    return false;
  }
  // 顶栏返回键：先收浮着的，再退搜索 / 多选，再一级级往外退（和系统返回是同一个出页动画），到根再回主页
  export function back() {
    if (closeInner()) return;
    if (deep) { pages.popTo(pages.stack.length - 2); return; }
    if (wsPick) { closePicker(); return; }
    // 内嵌在工作台里：返回键就是「上一级」——位置根之上还有父目录就换进含它的位置，到顶即止（收起交给宿主）
    if (hostChrome) { if (parentHit) selectCloudLoc(parentHit.loc.id, parentHit.rel); return; }
    // 电脑位置的根：独立分页先回「工作空间」再回主页；内嵌在工作台里直接交还宿主
    if (atPcLoc && !isLocal && !onExit) { selectCloudLoc('ws'); return; }
    if (readonly) return;   // 分享页没有主页可回
    goHome();
  }
  // —— 系统返回（安卓返回键 / 侧滑）——
  // 三种形态同一套：这一页里还有一步可退的时候才占一层返回——浮着的东西、搜索 / 多选、人自己走进去的那几级文件夹
  // （walkedIn：只退到进来的地方为止，见 panelPages 的 base）。退到头就不占了，外面那层接手：
  // 内嵌在工作区里 = 收起工作区；选择器 = 关掉选择器；独立分页 = 回主页（电脑位置的根先回「工作空间」）。
  // 和顶栏返回键不是一回事：那颗键在工作区里是「上一级」，可以一路走到会话目录外面去；返回键不该把人带到比进来的地方更上面。
  const walkedIn = $derived(pages.stack.length > pages.base);
  const innerOpen = $derived(Boolean(createPickDlg || gotoDlg || ai.item || infoItem || P.picker || preview || menu || bmenu || addOpen
    || zipDlg || shareDlg || P.renaming || transferOpen || searching || query || selecting));
  const pcRootFirst = $derived(!onExit && !wsPick && atPcLoc && !isLocal);
  const sysBackable = $derived(innerOpen || walkedIn || pcRootFirst);
  function sysBack() {
    if (closeInner()) return;
    if (walkedIn) { pages.popTo(pages.stack.length - 2); return; }
    if (pcRootFirst) { selectCloudLoc('ws'); return; }
    return PASS;
  }
  $effect(() => { if (sysBackable) return pushBackLayer(sysBack, { name: 'files' }); });

  // —— 这台手机 / 这台电脑 ——
  function refreshRoots() { roots = multiRoot ? localRoots() : []; }
  // o.home：去位置主页（管理位置）；本来就在那一侧时也照去
  function pickWs(w, o = {}) {
    if (w === ws && !o.home) return;
    if (selecting) exitSelect();
    closeSearch(true);
    if (w === 'local' && pcAvail) {
      // 电脑客户端连远端服务端：「这台电脑」先到位置主页（同手机本地的「本地位置」）
      ws = 'local';
      refreshDesktopLocations();
      pages.reset('', { home: true });
      return;
    }
    if (w === 'local') {
      if (!localAvail) { toast(t('本地工作空间需在手机 App 内使用')); return; }
      ws = 'local';
      if (multiRoot) { refreshRoots(); localPicked = roots.length > 0; }
      else localPicked = hasLocalRoot();   // 旧 apk 单根：直接进
      pages.reset('');
      return;
    }
    ws = 'cloud'; pages.reset('');
  }
  function goLocal(rootId) {
    if (selecting) exitSelect();
    closeSearch(true);
    if (ws !== 'local') { ws = 'local'; refreshRoots(); }
    localPicked = true;
    pages.reset(rootId);
  }
  function goPcLoc(id) {
    if (selecting) exitSelect();
    closeSearch(true);
    ws = 'local'; desktopLocationId = id;
    pages.reset('');
  }
  // 追加一个手机文件夹为新位置（新旧 apk 通用；新 apk 会追加、旧 apk 覆盖单根）
  async function doPickLocal() {
    if (localPicking) return;
    localPicking = true;
    const ok = await pickLocalRoot();
    localPicking = false;
    if (multiRoot) { refreshRoots(); if (roots.length) { localPicked = true; pages.reset(''); } }
    else if (ok) { localPicked = true; pages.reset(''); }
  }
  // 授权整个手机存储（作为一个「整机」位置）
  async function doPickAll() {
    if (localPicking) return;
    localPicking = true;
    const ok = await requestAllFiles();
    localPicking = false;
    if (multiRoot) { refreshRoots(); if (roots.length) { localPicked = true; pages.reset(''); } }
    else if (ok) { localPicked = true; pages.reset(''); }
  }
  // 重新选择：开选择器选新的，选到了才替换旧位置（取消则原位置保留）
  async function doReselect(root) {
    if (localPicking) return;
    localPicking = true;
    const before = new Set(roots.map((r) => r.id));
    await pickLocalRoot();
    localPicking = false;
    refreshRoots();
    if (roots.some((r) => !before.has(r.id))) { removeLocalRoot(root.id); refreshRoots(); }
    localPicked = roots.length > 0;
    pages.reset('');
  }
  // 移除一个位置（不删手机上的文件）
  async function doRemove(root) {
    if (!(await uiConfirm(t('移除「{name}」？', { name: root.name }), { detail: t('不会删除手机上的文件。'), okLabel: isEn() ? t('移除') : undefined }))) return;
    removeLocalRoot(root.id);
    refreshRoots();
    localPicked = roots.length > 0;
    pages.reset('');
  }
  async function refreshDesktopLocations() {
    try { desktopLocations = await nativeWorkspaceLocations(); } catch {}
    if (!pcAvail) return;
    // 这台电脑主页的副标题＝各位置的完整路径（同一个 inspect 口子，按 id 记住）
    for (const loc of desktopLocations) {
      if (pcLocAbs[loc.id]) continue;
      nativeWorkspaceInspect('', loc.id).then((r) => { if (r?.absolutePath) pcLocAbs = { ...pcLocAbs, [loc.id]: r.absolutePath }; }).catch(() => {});
    }
  }
  async function addDesktopLocation() {
    try {
      const result = await nativeWorkspaceAddLocation();
      await refreshDesktopLocations();
      if (!result?.canceled && result?.location?.id) {
        desktopLocationId = result.location.id;
        closeSearch(true);
        await pages.reset('');
      }
    } catch (e) { toast(t('添加位置失败：{reason}', { reason: tr(e.message || '') })); }
  }
  async function selectDesktopLocation(locationId) {
    if (locationId === desktopLocationId && !pcHome) return;
    desktopLocationId = locationId;
    closeSearch(true); if (selecting) exitSelect();
    await pages.reset('');
  }
  async function removeDesktopLocation(location) {
    // 英文按 GLOSSARY §1.6 让确认钮复述动词；中文不传 okLabel，仍是默认的「确定」
    if (!location?.removable || !(await uiConfirm(t('从 Bridge 移除「{name}」？', { name: location.name }), { detail: t('不会删除其中的文件。'), okLabel: isEn() ? t('移除') : undefined }))) return;
    try {
      await nativeWorkspaceRemoveLocation(location.id);
      if (desktopLocationId === location.id) desktopLocationId = 'primary';
      await refreshDesktopLocations();
      await pages.reset('', { home: pcHome });
    } catch (e) { toast(t('移除位置失败：{reason}', { reason: tr(e.message || '') })); }
  }
  async function revealPcLoc(loc) {
    try { await nativeWorkspaceReveal('', loc.id); }
    catch (e) { toast(t('定位失败：{reason}', { reason: tr(e.message || '') })); }
  }
  const removePcLoc = (loc) => removeDesktopLocation(loc);
  // 换位置 / 面板卸载：告诉壳这个位置的目录监听可以先淘汰（老壳没这个方法就跳过）
  $effect(() => {
    const id = desktopLocationId;
    if (!desktopNative) return;
    return () => nativeWorkspaceRelease(id);
  });
  async function hydrateDesktopThumbs(list, locationId, search = false, pg = pages.top) {
    // 系统缩略图只用于文件（文件夹是这一套自己的图标）
    const candidates = list.filter((item) => !item.isDir).slice(0, 80);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(8, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const item = candidates[cursor++];
        try {
          const result = await nativeWorkspaceThumbnail(item.rel || itemRel(item), 72, locationId);
          // 尺寸必须一起留着：主进程对没有缩略图提供程序的类型会回落到系统类型图标（Windows 上封顶 32×32）——
          // 渲染层据此区分「系统类型图标」和「真缩略图」（见 panelView.thumbOf）
          if (result?.dataUrl) { item.nativeThumb = result.dataUrl; item.nativeThumbW = result.width || 0; item.nativeThumbH = result.height || 0; }
        } catch {}
      }
    }));
    if (desktopLocationId !== locationId) return;
    if (search) desktopMatches = [...desktopMatches];
    else if (pg) pg.items = [...pg.items];
  }

  // —— 工作区协同：① 视图上报（agent 的 workspace.view 知道用户面板在哪个目录）；
  // ② 订阅 agent 的 fs 刷新（agent 改完文件列表自动跟上）与 goto 导航。仅云端工作空间——选择器与手机本地盘不上报。
  $effect(() => { if (ws === 'cloud' && !readonly && !wsPick) reportUi({ files: { path: P.path, ws: cloudRoot || '', query: q || '' } }); });
  $effect(() => {
    if (ws !== 'cloud' || readonly) return;
    let timer = 0;
    const offFs = onAgentFs(() => { clearTimeout(timer); timer = setTimeout(() => load(P.path), 350); });
    // goto 的路径相对【身份文件根】：选择器不被 agent goto 抢跳
    const offGoto = wsPick ? () => {} : onAgentGoto((rootRel) => (atPcLoc ? selectCloudLoc('ws', rootRel) : load(rootRel)));
    const onVis = () => {
      if (typeof document === 'undefined' || desktopNative || isLocal) return;
      if (!shouldRefreshCloudFilesOnVisible({
        hidden: document.hidden,
        loading: Boolean(pages.top?.loading),
        lastLoadedAt: pages.lastCloudLoadAt,
        lastLoadFailed: pages.lastCloudLoadFailed,
      })) return;
      load(P.path);
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(timer);
      offFs();
      offGoto();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    };
  });

  // 跨宽度换外壳（手机 ↔ 电脑）时接着刚才的地方：独立分页那一份；工作区文件卡带了挂载键的，按键各记一份（见 lib/files/wsSession.js）
  const sessKey = untrack(() => sessionKey);
  const sessionOn = untrack(() => !wsPick && (!!sessKey || (!onExit && !readonly && !guest && !workspaceRoot && previewHost !== 'dock')));
  const joinServerAbs = (base, rel) => {
    const b = String(base || '');
    if (!b) return '';
    if (!rel) return b;
    return /^([A-Za-z]:|\\\\)/.test(b) ? winAbs(b, rel) : joinAbs(b, rel);
  };
  const defaultWsPath = $derived(cloudLocs.find((l) => l.id === 'ws')?.path || '');
  const wsAbs = $derived(fenced ? startRoot : (cloudRoot || cloudLoc?.path || defaultWsPath || startRoot || ''));
  const curAbs = $derived(wsAbs ? joinServerAbs(wsAbs, P.path) : '');
  const absOk = $derived(Boolean(wsAbs) && me.kind === 'admin');
  const displayCurPath = $derived(absOk ? curAbs : (P.path ? rootLabel + ' / ' + P.path.split('/').join(' / ') : rootLabel));
  const absOfRel = (r, rootOverride = '') => {
    const base = rootOverride || wsAbs || defaultWsPath;
    return base ? joinServerAbs(base, r) : '';
  };
  let sessNow = null;   // 卸载那一刻要记的现场（销毁回调里读响应式值拿到的是旧值，所以平时就备好）
  $effect(() => {
    if (!sessionOn) return;
    const pg = pages.top, abs = ws === 'cloud' && !desktopNative && wsAbs && pg?.kind === 'dir' ? joinAbs(wsAbs, pg.path) : '';
    sessNow = abs ? { abs, names: [...selected], pg, walked: Math.max(0, pages.stack.length - pages.base) } : null;
    return () => { const s = sessNow; if (s) saveWsSession({ abs: s.abs, names: s.names, top: s.pg.sc ? s.pg.sc.scrollTop : s.pg.top, walked: s.walked }, sessKey); };
  });

  // ui.filesPath：一次性初始路径（内嵌宿主开工作台「文件」时预置成工作空间目录；消费即清）
  onMount(() => {
    let p0 = initialPath ?? ui.filesPath ?? '';
    const given = initialPath != null || ui.filesPath != null;
    if (initialPath == null) ui.filesPath = null;
    // 工作区文件卡：同一个挂载键刚卸下又挂上（转屏 / 开合让工作区换形态）＝接着刚才，宿主给的起点这回不算
    const sess = sessKey ? takeWsSession(sessKey) : sessionOn && !given ? takeWsSession() : null;
    let resume = null;
    // Dimensio Projects 是给「新建项目」用的捷径，在文件管理器里它只是主目录下的一个文件夹
    const fetchLocs = () => api.projectLocations().then((r) => {
      const list = (r?.locations || []).filter((l) => l && l.id && l.path && l.id !== 'dimensio');
      cloudLocs = list;
      LOC_CACHE.list = me.kind === 'admin' ? list : null;
      if (me.kind === 'admin') rememberLocs(list);
      if (cloudLocId !== 'ws' && !list.some((l) => l.id === cloudLocId)) selectCloudLoc('ws');   // 那个盘拔掉了
      return list;
    });
    // 起点落位：绝对路径 → 最深的那个位置 + 位置内相对路径
    const settle = (list, abs) => {
      const hit = resolveStart(list, abs);
      if (!hit) return false;
      fenced = false; cloudLocId = hit.loc.id; p0 = hit.rel;
      return true;
    };
    const first = () => pages.load(p0, { how: 'none' });
    let p;
    if (desktopNative) {
      nativeWorkspaceLocations().then((list) => {
        desktopLocations = list || [];
        if (!desktopLocations.some((item) => item.id === desktopLocationId)) desktopLocationId = 'primary';
      }).catch(() => {});
    } else if (wsPick) {
      const landPicker = (list) => {
        const clean = (list || []).filter((l) => l && l.id && l.path);
        if (!clean.length) return;
        cloudLocs = clean;
        fenced = false;
        if (startRoot && settle(clean, startRoot)) return;
        if (pickerLocationId && clean.some((l) => l.id === pickerLocationId)) { cloudLocId = pickerLocationId; p0 = ''; return; }
        cloudLocId = clean[0].id; p0 = '';
      };
      const loadPickerStart = async () => {
        if (p0) {
          try { await api.files(p0, cloudRoot); }
          catch { p0 = ''; }
        }
        return pages.load(p0, { how: 'none' });
      };
      if (initPickLocs && initPickLocs.length) {
        landPicker(initPickLocs);
        p = loadPickerStart();
      } else {
        p = api.projectLocations().then((r) => landPicker(r?.locations || []), () => {}).then(loadPickerStart);
      }
    } else if (canStart) {
      // 有上次的位置表：当帧落位、后台对账；没有就等位置表到了再落（拉不到＝留在围栏形态）。接着刚才的现场落不进任何位置就回起点
      const land = (list) => (sess && settle(list, sess.abs) ? !!(resume = sess) : settle(list, joinAbs(startRoot, p0)));
      if (LOC_CACHE.list && land(LOC_CACHE.list)) fetchLocs().catch(() => {});
      else p = fetchLocs().then(land, () => false).then(first);
    } else if (cloudLocsOn) {
      if (sess && LOC_CACHE.list && settle(LOC_CACHE.list, sess.abs)) { resume = sess; fetchLocs().catch(() => {}); }
      else if (sess) p = fetchLocs().then((list) => { if (settle(list, sess.abs)) resume = sess; }, () => {}).then(first);
      else fetchLocs().catch(() => {});
    }
    if (pcAvail) refreshDesktopLocations();
    p ||= first();
    Promise.resolve(p).then(async () => {
      if (resume) {
        // 换外壳接着刚才：选着的还选着、滚到的地方还在；刚才往里走了几层，返回键照样能退那几层
        pages.walked(resume.walked);
        const names = resume.names.filter((n) => P.items.some((x) => x.name === n));
        if (names.length && canSelect) { selecting = true; selected = new Set(names); }
        await tick();
        if (pages.top?.sc && resume.top) pages.top.sc.scrollTop = resume.top;
      }
      // initialOpen：列表就位后自动打开指定文件（文件产物卡 / 正文链接「在工作区里打开」走它）。找不到就安静停在目录。
      // 同一个定位目标只开一次：文件卡重挂时重放会把人正开着的预览抢走（见 claimInitialOpen）
      if (initialOpen && claimInitialOpen(sessKey)) { const it = P.items.find((f) => !f.isDir && f.name === initialOpen); if (it) P.openFile(it); }
    }).catch(() => {});
    // 「这台电脑」是挂载后才切进去的：壳能列本机文件就先订上，事件来了再看此刻是不是原生通道
    if (!desktopNative && !(isNativeDesktop() && hasPcLocalFs())) return;
    let refreshTimer = 0, searchTimer = 0;
    const parentOf = (rel) => { const i = rel.lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };
    // 壳按目录推 { locationId, type, path, dir }；type='resync'＝系统通知缓冲区溢出，壳把有人看过的目录各推一条整体作废。
    // 后台连续写盘时一秒能来几十条，只认跟眼前这一屏有关的。
    const off = onNativeWorkspaceChanged((event) => {
      if (!desktopNative || pcHome) return;
      if (String(event?.locationId || 'primary') !== desktopLocationId) return;
      const changedDir = String(event?.dir || '');
      const resync = event?.type === 'resync';
      // 搜索结果可能落在位置里任何地方：任何变化都重搜，但 300ms 防抖
      if (q) {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(async () => {
          const needle = q, locationId = desktopLocationId;
          if (!needle) return;
          try {
            const result = await nativeWorkspaceSearch(needle, locationId);
            if (q !== needle || desktopLocationId !== locationId) return;
            desktopMatches = result?.items || [];
            hydrateDesktopThumbs(desktopMatches, locationId, true);
          } catch {}
        }, 300);
      }
      // 列表：当前目录里增删改，或直接子目录里有变化；resync 无条件重列
      const cur = P.path;
      if (!resync && changedDir !== cur && !(changedDir && parentOf(changedDir) === cur)) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => load(P.path), 34);
    });
    return () => { clearTimeout(refreshTimer); clearTimeout(searchTimer); off?.(); };
  });

  // —— 搜索 ——
  let qTimer = 0;
  function beginSearch() {
    if (pages.top?.isHome) { searchEl?.blur(); toast(t('先进入一个位置再搜索')); return; }   // 搜索是在某个位置里按名字找
    if (addOpen) addOpen = false;
    if (searching) return;
    searching = true;
    if (selecting) exitSelect();
  }
  function openSearch() { beginSearch(); setTimeout(() => (wsPick ? pickFocusSearch?.() : searchEl?.focus()), 60); }
  function onQueryInput(e) { draft = e.currentTarget.value; clearTimeout(qTimer); qTimer = setTimeout(applyQuery, 90); }
  function applyQuery() {
    if (query === draft) return;
    pages.reflow(() => { query = draft; }, { enterDelay: 0 });
    if (pages.top?.sc) pages.top.sc.scrollTop = 0;
  }
  // instant：跟着一次导航一起收（页都换了，不用再补位）
  function closeSearch(instant) {
    if (!searching && !query && !draft) return;
    searching = false; draft = '';
    clearTimeout(qTimer);
    searchEl?.blur();
    if (!query) return;
    if (instant) query = ''; else pages.reflow(() => { query = ''; }, { enterDelay: 0 });
  }
  // 云端目录被截断（上千项只回了前 1500）时，搜索改问服务端：它在整个目录里按名字筛完再截。没截断的就地筛，不多发请求
  $effect(() => {
    const needle = q, dir = P.path, root = cloudRoot, trunc = !!pages.top?.listMeta.truncated;
    if (!needle || !trunc || isLocal || desktopNative) { srvMatches = null; srvSearchBusy = false; return; }
    srvSearchBusy = true;
    let dead = false;
    const timer = setTimeout(async () => {
      let found = [];
      try { const r = await api.files(dir, root, { q: needle }); found = r.items || []; } catch {}
      if (dead) return;
      pages.reflow(() => { srvMatches = found; srvSearchBusy = false; }, { enterDelay: 0 });
    }, 220);
    return () => { dead = true; clearTimeout(timer); };
  });
  $effect(() => {
    const needle = q;
    const locationId = desktopLocationId;
    if (!desktopNative || !needle) { desktopMatches = []; desktopSearchBusy = false; return; }
    desktopSearchBusy = true;
    const timer = setTimeout(async () => {
      try {
        const result = await nativeWorkspaceSearch(needle, locationId);
        if (q !== needle || desktopLocationId !== locationId) return;
        pages.reflow(() => { desktopMatches = result?.items || []; }, { enterDelay: 0 });
        hydrateDesktopThumbs(desktopMatches, locationId, true);
      } catch { if (q === needle && desktopLocationId === locationId) desktopMatches = []; }
      finally { if (q === needle && desktopLocationId === locationId) desktopSearchBusy = false; }
    }, 160);
    return () => clearTimeout(timer);
  });

  // —— 显示方式 / 排序 / 隐藏项：留下来的滑到新位置，换视图时图标从行里飞到格子里 ——
  function setView(mode) {
    const pg = pages.top; if (!pg || pg.viewMode === mode) return;
    pages.morphView(() => { viewPrefs = withView(viewPrefs, mode, pg.albumDir); });
    saveViewPrefs(viewPrefs);
  }
  function setSort(key) { pages.reflow(() => { sortPref = nextSort(sortPref, key); }); saveSortPref(sortPref); }
  function toggleHidden() {
    pages.reflow(() => { showHidden = !showHidden; }, { enterDelay: 0 });
    try { localStorage.setItem(HID_KEY, showHidden ? '1' : '0'); } catch {}
  }

  // —— 多选 ——
  const shownItems = () => { const pg = pages.top; return pg ? [...pg.showFolders, ...pg.showFiles] : []; };
  // 选中的那几项，按屏上的顺序；primary（按住的那一份）排第一
  function selectedItems(primary) {
    const arr = shownItems().filter((x) => selected.has(x.name));
    if (primary) { const i = arr.findIndex((x) => x.name === primary.name); if (i > 0) arr.unshift(arr.splice(i, 1)[0]); }
    return arr;
  }
  const selItems = $derived(selecting ? selectedItems() : []);
  const allSelected = $derived.by(() => { const n = shownItems().length; return n > 0 && selected.size >= n; });
  const popChk = (el) => { const c = el?.querySelector('.chk'); if (c) M.play(c, [{ transform: 'scale(.78)' }, { transform: 'scale(1)' }], { spring: 'pop', fill: 'none' }); };
  async function enterSelect(seedName) {
    if (!canSelect) return;
    if (addOpen) addOpen = false;
    if (selecting) { if (seedName && !selected.has(seedName)) toggleSel(seedName, P.elOf(itemRel({ name: seedName }))); return; }
    selecting = true; selected = new Set(seedName ? [seedName] : []);
    await tick();
    // 勾选圈从按下的那一项按距离一圈圈弹出来
    const inner = pages.top?.inner;
    if (!inner || !rootEl || M.reduced) return;
    const a = rootEl.getBoundingClientRect(), o = seedName ? P.elOf(itemRel({ name: seedName })) : null, ob = o?.getBoundingClientRect();
    const oc = ob ? { x: ob.left + ob.width / 2, y: ob.top + ob.height / 2 } : { x: a.left + a.width / 2, y: a.top + 80 };
    for (const el of inner.querySelectorAll('.it')) {
      const r = el.getBoundingClientRect();
      if (r.bottom < a.top || r.top > a.bottom) continue;
      const delay = Math.min(Math.hypot(r.left + r.width / 2 - oc.x, r.top + r.height / 2 - oc.y) * .42, 230);
      const chk = el.querySelector('.chk');
      if (chk) M.play(chk, [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'scale(1)' }], { spring: 'pop', delay, fill: 'backwards' });
      const rin = el.querySelector('.rin'); if (rin) { rin.style.transitionDelay = `${delay * M.scale}ms`; setTimeout(() => (rin.style.transitionDelay = ''), 700 * M.scale); }
    }
  }
  function exitSelect() {
    if (!selecting) return;
    const inner = pages.top?.inner;
    if (inner && rootEl && !M.reduced) {
      const a = rootEl.getBoundingClientRect();
      let i = 0;
      for (const el of inner.querySelectorAll('.it')) {
        const r = el.getBoundingClientRect();
        if (r.bottom < a.top || r.top > a.bottom) continue;
        const chk = el.querySelector('.chk');
        if (chk) M.play(chk, [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.4)' }], { duration: 150, easing: M.EA.in, delay: Math.min(i++ * 8, 90), fill: 'backwards' });
      }
    }
    selecting = false; selected = new Set();
  }
  function toggleSel(name, el) {
    const s = new Set(selected);
    if (s.has(name)) s.delete(name); else s.add(name);
    selected = s;
    popChk(el);
  }
  function selectAll() {
    const all = shownItems();
    selected = allSelected ? new Set() : new Set(all.map((x) => x.name));
    for (const el of pages.top?.inner?.querySelectorAll('.it') || []) popChk(el);
  }

  // 模块：手势与拖放 / 文件操作 / 预览与缩略图 / 菜单
  expose(createPanelDrag(P));
  expose(createPanelOps(P));
  expose(createPanelView(P));
  expose(createPanelMenus(P));

  // —— 菜单：长按 / 行尾「···」的那一份；从按钮长出来的那些（位置、祖先、加号、显示方式、位置管理、多选的更多）；传输列表 ——
  // 都是 ios27/MorphMenu 的液态玻璃，平铺在 .ws-root 里（玻璃要采得到底下的列表）。菜单一直挂着、open 只管展开 / 收起。
  let menu = $state.raw(null);     // { list, spec, anchor | point, lifted }
  let menuHl = $state('');         // 行尾「···」点开时那一行垫一块底
  let bmenu = $state.raw(null);    // { anchor, kind, spec, nb }
  let transferOpen = $state(false);
  let xferBtn = $state(), xferNb = $state.raw([]), xferMenu = $state();
  const menuOpen = $derived(!!menu || !!bmenu || transferOpen);
  const overlayOpen = $derived(!!(infoItem || preview || shareDlg || zipDlg || createPickDlg || gotoDlg || ai.item || P.picker));
  function openItemMenu(o) {
    if (addOpen) addOpen = false;
    if (menuOpen) return;
    menu = { list: o.list, spec: o.spec || P.itemSpec(o.list), anchor: o.anchor || null, point: o.point || null, lifted: !!o.lifted };
    menuHl = o.hl?.dataset.rel || '';
  }
  // mode：'drag' 被拖走带着收的（浮起的那一份交给手里，不放回去）
  function closeItemMenu(mode) {
    const m = menu; if (!m) return;
    menu = null; menuHl = '';
    if (m.lifted && mode !== 'drag') P.onLiftMenuClosed();
  }
  function openBtnMenu(anchor, kind, arg) {
    if (addOpen) addOpen = false;
    if (bmenu) { bmenu = null; return; }
    if (menuOpen || !anchor) return;
    // 手指按下时已经为这枚按钮备好的那一份（warmBtnMenu）直接用：内容不用重建，展开那一帧只剩玻璃的活
    const pre = bpre && bpre.el === anchor && bpre.kind === kind && performance.now() - bpre.at < 1500 ? bpre.spec : null;
    const spec = pre || P.btnSpec(kind, arg);
    if (!spec?.items?.length) return;
    bpre = { el: anchor, kind, spec, at: -1e9 };   // 收起途中内容组件回落到这一份：得是同一份（键盘点开的没经过按下）；at 给旧：下回点开不许复用（勾选状态多半变了）
    bmenu = { anchor, kind, spec, nb: glassRow(rootEl, anchor) };
  }
  // 从按钮长出来的那些共用一份菜单，内容到点的那一刻才定。按钮上的 data-mm 记着它会打开哪一种：
  // 手指按下（或空闲排练）时先把那一份内容填进还藏着的菜单里——头一回建这些行的排版不落在展开那一帧上，
  // 预热量到的尺寸也就是展开时真用的尺寸（MorphMenu 的 onwarm）
  let bpre = $state.raw(null);     // { el, kind, spec, at }
  function mmKind(el) {
    const k = el?.dataset.mm;
    if (k === 'loc') return P.locChoice ? k : '';
    if (k === 'add') return searching || query || pcHome ? '' : isLocal ? 'addloc' : 'add';
    return k || '';
  }
  function warmBtnMenu(el) {
    if (bmenu) return;
    const kind = mmKind(el);
    const spec = kind ? P.btnSpec(kind, kind === 'actmore' ? selItems : undefined) : null;
    if (!spec?.items?.length) return;
    bpre = { el, kind, spec, at: performance.now() };
    flushSync();
  }
  // 点了一项：菜单先收，动作晚一点起（菜单的收起和动作引出的变化不抢同一帧）
  const pickFrom = (close) => (it) => { close(); setTimeout(() => it.onclick?.(), 150 * M.scale); };
  function toggleXfer() { if (!transferOpen) { if (menuOpen) return; xferNb = glassRow(rootEl, xferBtn); } transferOpen = !transferOpen; }
  // 有玻璃钮融进菜单的那一段：那几枚抬到菜单玻璃之上（符号流进 / 滴回来时看得见）。按菜单计数
  let fuseN = $state(0);
  const onFuse = (on) => { fuseN = Math.max(0, fuseN + (on ? 1 : -1)); };

  // —— 传输：上传（全站共享引擎：网页 XHR / 手机原生服务）+ 手机 App 内置下载 + 分享页的跟踪下载，新的在上 ——
  const xfers = $derived([...uploads.list, ...uploads.native, ...downloads.list, ...tasks].sort((a, b) => (b.at || 0) - (a.at || 0)));
  const activeN = $derived(xfers.filter((tk) => tk.status === 'up').length);
  const ringPct = $derived.by(() => {
    const a = xfers.filter((tk) => tk.status === 'up');
    if (!a.length) return xfers.length && xfers.every((tk) => tk.status === 'done') ? 1 : 0;
    const tot = a.reduce((s, tk) => s + tk.total, 0) || 1;
    return a.reduce((s, tk) => s + tk.sent, 0) / tot;
  });
  const allDone = $derived(xfers.length > 0 && activeN === 0);
  // 顶栏那枚传输环只在有东西在传 / 刚传完时出现（这台电脑的本机文件夹不走传输面板）
  const xfShown = $derived(!isLocal && !pcLocal && (xfers.length > 0 || transferOpen));
  $effect(() => { xfers.length; untrack(() => xferMenu?.refit?.()); });
  // 正在传进眼前这个文件夹的：先在列表里摆一项（传完由刷新换成真文件）
  const pendingUps = $derived.by(() => {
    const pg = pages.top;
    if (!pg || pg.kind !== 'dir' || pg.q || isLocal || desktopNative || readonly) return [];
    const have = new Set(pg.items.map((x) => x.name));
    return [...uploads.list, ...uploads.native].filter((u) => u.status === 'up' && u.dir != null && (u.ws || '') === (cloudRoot || '') && u.dir === pg.path && !have.has(u.name));
  });

  // —— 撤销条：只在真发生了一件事、还能反悔时出现；六秒后自己收 ——
  let undo = $state.raw(null);     // { id, text, fn }
  let undoOn = $state(false);
  let undoTimer = 0, undoSeq = 0;
  function offerUndo(text, fn) {
    undo = { id: ++undoSeq, text, fn };
    undoOn = true;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => (undoOn = false), 6000 * M.scale);
  }
  function runUndo() { const u = undo; undoOn = false; clearTimeout(undoTimer); u?.fn?.(); }

  // —— 提示条 ——
  let toastMsg = $state('');
  let toastTimer = null;
  // 查看器开着时（查看器里的改名 / 删除）提示改走查看器自己的 toast 层：本页的提示在 z 300 的查看器下面
  let toastOut = null;
  async function viaViewer(vctx, fn) {
    if (!vctx?.toast) return fn();
    toastOut = (m) => vctx.toast(m, { kind: isWarnText(m) ? 'err' : 'ok', ms: isWarnText(m) ? 3600 : 2200 });
    try { return await fn(); } finally { toastOut = null; }
  }
  function toast(m) {
    if (toastOut) { toastOut(m); return; }
    toastMsg = m; clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastMsg = ''), isWarnText(m) ? 4200 : 2200);
  }
  // 失败 / 受限类提示别配对勾：按文案判（几十个调用点，逐个传 kind 不值当）；进行中（…结尾）不带图标。
  // 英文界面另配一条：同一批提示的译文，只在英文下判，中文判定不受影响。
  const isWarnText = (m) => /失败|没能|不支持|不能|无法|太多|过大|需在|请先|开发中|需要更新|没有可用/.test(m)   // i18n-ignore 匹配中文文案
    || (isEn() && /couldn[’']t|can[’']t|failed|not supported|isn[’']t supported|mobile app only|location first|in development|went wrong|update the app|no way to share/i.test(m));
  const toastWarn = $derived(isWarnText(toastMsg));
  const toastBusy = $derived(/…$/.test(toastMsg));
  const toastOutFx = () => (M.reduced ? { duration: 0 } : { duration: 160, css: (k) => `opacity:${k};transform:translateX(-50%) translateY(${(1 - k) * -8}px) scale(${.94 + .06 * k})` });

  // —— 顶栏：位置就是路径的第一段。在位置根上是一枚完整的胶囊；往里走，胶囊收成一枚字形，这一级的名字从它旁边长出来；
  //    超过两级，中间收成「···」（点开是祖先菜单）——
  const pathModel = $derived.by(() => {
    const st = pages.stack, d = st.length - 1, m = [];
    if (d >= 3) m.push({ key: 'dots', type: 'dots' });
    if (d === 2) m.push({ key: st[1].key, type: 'seg', depth: 1, pg: st[1] });
    if (d >= 1) m.push({ key: st[d].key, type: 'seg', depth: d, pg: st[d], cur: true });
    return m;
  });
  const capLabel = $derived(pages.stack[0]?.title ?? rootLabel);
  const rootIcon = (size = 20) => (readonly ? ln('link', size)
    : pcLocal ? locIconOf('pc', size)
    : isLocal ? locIconOf('phone', size)
    : desktopNative ? locIconOf(desktopLocationId === 'primary' ? 'ws' : 'drive', size)
    : fenced ? locIconOf('session', size)
    : locGlyph(cloudLoc || { id: cloudLocId }, size));
  let locBtn = $state(), addBtn = $state();
  function onLocClick() { if (P.locChoice) openBtnMenu(locBtn, 'loc'); else if (deep) popTo(0); }
  // 顶栏的位置名、路径段放不下时右缘渐隐，不出省略号：这两处的宽度会做动画（胶囊收起、新一段长出来），
  // 省略号每帧重算，字是一个个蹦出来的；渐隐宽度跟着溢出量走（见 lib/fadeOverflow.js 的 ramp）
  const FO_RAMP = { ramp: true };
  // 路径里新长出来的一段：宽度从零弹到位、字从右边滑进来（页面刚挂上时已经在的不播）
  let mounted = false;
  onMount(() => { const tm = setTimeout(() => (mounted = true), 400); return () => clearTimeout(tm); });
  function segIn(node) {
    if (!mounted || M.reduced) return;
    // 长的是 max-width、终点是名字写全时的宽度：这一刻位置胶囊还没收起，这一段被挤着，量到的不是最后的宽度——
    // 按它做 width 动画，名字会先卡在半截、动画结束才跳成全的；max-width 只管「长到哪了」，放得下多少交给排版每帧自己算
    let w = node.getBoundingClientRect().width;
    for (const tx of node.querySelectorAll('.tx')) w += Math.max(0, tx.scrollWidth - tx.clientWidth);
    M.play(node, [{ maxWidth: '0px' }, { maxWidth: w + 'px' }], { spring: 'snap', fill: 'none' });
    M.play(node, [{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: M.EA.out, delay: 60, fill: 'backwards' });
  }
  const segOut = (node) => { const w = node.offsetWidth; return M.reduced ? { duration: 0 } : { duration: 190, css: (k) => `width:${k * w}px;opacity:${k * k};pointer-events:none` }; };
  // 路径上的落点（拎着东西放到某一级 / 返回键＝上一级）；栈变了落点跟着换
  const OFF = { disabled: true };
  const stackSig = $derived(pages.stack.map((pg) => pg.lk).join('\x1e'));
  function crumbDrop(node, o) {
    const mk = (v) => (v.on ? P.crumbZone(v.depth, node) : OFF);
    const z = dropZone(node, mk(o));
    return { update(v) { z.update(mk(v)); }, destroy: z.destroy };
  }
  function upDrop(node) {
    const z = dropZone(node, P.upZone(node));
    return { update() { z.update(P.upZone(node)); }, destroy: z.destroy };
  }
  const [selPre, selPost] = t('已选 {n} 项', { n: '\x00' }).split('\x00');

  // 选择器底部融球「添加」菜单项
  const wsPickAddItems = $derived(wsPick ? [
    { label: t('新建文件夹'), icon: ln('folderAdd', 20), emph: true, onclick: () => P.newFolder() },
    { label: t('新建并选为工作空间…'), detail: t('创建后直接确认'), icon: ln('folderCheck', 20), onclick: openCreatePickDlg },
    { label: t('新建 Markdown 文件'), icon: ln('fileAdd', 20), onclick: () => P.newMarkdown() },
    { sep: true },
    { label: t('直达路径…'), icon: ln('goto', 20), onclick: openGotoDlg },
    { label: t('上传文件'), icon: ln('upload', 20), onclick: () => P.pickUpload() },
  ] : []);
  function togglePickAdd() {
    if (menu) closeItemMenu();
    if (bmenu) bmenu = null;
    if (transferOpen) transferOpen = false;
    if (searching || query) closeSearch();
    if (selecting) exitSelect();
    addOpen = !addOpen;
  }

  // —— 底栏：搜索框一直在（加号在它右边）；多选换成动作栏；拎着东西时换成落点坞 ——
  const bottomSt = $derived(P.dockOn ? 'dock' : selecting ? 'acts' : 'bar');
  const searchOk = $derived(!!pages.top && !pages.top.isHome);
  const canAdd = $derived(!readonly && !pages.top?.intro);
  // 搜索时加号变成「取消」：圆钮换成胶囊那张贴图（收回去时等宽度收完再换回圆的）
  let capAdd = $state(false);
  $effect(() => { if (searching) { capAdd = true; return; } const tm = setTimeout(() => (capAdd = false), 380); return () => clearTimeout(tm); });
  function onAdd() {
    if (searching || query) { closeSearch(); return; }
    if (pcHome) { addDesktopLocation(); return; }
    if (isLocal) { openBtnMenu(addBtn, 'addloc'); return; }
    openBtnMenu(addBtn, 'add');
  }
  const canAi = $derived(!readonly && !guest && (!desktopExtra || pcLocal));
  const canMkdir = $derived(!readonly && !isLocal);
  const acts = $derived.by(() => {
    const list = selItems, any = list.length > 0;
    if (wsPick) {
      const oneDir = list.length === 1 && list[0]?.isDir ? list[0] : null;
      return [
        { k: 'pick', label: t('选定'), ic: 'folderCheck', strong: true, on: !!oneDir, run: () => { if (oneDir) { exitSelect(); onPickWs?.(absOfRel(itemRel(oneDir))); } } },
        { k: 'copy', label: t('复制'), ic: 'copy', on: any, run: () => P.itemAct('copy', list) },
        { k: 'move', label: t('移动'), ic: 'move', on: any, run: () => P.itemAct('move', list) },
        { k: 'delete', label: t('删除'), ic: 'trash', danger: true, on: any, run: () => P.itemAct('delete', list) },
        { k: 'more', label: t('更多'), ic: 'more', on: any, run: (e) => openBtnMenu(e.currentTarget, 'actmore', list) },
      ];
    }
    return [
      { k: 'share', label: t('分享'), ic: 'share', on: any && !!P.shareWay(list), run: () => P.shareAuto(list) },
      { k: 'ai', label: t('发给 AI'), ic: 'sendAi', on: any && canAi && !(isLocal && list.some((x) => x.isDir)), run: () => P.sendAi(list) },
      { k: 'move', label: t('移动'), ic: 'move', on: any && (!isLocal || localOps.move), run: () => P.itemAct('move', list) },
      { k: 'delete', label: t('删除'), ic: 'trash', danger: true, on: any && (!isLocal || localOps.del), run: () => P.itemAct('delete', list) },
      { k: 'more', label: t('更多'), ic: 'more', on: any, run: (e) => openBtnMenu(e.currentTarget, 'actmore', list) },
    ];
  });
  const slots = $derived.by(() => {
    if (wsPick) {
      if (P.dragSingleDir) {
        return [
          { k: 'pick', label: ctaVerb || t('选为工作空间'), ic: 'folderCheck', primary: true },
          { k: 'newdir', label: t('移入新文件夹'), ic: 'folderAdd' },
        ];
      }
      return [
        { k: 'newdir', label: t('移入新文件夹'), ic: 'folderAdd' },
        { k: 'copy', label: t('复制到…'), ic: 'copy' },
        { k: 'delete', label: t('删除'), ic: 'trash', danger: true },
      ];
    }
    return [
      canMkdir && { k: 'newdir', label: t('新建文件夹'), ic: 'folderAdd' },
      canAi && { k: 'ai', label: t('发给 AI'), ic: 'sendAi' },
      !guest && { k: 'share', label: t('分享'), ic: 'share' },
    ].filter(Boolean);
  });
  function dockDrop(node, act) {
    const z = dropZone(node, P.dockZone(act, node));
    return { destroy: z.destroy };
  }
  // 动作栏、落点坞上跟着手指走的透镜（lib/liquid/strip.js）：按住 / 悬到哪一项，哪一项底下鼓出一枚
  let actbarEl = $state(), dockEl = $state();
  let dockStrip = null, actStrip = null;
  $effect(() => {
    const el = actbarEl; if (!el) return;
    const s = untrack(() => lensStrip(el, { items: ':scope > .act', mode: 'momentary', insetY: 4, z: 7, dark: iosDark }));
    actStrip = s;
    return () => { s.destroy(); if (actStrip === s) actStrip = null; };
  });
  $effect(() => {
    const el = dockEl; if (!el) return;
    const s = untrack(() => lensStrip(el, { items: ':scope > .slot', mode: 'momentary', insetY: 4, z: 7, dark: iosDark }));
    dockStrip = s;
    return () => { s.destroy(); if (dockStrip === s) dockStrip = null; };
  });
  $effect(() => { const d = iosDark; untrack(() => { actStrip?.setDark(d); dockStrip?.setDark(d); }); });
  $effect(() => {
    const k = drag.overKey;
    untrack(() => {
      if (!dockStrip || !dockEl) return;
      dockStrip.hover(k.startsWith('ws-dock:') ? [...dockEl.querySelectorAll(':scope > .slot')].findIndex((s) => s.dataset.act === k.slice(8)) : -1);
    });
  });
  // 三种形态互相让位时，来的那一排里每一项依次弹出来（一次性的）
  $effect(() => {
    const st = bottomSt;
    untrack(() => {
      if (M.reduced) return;
      if (st === 'dock') dockEl?.querySelectorAll('.slot').forEach((x, i) => M.play(x, [{ opacity: 0, transform: 'scale(.5)' }, { opacity: 1, transform: 'none' }], { spring: 'pop', delay: 90 + i * 45, fill: 'backwards' }));
      if (st === 'acts') actbarEl?.querySelectorAll('.act').forEach((x, i) => M.play(x, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: M.EA.out, delay: 60 + i * 26, fill: 'backwards' }));
    });
  });

  // 表单页 / 警告框退场的那一小段还占着 backdrop（见 PanelSheets）：算进「有浮层」里
  let ovLeaving = $state(0);
  expose({ get ovLeave() { return (d) => { ovLeaving = Math.max(0, ovLeaving + d); }; } });
  // 电脑位置里直接给 Windows 完整路径（整机范围里「C 盘 / Users / …」不如一眼能复制的路径有用）
  const infoLocation = $derived(infoItem ? (atPcLoc && !isLocal ? winAbs(cloudRoot, infoItem.dir || '')
    : rootLabel + (infoItem.dir ? ' / ' + infoItem.dir.split('/').join(' / ') : '')) : '');
</script>

<div class="ws-root wsp wsk" class:dark={iosDark} class:fi-dark={iosDark} class:fi-light={!iosDark}
  class:embedded={embeddedUi} class:chrome={hostChrome} class:wpick={wsPick}
  class:selecting class:nsel={selecting} class:searching class:hasq={!!draft} class:fusing={fuseN > 0} class:mopen={menuOpen}
  class:morphing={morphActive}
  class:modal={menuOpen || overlayOpen || ovLeaving > 0}
  bind:this={rootEl} bind:clientWidth={rootW} role="presentation"
  ondragover={(e) => { P.dragOverNative(e); P.dragOverRoot(e); }} ondragleave={P.dragLeaveRoot} ondrop={P.onDropUpload}>

  <PanelBody {P} />

  <!-- 滚动边缘效果：内容滚进顶栏底下多少就显多少（--edge 由当前页的滚动位置写） -->
  <div class="wg-edge"></div>
  {#if wsPick}<div class="wp-bot-fade" aria-hidden="true"></div>{/if}

  <!-- 从桌面拖文件 / 文件夹进来：整块提示；拖在某个文件夹格子上时改说传进那个文件夹 -->
  {#if P.dropOn !== null}
    <div class="dropveil"><div class="dropveil-in">{@html ln('upload', 20)}<span>{P.dropOn ? t('上传到「{name}」', { name: P.dropOn }) : t('上传到当前文件夹')}</span></div></div>
  {/if}

  <!-- 顶栏：容器不带 z-index，层级放在每一枚钮上（见 panel.css 文件头） -->
  {#if wsPick}
    <header class="ws-top wp-top">
      <i class="wp-grab" aria-hidden="true"></i>
      <div class="tb-set wp-row1">
        <button type="button" class="gb wg wg-o" use:glassBtn aria-label={t('关闭')} onclick={closePicker}>{@html ln('close', 18, 1.95)}</button>
        <div class="wp-ttl"><h2 use:fadeOverflow>{pickerTitle || t('选择工作空间文件夹')}</h2></div>
        <span class="xf-w" class:on={xfShown} class:done={allDone}>
          <button type="button" class="gb wg wg-o" bind:this={xferBtn} use:glassBtn tabindex={xfShown ? 0 : -1} aria-label={t('传输')} onclick={toggleXfer}>
            <svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="tr" cx="18" cy="18" r="16" /><circle class="pr" cx="18" cy="18" r="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset={100 - ringPct * 100} /></svg>
            {@html ln('xfer', 17, 1.8)}
            {#if activeN > 1}<span class="xf-n">{activeN}</span>{/if}
          </button>
        </span>
        <button type="button" class="gb wg wg-o" data-mm="view" use:glassBtn aria-label={t('显示方式与操作')} onclick={(e) => openBtnMenu(e.currentTarget, 'view')}>{@html ln('more', 20)}</button>
      </div>
      <div class="tb-set wp-row2">
        <span class="bk-w" class:on={canBack}>
          <button type="button" class="gb wg wg-o" class:hot={drag.overKey === 'ws-up'} use:glassBtn use:upDrop={stackSig} tabindex={canBack ? 0 : -1}
            aria-label={t('上一级')} onclick={goUpPicker}>{@html ln('back', 20, 1.9)}</button>
        </span>
        <nav class="ws-path" aria-label={t('路径')}>
          <button type="button" class="pl wg wg-cap" class:mini={deep} class:hot={drag.overKey === 'ws-crumb:0'} bind:this={locBtn} data-mm="loc" use:glassBtn
            use:crumbDrop={{ depth: 0, sig: stackSig, on: deep }} aria-label={t('位置：{name}', { name: capLabel })} onclick={onLocClick}>
            <span class="pl-ic">{@html rootIcon(20)}</span>
            <span class="pl-x"><span class="pl-xi"><span class="pl-n" use:swapText={capLabel} use:fadeOverflow={FO_RAMP}></span>{#if P.locChoice}{@html ln('upDown', 13, 2)}{/if}</span></span>
          </button>
          {#each pathModel as m (m.key)}
            {#if m.type === 'dots'}
              <button type="button" class="pseg dots" data-mm="crumb" use:segIn out:segOut aria-label={t('上级文件夹')} onclick={(e) => openBtnMenu(e.currentTarget, 'crumb')}><i class="sep">{@html ln('chev', 13, 2)}</i><span class="t">···</span></button>
            {:else}
              <button type="button" class="pseg" class:cur={m.cur} class:hot={drag.overKey === 'ws-crumb:' + m.depth} use:segIn out:segOut
                use:crumbDrop={{ depth: m.depth, sig: stackSig, on: !m.cur }} title={m.pg.title} aria-current={m.cur ? 'page' : undefined}
                onclick={() => { if (!m.cur) popTo(m.depth); }}><i class="sep">{@html ln('chev', 13, 2)}</i><span class="t"><span class="tx" use:fadeOverflow={FO_RAMP}>{m.pg.title}</span></span></button>
            {/if}
          {/each}
        </nav>
      </div>
      <div class="tb-sel" aria-hidden={selecting ? undefined : 'true'}>
        <button type="button" class="txtbtn wg wg-cap" use:glassBtn tabindex={selecting ? 0 : -1} onclick={selectAll}>{allSelected ? t('全不选') : t('全选')}</button>
        <div class="selttl">{selPre}<span class="cnt" use:roll={selected.size}></span>{selPost}</div>
        <button type="button" class="txtbtn wg wg-cap strong" use:glassBtn tabindex={selecting ? 0 : -1} onclick={exitSelect}>{t('完成')}</button>
      </div>
    </header>
  {:else}
    <header class="ws-top">
      <div class="tb-set">
        <span class="bk-w" class:on={showBack}>
          <button type="button" class="gb wg wg-o" class:hot={drag.overKey === 'ws-up'} use:glassBtn use:upDrop={stackSig} tabindex={showBack ? 0 : -1}
            aria-label={hostChrome && !searching && !selecting ? t('上一级') : t('返回')} onclick={back}>{@html ln('back', 20, 1.9)}</button>
        </span>
        <nav class="ws-path" aria-label={t('路径')}>
          <button type="button" class="pl wg wg-cap" class:mini={deep} class:hot={drag.overKey === 'ws-crumb:0'} bind:this={locBtn} data-mm="loc" use:glassBtn
            use:crumbDrop={{ depth: 0, sig: stackSig, on: deep }} aria-label={t('位置：{name}', { name: capLabel })} onclick={onLocClick}>
            <span class="pl-ic">{@html rootIcon(20)}</span>
            <span class="pl-x"><span class="pl-xi"><span class="pl-n" use:swapText={capLabel} use:fadeOverflow={FO_RAMP}></span>{#if P.locChoice}{@html ln('upDown', 13, 2)}{/if}</span></span>
          </button>
          {#each pathModel as m (m.key)}
            {#if m.type === 'dots'}
              <button type="button" class="pseg dots" data-mm="crumb" use:segIn out:segOut aria-label={t('上级文件夹')} onclick={(e) => openBtnMenu(e.currentTarget, 'crumb')}><i class="sep">{@html ln('chev', 13, 2)}</i><span class="t">···</span></button>
            {:else}
              <button type="button" class="pseg" class:cur={m.cur} class:hot={drag.overKey === 'ws-crumb:' + m.depth} use:segIn out:segOut
                use:crumbDrop={{ depth: m.depth, sig: stackSig, on: !m.cur }} title={m.pg.title} aria-current={m.cur ? 'page' : undefined}
                onclick={() => { if (!m.cur) popTo(m.depth); }}><i class="sep">{@html ln('chev', 13, 2)}</i><span class="t"><span class="tx" use:fadeOverflow={FO_RAMP}>{m.pg.title}</span></span></button>
            {/if}
          {/each}
        </nav>
        <span class="tb-sp"></span>
        <span class="xf-w" class:on={xfShown} class:done={allDone}>
          <button type="button" class="gb wg wg-o" bind:this={xferBtn} use:glassBtn tabindex={xfShown ? 0 : -1} aria-label={t('传输')} onclick={toggleXfer}>
            <svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="tr" cx="18" cy="18" r="16" /><circle class="pr" cx="18" cy="18" r="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset={100 - ringPct * 100} /></svg>
            {@html ln('xfer', 17, 1.8)}
            {#if activeN > 1}<span class="xf-n">{activeN}</span>{/if}
          </button>
        </span>
        {#if P.viewMenuOn || canSelect}
          <button type="button" class="gb wg wg-o" data-mm="view" use:glassBtn aria-label={t('显示方式')} onclick={(e) => openBtnMenu(e.currentTarget, 'view')}>{@html ln('more', 20)}</button>
        {/if}
      </div>
      <div class="tb-sel" aria-hidden={selecting ? undefined : 'true'}>
        <button type="button" class="txtbtn wg wg-cap" use:glassBtn tabindex={selecting ? 0 : -1} onclick={selectAll}>{allSelected ? t('全不选') : t('全选')}</button>
        <div class="selttl">{selPre}<span class="cnt" use:roll={selected.size}></span>{selPost}</div>
        <button type="button" class="txtbtn wg wg-cap strong" use:glassBtn tabindex={selecting ? 0 : -1} onclick={exitSelect}>{t('完成')}</button>
      </div>
    </header>
  {/if}

  <div class="ws-dim" class:on={P.dimOn} class:fast={P.dimFast} role="presentation" onclick={P.onDimClick}></div>
  <div class="ws-layer" bind:this={layerEl}></div>

  <!-- 底栏：常态（普通=搜索框+加号 / 选择器=液态玻璃融球底栏） / 多选动作栏 / 拎着东西时的落点坞 -->
  <div class="ws-bottom" data-st={bottomSt}>
    {#if !wsPick}
      <div class="bset">
        {#if searchOk}
          <label class="sbox wg wg-cap wg-frost" use:glassBtn={{ glow: false }}>
            {@html ln('search', 19)}
            <input bind:this={searchEl} type="text" inputmode="search" enterkeyhint="search" placeholder={t('搜索')} autocomplete="off" spellcheck="false" value={draft}
              oninput={onQueryInput} onfocus={beginSearch} onkeydown={(e) => { if (e.key === 'Escape') closeSearch(); else if (e.key === 'Enter') e.currentTarget.blur(); }} />
            <button type="button" class="sclr" aria-label={t('清空')} tabindex={draft ? 0 : -1} onclick={(e) => { e.preventDefault(); draft = ''; applyQuery(); searchEl?.focus(); }}>{@html ln('close', 12, 2.4)}</button>
          </label>
        {:else}<span style="flex:1"></span>{/if}
        {#if canAdd || searching}
          <button type="button" class="addbtn wg wg-frost" class:wg-o={!capAdd} class:wg-cap={capAdd} bind:this={addBtn} data-mm="add" use:glassBtn
            aria-label={searching ? t('取消') : pcHome ? t('添加位置') : isLocal ? t('添加本地位置') : t('添加')} onclick={onAdd}>
            <span class="a-plus">{@html ln('plus', 22, 1.9)}</span><span class="a-cancel">{t('取消')}</span>
          </button>
        {/if}
      </div>
    {:else}
      <PickerBottomBar
        dark={iosDark}
        active={bottomSt === 'bar'}
        {searching}
        {addOpen}
        {draft}
        curTitle={P.title}
        curAbs={displayCurPath}
        {shortVerb}
        ctaDisabled={!curAbs}
        addItems={wsPickAddItems}
        onOpenSearch={openSearch}
        onCloseSearch={() => closeSearch()}
        onSearchInput={onQueryInput}
        onClearSearch={() => { draft = ''; applyQuery(); }}
        onPickCurrent={() => { if (curAbs) onPickWs?.(curAbs); }}
        onToggleAdd={togglePickAdd}
        onCloseAdd={() => { addOpen = false; }}
        onMorphActive={(on) => { morphActive = on; }}
        exposeFocus={(fn) => { pickFocusSearch = fn; }}
      />
    {/if}
    <div class="actbar" bind:this={actbarEl}>
      <i class="bar-bg wg wg-bar wg-frost"></i>
      {#each acts as a (a.k)}
        <button type="button" class="act" data-mm={a.k === 'more' ? 'actmore' : undefined} class:strong={a.strong} class:danger={a.danger} disabled={!a.on} tabindex={selecting ? 0 : -1} onclick={a.run}>{@html ln(a.ic, 21)}<span>{a.label}</span></button>
      {/each}
    </div>
    <div class="dock" aria-hidden="true">
      <div class="dockin" bind:this={dockEl}>
        <i class="bar-bg wg wg-bar wg-frost"></i>
        {#each slots as s (s.k)}
          <div class="slot" class:primary={s.primary} class:danger={s.danger} class:over={drag.overKey === 'ws-dock:' + s.k} data-act={s.k} use:dockDrop={s.k}>{@html ln(s.ic, 21)}<span>{s.label}</span></div>
        {/each}
      </div>
    </div>
  </div>

  <!-- 撤销条（常驻，靠类切换进出；选择器展开添加菜单时让位） -->
  <div class="undo wg wg-cap wg-frost" class:on={undoOn && !addOpen} aria-hidden={undoOn && !addOpen ? undefined : 'true'} style:--undo-ms="{6000 * M.scale}ms">
    {#key undo?.id}<svg class="cd" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" transform="rotate(-90 10 10)" /></svg>{/key}
    <span class="tx">{undo?.text || ''}</span>
    <button type="button" tabindex={undoOn ? 0 : -1} onclick={runUndo}>{t('撤销')}</button>
  </div>

  <!-- 长按 / 右键贴着那一份弹出，行尾「···」从按钮长出来（同一份条目） -->
  <MorphMenu open={!!menu} anchor={menu?.anchor || null} point={menu?.point || null} width={252} onclose={() => closeItemMenu()}>
    <PanelMenu spec={menu?.spec || null} open={!!menu} mode={menu?.point ? 'ctx' : 'btn'} onpick={pickFrom(() => closeItemMenu('pick'))} />
  </MorphMenu>
  <!-- 从按钮长出来的那些：同一滴玻璃由圆变方，旁边的玻璃钮被扫到会融进去 -->
  <MorphMenu open={!!bmenu} anchor={bmenu?.anchor || null} neighbors={bmenu?.nb || []} onfuse={onFuse} width={252} warmOn="[data-mm]" onwarm={warmBtnMenu} onclose={() => (bmenu = null)}>
    <PanelMenu spec={bmenu?.spec || bpre?.spec || null} open={!!bmenu} mode="btn" onpick={pickFrom(() => (bmenu = null))} />
  </MorphMenu>
  <!-- 传输列表：从传输环长出来的那块玻璃 -->
  <MorphMenu bind:this={xferMenu} open={transferOpen} anchor={xferBtn} neighbors={xferNb} onfuse={onFuse} width={Math.min(300, rootW - 28)} onclose={() => (transferOpen = false)}>
    <PanelTransfers {P} />
  </MorphMenu>

  <PanelSheets {P} />

  <!-- 提示条：44 高玻璃胶囊，挂在顶栏下方正中 -->
  {#if toastMsg}<div class="toast wg wg-cap wg-frost" out:toastOutFx>{#if toastWarn}<span class="wn">{@html ln('warn', 17, 1.8)}</span>{:else if !toastBusy}<span class="ok">{@html ln('select', 17, 1.8)}</span>{/if}<span>{toastMsg}</span></div>{/if}

  <input bind:this={fileInput} type="file" multiple onchange={P.onPick} style="display:none" />
</div>
