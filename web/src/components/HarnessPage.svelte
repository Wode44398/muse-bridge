<script module>
  // 跨 agent 引用对话（维护者 12-13）：别家的输入栏引用 dimensio 的会话时，由这里登记的函数取正文（lib/dimensioQuote.js：
  // 直接打经反代的 harness 接口，不经 dimensio 的前端）。登记放在模块脚本里——这个分块一加载就登记（App 开机后会预热它），
  // 不用等 dimensio 页挂载、也不随它卸载注销。
  import { registerQuoteSource } from '../lib/sessionRef.svelte.js';
  import { dimensioQuoteTurns } from '../lib/dimensioQuote.js';
  registerQuoteSource('dimensio', dimensioQuoteTurns);
</script>

<script>
  // Harness 分页 = 独立 harness 项目的新前端【原生嵌入】（vite @hx 别名跨仓引源码，
  // 单一真相源：五家品牌皮肤 / 会话历史 / checkpoint 回滚 / 附件 / 预览全套能力）。
  //
  // 本壳只做三件事：
  //   1) configureApi 注入 bridge 的基址与鉴权 —— base 每次求值走 apiUrl()，
  //      自动吃 bridge 的 LAN/隧道自愈；headers 带 admin Bearer；
  //   2) embedded 模式渲染（主题作用域在分页根、不碰宿主 body/系统栏、字体
  //      复用 bridge 已装载的同名家族，见 harness 侧 fonts.css 注释）；
  //   3) onExit 回 bridge 主页（侧栏「主页」行 + 安卓返回键都走它）。单 agent 模式（lib/rootScreen.js：
  //      只开了 dimensio）这一页就是根——onExit 传 null（harness 据此不摆「主页」行、返回键到底交还宿主），
  //      侧栏底部挂账户行（sidebarFoot，与 Claude 页侧栏底部同一套 UserMenu），没登录不挂页面、给登录。
  import { shownName, initialOf } from '../lib/profile.svelte.js';
  import { ui, me, singleMode, prefs, savePrefs, pickTheme, applyFollowSys } from '../lib/state.svelte.js';
  import { isPageWindow } from '../lib/windowPage.svelte.js';
  import { closePage, morphElapsed } from '../lib/pageMorph.js';
  import { apiUrl, mediaUrl, mediaFallbackUrl } from '../lib/server.js';
  import { api, authHeaders } from '../lib/api.js';
  import { openPreview } from '../lib/preview.svelte.js';
  import { openSettingsFromChat } from '../lib/settingsNav.svelte.js';
  import { configureApi, uploadFile as hxUploadFile } from '@hx/lib/api.ts';
  import { app as hxApp, setAppearance as hxSetAppearance, openMemory as hxOpenMemory, openSession as hxOpenSession, reloadMeta as hxReloadMeta, newChat as hxNewChat, setModelHubHost, addSessionRef as hxAddSessionRef, canRefSessions as hxCanRefSessions } from '@hx/lib/state.svelte.ts';
  import { uploadToChat as hxUploadToChat, attachUp as hxAttachUp, chatKey as hxChatKey } from '@hx/lib/attach.svelte.ts';
  import { sessionRefOf, dtHasSessionRef, readSessionDT, fetchQuote, foreignRowDnd, foreignFingerLift, parseChatRefName } from '../lib/sessionRef.svelte.js';
  import { pointer } from '../lib/layout.svelte.js';
  import { hub, hubOpen, hubUi, loadHub, openModelHub, openHubSheet } from '../lib/modelHub.svelte.js';
  import { adoptDimensioService } from '../lib/modelHubAdopt.js';   // hubUi.sheet：App 根上模型中心浮层的开合
  import { ds } from '../lib/dimensioSettings.svelte.js';
  import { openAgentSession, registerPageSession } from '../lib/collab/open.js';
  import { isAgent } from '../lib/collab/agents.js';
  import { registerNoticeAgent } from '../lib/notices.svelte.js';
  import { resolveMode, themeBg, suppressTransitions as hxSuppressTransitions } from '@hx/lib/theme.ts';
  import HarnessApp from '@hx/App.svelte';
  import { drag, dropZone, dropToast } from '../lib/dragdrop.svelte.js';
  import { WS_FILE, dtHasWsFiles, wsDescriptorFrom } from '../lib/fileDrag.js';
  import HxWorkbench from './dock/HxWorkbench.svelte';
  import { uiView, onUiView, currentDraft } from '../lib/uiReport.js';
  import { setWorkspaceHost } from '@hx/lib/workspace-collab.svelte.ts';
  import { setCollabHost } from '@hx/lib/collab-host.svelte.ts';
  import SideGroups from './collab/inpage/SideGroups.svelte';
  import SpaceBadge from './collab/inpage/SpaceBadge.svelte';
  import AwayTag from './collab/inpage/AwayTag.svelte';
  import CollabChip from './collab/inpage/CollabChip.svelte';
  import CollabPop from './collab/inpage/CollabPop.svelte';
  import HostRelayCards from './collab/inpage/HostRelayCards.svelte';
  import { usePages, spaceOf as collabSpaceOf, planPage, arrangeRows, groupOf as collabGroupOf, seedSource, inGroup } from '../lib/collab/pages.svelte.js';
  import { useCalls, callsOf } from '../lib/collab/calls.svelte.js';
  import { relayItems, outItem, reportsForTurns, sentItem } from '../lib/collab/relayCore.js';
  import { spaceSwitch, runSpaceSwitch } from '../lib/collab/spaceSwitch.svelte.js';
  import ProjectPicker from './ProjectPicker.svelte';
  import UserMenu from './UserMenu.svelte';
  import { updateInfo } from '../lib/updateStore.svelte.js';
  import { hasNativePickDirectory, nativePickDirectory } from '../lib/nativeDesktop.js';
  import { t, tr } from '../lib/i18n.js';
  import { untrack } from 'svelte';
  import { registerPageBack } from '../lib/nav.js';
  import '@hx/app.css';

  // 系统返回：dimensio 自带一套层（sheet / 抽屉 / 灯箱 / 预览 / 工作区，harness 的 layers.ts），这一页上先问它；
  // 它退到根上回 false（exit:false = 别替宿主离页），再由 lib/nav.js 决定回来处还是回主页
  $effect(() => registerPageBack(['harness', 'antigravity'], () => { try { return !!window.__harnessBack?.({ exit: false }); } catch { return false; } }));

  configureApi({
    base: () => apiUrl('/api/harness'),
    headers: () => authHeaders(),
    // 截图卡 / 产物直链这类 <img>/<a>：媒体线路按实测走（手机 WebView 经 LAN 加载图片会整批失败，11-07 截图卡裂图）
    mediaBase: () => mediaUrl('/api/harness'),
    mediaFallback: (url) => mediaFallbackUrl(url),
  });

  // 6) 工作区协同：dimensio 的 agent 要知道「用户在看什么」。用户在 dimensio 工作区「文件」里（即 bridge 的工作空间页）
  //    打开、编辑的文件，bridge 自己的视图上报（lib/uiReport.js）早已采到——原样交给 dimensio 的上报带上，不另采一遍；
  //    草稿取编辑器里的当前全文，preview 用 bridge 的查看器打开；工作区多一个「记忆」工具，挂 bridge 的记忆卡看 dimensio 的记忆。
  //    bridge 报的路径多半相对「身份文件根」（ws 为空），dimensio 那边不知道根在哪：按 dimensio 工作空间问一次 dock/meta
  //    （工作空间相对文件根的前缀）反推出根的绝对路径，补成 ws 再交过去。
  let fileRoot = '';
  $effect(() => {
    const w = hxApp.config?.workspace || '';
    if (!w) return;
    api.get('/api/claude/dock/meta?ws=' + encodeURIComponent(w)).then((m) => {
      const norm = w.replace(/\\/g, '/').replace(/\/+$/, '');
      const rel = m?.rel;
      fileRoot = rel == null ? '' : !rel ? norm : norm.toLowerCase().endsWith('/' + rel.toLowerCase()) ? norm.slice(0, -rel.length - 1) : '';
    }).catch(() => { fileRoot = ''; });
  });
  const ABS = /^([A-Za-z]:)?[\\/]/;
  const rooted = (o, key) => (o && !o.ws && o.origin !== 'harness' && fileRoot && typeof o[key] === 'string' && !ABS.test(o[key]) ? { ...o, ws: fileRoot } : o);
  setWorkspaceHost({
    view: () => {
      const v = uiView();
      return { page: v.page || '', ...(v.files ? { files: rooted(v.files, 'path') } : {}), ...(v.preview ? { preview: rooted(v.preview, 'rel') } : {}) };
    },
    onView: onUiView,
    draft: () => rooted(currentDraft(), 'rel'),
    preview: (ws, rel) => openPreview({ origin: 'cloud', rel, ws }, 0, { host: 'app' }),
  });
  $effect(() => () => setWorkspaceHost(null));

  // 6b) 分页里的工作组（全 agent 协作第二批）：四个分页共用的组件与数据层，原件交给 dimensio 在它自己的位置画——
  //     侧栏的工作组块与文件夹行的标识、对话里的往来卡、输入框上的协作芯片与它的卡（端口 @hx/lib/collab-host.svelte.ts）。
  //     同一个文档、同一个运行时：组件的数据来源（collab/inpage/wiring.js）就是这一份，不另给；不经 /api/harness。
  //     往来卡包一层（HostRelayCards）：harness 只交信封原文与它的 Markdown 渲染函数，换算在这边。卸载时撤掉——
  //     撤掉之后 dimensio 的每个接入点都照它独立运行时的画法。
  setCollabHost({
    SideGroups, SpaceBadge, CollabChip, CollabPop, AwayTag, RelayCards: HostRelayCards,
    use: usePages, spaceOf: collabSpaceOf, planPage, arrangeRows, groupOf: collabGroupOf,
    seedSource, inGroup,   // 会话列表自带的组信息（反代给 dimensio 的会话列表挂了 collab）与「在不在组里」：协作空间里第一帧就是块、不退回成树
    relayItems, outItem, reportsForTurns, sentItem, useCalls, callsOf,
    spaceSwitch, runSpaceSwitch,   // 项目菜单里的「设为 / 取消协作空间」
    // 侧栏块里别家的行：只当拖源（拖进任何一家的输入栏 = 引用那段对话）。鼠标走 HTML5（别的窗口也接得到）、手指走全局拖放。
    // 手指那套要拖源上常驻一个阻塞型 touchmove（全局拖放的滚动守卫）——dimensio 侧栏的滚动容器只挂了它自己那套拖拽的守卫，
    // 管不到全局拖放，长按拎起之后列表会跟着手指滚：守卫直接挂在这一行上
    foreignRowDnd: (target) => {
      const d = foreignRowDnd(target, { mouse: pointer.fine });
      return d;   // 滚动守卫 foreignRowDnd 自己带了
    },
  });
  $effect(() => () => setCollabHost(null));
  // 窄屏抽屉盖着正文：手指拎着块里别家的一行往右拖出抽屉，抽屉自己收起、露出输入栏接着放（同其它三页）
  $effect(() => {
    if (!foreignFingerLift() || !hxApp.drawer) return;
    const x = drag.x;
    const el = untrack(() => document.querySelector('.drawer-layer:not(.peek) .drawer'));
    if (el && x > el.getBoundingClientRect().right + 6) untrack(() => { hxApp.drawer = false; });
  });

  // 全局明暗（11-07）：dimensio 自己的外观档（跟系统 / 浅 / 深）与 bridge 全局明暗双向同步。
  // bridge → dimensio：跟随系统＝auto，否则取 ui.theme；dimensio 设置里改外观 → 回写 bridge
  // （auto＝打开跟随系统，浅/深＝手动选，同时关掉跟随系统）。两条 effect 各自 untrack 对方，免得互相拉扯。
  const bridgeAppearance = () => (prefs.followSys ? 'auto' : ui.theme === 'light' ? 'light' : 'dark');
  $effect(() => {
    const want = bridgeAppearance();
    untrack(() => { if (hxApp.appearance !== want) hxSetAppearance(want); });
  });
  // 回写 bridge 时关掉全页 CSS 过渡（body、保活分页的颜色过渡同样会逐帧重绘）；点 dimensio 标志切明暗的换场进行中
  // 先不写——bridge 一换明暗就会唤醒隐藏主页的壁纸（深色挂流光 iframe、跑启动脚本），放在换场中途就是一下顿挫——
  // 等换场落幕（dimensio-theme-settled）再等一个空闲时机才写；分页卸载时还没写就立刻补上。
  let syncHeld = false;
  function syncBridge() {
    syncHeld = false;
    window.removeEventListener('dimensio-theme-settled', afterReveal);
    const a = hxApp.appearance;
    if (a === bridgeAppearance()) return;
    hxSuppressTransitions();
    if (a === 'auto') { prefs.followSys = true; savePrefs(); applyFollowSys(); }
    else { if (prefs.followSys) { prefs.followSys = false; savePrefs(); } pickTheme(a); }
  }
  function afterReveal() {
    window.removeEventListener('dimensio-theme-settled', afterReveal);
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1));
    setTimeout(() => idle(() => { if (syncHeld) syncBridge(); }, { timeout: 1000 }), 250);
  }
  $effect(() => {
    void hxApp.appearance;
    untrack(() => {
      if (syncHeld) return;
      if (!document.documentElement.dataset.hxVt) return syncBridge();
      syncHeld = true;
      window.addEventListener('dimensio-theme-settled', afterReveal);
    });
  });
  $effect(() => () => { if (syncHeld) syncBridge(); });

  // 桌面壳窗控配色跟 dimensio 自己的明暗档（跟系统 / 浅 / 深）走，而不是 bridge 主题：
  // 两者不一致时右上角三颗系统钮会与页面底色同色（白钮落白底），DesktopChrome 读
  // ui.pageChrome 优先。「跟随系统」档还要盯系统深浅切换。分页卸载即清回 null。
  $effect(() => {
    const appearance = hxApp.appearance;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      const mode = resolveMode(appearance);
      ui.pageChrome = { dark: mode === 'dark', bg: themeBg(mode) };
    };
    sync();
    mq.addEventListener?.('change', sync);
    return () => {
      mq.removeEventListener?.('change', sync);
      ui.pageChrome = null;
    };
  });

  // 会话协作（Claude ⇄ dimensio，11-03）：
  //  · Claude 页的会话消息卡 / 相关会话卡点了 dimensio 会话 → lib/sessionFamily.svelte.js 记进 ui.hxOpenSession 换到这一页，
  //    dimensio 起好（booted）之后在这里打开它；
  //  · dimensio 里点了别家的会话（Claude / Antigravity / Codex）→ 它发 dimensio:open-session { agent, id }
  //    （harness/web/src/lib/session-family.svelte.ts），这里接住（preventDefault = 有宿主接了），交给统一的 openAgentSession
  //    换到那一家的分页打开。dimensio 自己的会话它自己开，不认识的 agent 不接（它会自己提示）。
  //  · 这一页此刻开着哪条会话（dimensio 的状态在它自己的前端里）：主页通览「返回收回到这一行」、通知的「人是不是正看着它」都来问。
  //    这一页离开即卸载：两处登记跟着组件走，卸载时注销（数据层会记下注销那一刻开着的那条，收回落点照样问得到）。
  $effect(() => {
    const offSession = registerPageSession('dimensio', () => hxApp.chat?.id || '');
    registerNoticeAgent('dimensio', { watching: (sid) => (ui.screen === 'harness' || ui.screen === 'antigravity') && hxApp.chat?.id === sid });
    return () => { offSession(); registerNoticeAgent('dimensio', null); };
  });
  $effect(() => {
    const id = ui.hxOpenSession;
    if (!id || !hxApp.booted) return;
    ui.hxOpenSession = null;
    void hxOpenSession(id);
  });
  $effect(() => {
    const onOpen = (e) => {
      const d = (e && e.detail) || {};
      if (!d.id || d.agent === 'dimensio' || !isAgent(d.agent)) return;
      e.preventDefault();
      void openAgentSession({ agent: String(d.agent), sessionId: String(d.id) });
    };
    window.addEventListener('dimensio:open-session', onOpen);
    return () => window.removeEventListener('dimensio:open-session', onOpen);
  });

  // 入场期间延后挂载：dimensio 整个应用（HarnessApp）挂载一次 ~35ms，手机上 ≈140ms，压在入场转场
  // 拍新快照之前就是「点完先愣一下」。转场期间先摆一块与它同色的底板当这一页（快照拍的是它，
  // 卡片从入口长出来的就是这块底），落幕再挂真应用、内容淡入（.hxroot > .shell 的 hx-arrive）。
  // 挂载时机：卡片长到九成（入场弹簧 ~300ms，此后几何只剩几个像素的收尾）就挂，挂载的那一下卡顿
  // 落在看不出来的尾巴上；转场提前结束则立即挂。
  let armed = $state(!ui.morphing || morphElapsed() >= 300);
  $effect(() => {
    if (armed) return;
    if (!ui.morphing) { armed = true; return; }
    const wait = Math.max(0, 300 - morphElapsed());
    if (!wait) { armed = true; return; }
    const tid = setTimeout(() => { armed = true; }, wait);
    return () => clearTimeout(tid);
  });
  const placeholderBg = $derived(themeBg(resolveMode(hxApp.appearance)));

  // 6) 设置 › dimensio 点了「自定义模型服务 / 记忆」：设置已关、切到了这一页，等真应用挂上、
  //    目录与能力位到了（compat）再打开 dimensio 自己的那张面板，读完即清（lib/dimensioSettings.svelte.js）。
  $effect(() => {
    const it = ds.intent;
    if (!it || !armed || !ready || !hxApp.compat) return;
    const tid = setTimeout(() => untrack(() => {
      if (ds.intent !== it) return;
      ds.intent = null;
      if (it === 'vendors') hxApp.vendorMenu = true;
      else if (it.startsWith('vendor:')) { hxApp.vendorEditReq = it.slice(7); hxApp.vendorMenu = true; }
      else if (it === 'memory') hxOpenMemory({});
    }), 0);
    return () => clearTimeout(tid);
  });
  // 7) 模型中心：管理员在 dimensio 的「模型服务」里点「＋」/「在模型中心管理」→ 唤起 bridge 的模型中心（服务两边共用、能挂多把 Key）。
  //    成员有自己那一份、而且能给 dimensio 用时同样；没有的话这两个入口都不出现，已有的服务照常能切。
  //    「＋」(start = 'add') 开的是 App 根上的全局浮层（hubUi.sheet）；不带参数 = 打开 设置 › 模型中心 这一分区——
  //    openModelHub 内部走 openSettingsFromChat 而不是直接 openSettings：分屏格 / 独立窗口里没挂设置外壳，前者托宿主页开、
  //    后者如实回 false，VendorSheet 据此不关自己（宿主接不住时别把用户晾在空白处）。只认明确的 true 才算接住。
  loadHub();
  //    模型服务只在模型中心里配：「＋」开添加页；卡片上的铅笔开它在模型中心里的那个服务（Vertex 开 Vertex 那页）；
  //    dimensio 自己的老服务没有模型中心里的页面——交给模型中心（确认 → 照抄过去 → 删掉这边的），搬完打开新服务。
  async function moveLegacy({ legacy, name, proto }) {
    const using = hxApp.config?.provider === legacy;
    const r = await adoptDimensioService({ id: legacy, name, proto });
    if (!r) return;
    await hxReloadMeta();
    if (using) hxNewChat();   // 正在用的那家搬走了：默认已跟到新服务上，这边开一个新对话跟上（旧对话留在历史里）
    if (r.service?.id) openHubSheet({ type: 'service', id: r.service.id });
  }
  setModelHubHost({
    available: () => hubOpen() && hub.v2 && (!hub.member || hub.dimensio !== null),
    open: (target, opts) => {
      if (target && typeof target === 'object') {
        if (typeof target.service === 'string' && target.service) {
          return openHubSheet(target.service.startsWith('vertex') ? { type: 'vertex' } : { type: 'service', id: target.service }) === true;
        }
        if (typeof target.legacy === 'string' && target.legacy) { void moveLegacy(target); return true; }
        return false;
      }
      // opts.from：型号菜单那块面板的矩形——添加窗口从它原地长出来（HubService 的容器变形入场）
      return openModelHub(target === 'add' ? 'add' : null, opts) === true;
    },
  });
  // 模型中心改完回到这一页就重拉目录，新加 / 改过的服务马上进菜单。两种「改完」：全局浮层（添加 / 服务详情）关掉——
  // hubUi.sheet 由有变空；设置页关掉——模型中心首页住在设置里，设置开着时改的东西要等它关上才回到这一页。
  let sheetWas = false;
  let settingsWas = ui.settingsOpen;
  $effect(() => {
    const sheetNow = !!hubUi.sheet;
    const settingsNow = !!ui.settingsOpen;
    const closed = (sheetWas && !sheetNow) || (settingsWas && !settingsNow);
    sheetWas = sheetNow;
    settingsWas = settingsNow;
    if (closed && armed && ready) untrack(() => { void hxReloadMeta(); });
  });
  // 设置页改过 dimensio 的配置（默认型号、权限、工作空间、key……）：这一页挂着就重拉一次目录与配置，
  // 别让输入框还显示改之前的型号与档位。
  let revSeen = ds.rev;
  $effect(() => {
    const r = ds.rev;
    if (r === revSeen) return;
    revSeen = r;
    if (armed && ready) untrack(() => { void hxReloadMeta(); });
  });

  // —— 单 agent 模式 / 独立分页窗口：这一页就是根 ——
  const single = $derived(singleMode() || isPageWindow());
  // 没登录时登录框（App 的 LoginDialog）压在页上：别让 dimensio 在登录框底下就开始打 /api/harness（全是 401），
  // 先摆同色底板；登录框被关掉了，底板正中留一颗「登录」把它叫回来（这一页没登录什么也做不了）。
  const ready = $derived(!single || me.kind !== 'none');
  const placeholderDark = $derived(resolveMode(hxApp.appearance) === 'dark');
  // 侧栏底部账户行（Claude 页 .d-foot 那一行同款：头像 + 名字 · 角色 + ⌄），点开 UserMenu（设置 / 关于与更新 /
  // 工作空间 / 扫一扫，没登录多一条「登录」；没有「主页」）。行住在 harness 侧栏里（常驻列与抽屉可能各渲染
  // 一份），菜单在本页只挂一份（harness 抽屉带 transform，fixed 菜单挂在里面会被吃掉），锚点取被点那颗按钮。
  let umAnchor = $state(null);
  function toggleUserMenu(e) { umAnchor = umAnchor ? null : e.currentTarget.getBoundingClientRect(); }
  const meName = $derived(me.kind === 'none' ? t('未登录') : shownName());
  const meRole = $derived(me.kind === 'admin' ? t('管理员') : me.kind === 'user' ? (me.tier === 'pro' || me.tier === 'full' ? t('完全信任用户') : t('用户')) : '');
  const meInitial = $derived(me.kind === 'none' ? '?' : initialOf(meName));
  const meAvatar = $derived(me.kind === 'none' ? null : me.avatar || null);
  $effect(() => { if (!single) umAnchor = null; });

  // 4) 新建项目的工作空间选择器由宿主接管（dimensio 自带的目录对话框只在独立 8799 兜底）：
  //    本机桌面壳直接唤起系统原生文件夹选择器；网页/手机开 ProjectPicker（bridge 的工作空间
  //    文件管理器 + 底部「拖入选为工作空间」栏）。返回绝对路径，空串＝取消。
  //    三个 agent 走的是同一个 ProjectPicker，dimensio 只是把「要一个路径」这件事交出来。
  let pickResolve = $state(null);
  function pickWorkspace() {
    if (hasNativePickDirectory()) return nativePickDirectory('');
    return new Promise((resolve) => { pickResolve = resolve; });
  }
  function finishPick(dir) {
    const resolve = pickResolve;
    pickResolve = null;
    resolve?.(dir || '');
  }

  // 5) 全域拖放的落点：把工作空间里的一份文件投给【当前这个 dimensio 会话】。
  //    dimensio 的附件与 Claude/Codex 不是一回事——它存的是【工作空间相对路径字符串】
  //    （agent 自己去读），不是 bridge uploads 里的素材对象。所以分两种落法：
  //      · 同一个工作空间（从 dimensio 自己的工作台文件视图拖出来就是这种）→ 直接把 rel
  //        塞进 app.chat.attachments，一个字节都不用搬；
  //      · 跨工作空间（从整页工作空间 / 别的 agent 侧栏拖过来）→ 那份 rel 对 dimensio 毫无
  //        意义，先经 bridge 取字节、再走 harness 的上传落进该项目的 uploads/，然后挂它。
  //    文件夹只有同工作空间时能挂（跨空间整树搬运不在这条通路上做）。
  const normPath = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
  function hxAttach(paths) {
    if (!paths.length) return;
    hxApp.chat.attachments = [...new Set([...(hxApp.chat.attachments || []), ...paths])];
  }
  async function dropIntoDimensio(rels, ws, dirs = []) {
    const target = hxApp.config?.workspace || '';
    if (ws && normPath(ws) === normPath(target)) {
      hxAttach(rels);
      dropToast(t('已添加到 dimensio 输入框'));
      return;
    }
    dropToast(t('正在准备…'));
    let ok = 0, skipDir = 0;
    for (let i = 0; i < rels.length; i++) {
      const rel = rels[i];
      const name = String(rel).split('/').pop() || 'file';
      if (dirs[i]) { skipDir++; continue; }
      try {
        const url = apiUrl('/api/file?path=' + encodeURIComponent(rel) + (ws ? '&ws=' + encodeURIComponent(ws) : ''));
        const res = await fetch(url, { headers: authHeaders(), credentials: 'same-origin' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        await hxUploadFile('uploads/' + name, new File([blob], name));
        hxAttach(['uploads/' + name]);
        ok++;
      } catch {}
    }
    dropToast(ok ? t('已添加到 dimensio 输入框') : (skipDir ? t('跨工作空间仅支持发送文件，请先将文件夹移入此项目') : t('准备失败')));
  }

  // 5b) 任何一家的会话拖进来 = 引用那段对话（维护者 12-13，载荷与整理见 lib/sessionRef.svelte.js）：
  //     · dimensio 自己的会话 → 走它原生的会话引用（输入框里的「引用对话」芯片，发送时服务端内联摘要），同侧栏拖进输入框；
  //     · 别家的 → 让那一家整理成 Markdown（落在用户的 bridge uploads），取回内容、传进这个会话的附件目录（harness 自己
  //       上传附件的同一条路 uploadToChat），挂成附件。文件名保持 chatref 存盘名：dimensio 的输入框与气泡据此画成引用对话卡、
  //       点开去那一家打开（harness 的 lib/session-refs.ts chatRefOf）。整理期间输入框里挂一张占位卡。
  const quoting = new Set();   // 正在整理的（agent:id），连拖两下不重复引
  let pendSeq = 0;
  async function quoteIntoDimensio(ref) {
    if (!ref?.id) return;
    const chat = hxApp.chat;
    if (ref.agent === 'dimensio' && hxCanRefSessions()) {
      // 引用自己 / 超上限由它自己说一声；重复的不打扰（同侧栏拖进输入框）
      if (hxAddSessionRef(chat, { id: ref.id, title: ref.title || '' })) dropToast(t('已引用对话「{title}」', { title: ref.title || ref.id.slice(0, 8) }));
      return;
    }
    const key = ref.agent + ':' + ref.id;
    const dup = (chat.attachments || []).some((p) => { const r = parseChatRefName(p); return r && r.agent === ref.agent && r.id === ref.id; });
    if (dup || quoting.has(key)) { dropToast(t('此对话已被引用')); return; }
    quoting.add(key);
    const pend = { id: -(++pendSeq), chat: hxChatKey(chat), name: ref.title || t('引用对话'), kind: 'file', done: 0, total: 1 };
    hxAttachUp.items = [...hxAttachUp.items, pend];
    try {
      const r = await fetchQuote(ref);
      const file = r?.file || String(r?.path || '').split(/[\\/]/).pop() || '';
      if (!file) throw new Error(t('引用失败'));
      const res = await fetch(apiUrl('/api/upload/raw?name=' + encodeURIComponent(file)), { headers: authHeaders(), credentials: 'same-origin' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const rel = await hxUploadToChat(chat, file, new File([blob], file, { type: 'text/markdown' }));
      chat.attachments = [...new Set([...(chat.attachments || []), rel])];
      dropToast(t('已引用对话「{title}」', { title: r?.name || ref.title || file }));
    } catch (e) {
      const why = e?.body?.error || e?.message || '';
      dropToast(why ? t('引用失败：{reason}', { reason: tr(why) }) : t('引用失败'));
    } finally {
      quoting.delete(key);
      hxAttachUp.items = hxAttachUp.items.filter((x) => x !== pend && x.id !== pend.id);
    }
  }

  const dimensioDrop = {
    key: 'chat:dimensio', effect: 'send',
    label: (p) => (sessionRefOf(p) ? t('引用到此对话') : p?.count > 1 ? t('将 {n} 项添加到此对话', { n: p.count }) : t('添加到此对话')),
    accept: (p) => (p?.type === WS_FILE && !!p.rels?.length) || !!sessionRefOf(p),
    drop: (p) => {
      const ref = sessionRefOf(p);
      if (ref) return quoteIntoDimensio(ref);
      return dropIntoDimensio(p.rels, p.ctx?.ws || '', p.dirs);
    },
  };
  // 高亮由本组件的 effect 上（action 里开不了 $effect）；outline 不依赖定位、也不会被
  // harness 那侧的 scoped CSS 剪掉（规则写在 bridge 全局 app.css）。
  let hxChatEl = $state(null);
  $effect(() => {
    if (!hxChatEl) return;
    hxChatEl.classList.toggle('hx-dnd-on', drag.overKey === 'chat:dimensio');
  });
  // 注入给 harness 的 action：手指那套走 dropZone，鼠标那套走 HTML5 拖拽，两条同一个落法。
  // HTML5 的会话（SESSION_DT）：dragover 时只看得到类型，落下才读内容（别的窗口拖来的也认）。
  function chatDrop(node) {
    hxChatEl = node;
    const zone = dropZone(node, dimensioDrop);
    const over = (v) => node.classList.toggle('hx-dnd-on', v);
    const onOver = (e) => {
      if (!dtHasWsFiles(e) && !dtHasSessionRef(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch {}
      over(true);
    };
    const onLeave = (e) => { if (!node.contains(e.relatedTarget)) over(false); };
    const onDrop = (e) => {
      if (dtHasSessionRef(e)) {
        e.preventDefault();
        over(false);
        const ref = readSessionDT(e);
        if (ref) void quoteIntoDimensio(ref);
        return;
      }
      if (!dtHasWsFiles(e)) return;
      e.preventDefault();
      over(false);
      const d = wsDescriptorFrom(e.dataTransfer);
      if (d) dropIntoDimensio(d.rels, d.ws || '', d.dirs || []);
    };
    node.addEventListener('dragover', onOver);
    node.addEventListener('dragleave', onLeave);
    node.addEventListener('drop', onDrop);
    return {
      destroy() {
        zone.destroy();
        if (hxChatEl === node) hxChatEl = null;
        node.removeEventListener('dragover', onOver);
        node.removeEventListener('dragleave', onLeave);
        node.removeEventListener('drop', onDrop);
      },
    };
  }
</script>

<!-- 工作区外壳由宿主提供：和 Claude / Codex / Antigravity 分页同一份（见 HxWorkbench）。
     p = dimensio 交过来的 { dk 状态口子, panel 专属卡内容, icon 图标 } -->
{#snippet hxDock(p)}
  <HxWorkbench dk={p.dk} panel={p.panel} icon={p.icon} />
{/snippet}

<!-- 单 agent 模式：harness 侧栏底部的账户行（Claude 页侧栏底部那一行同款；菜单里没有「主页」）。
     配色用 dimensio 自己的令牌（--text / --text2 / --text3 / --surface3），跟它的明暗档走。 -->
{#snippet accountFoot()}
  <button class="hx-me" class:open={!!umAnchor} onclick={toggleUserMenu} aria-haspopup="menu" aria-expanded={!!umAnchor}
    title={t('设置与账户')}>
    <span class="av" class:img={!!meAvatar}>{#if meAvatar}<img src={meAvatar} alt="" draggable="false" />{:else}{meInitial}{/if}</span>
    <span class="hx-me-n">{meName}{#if meRole}<span class="hx-me-r">{` · ${meRole}`}</span>{/if}</span>
    {#if updateInfo.available}<span class="hx-me-dot" title={t('有新版本')}></span>{/if}
    <span class="hx-me-chev" aria-hidden="true">&#xe027;</span>
  </button>
{/snippet}

{#if pickResolve}
  <ProjectPicker onPick={finishPick} onClose={() => finishPick('')} />
{/if}

{#if armed && ready}
<HarnessApp
  embedded
  dockView={hxDock}
  {pickWorkspace}
  {chatDrop}
  onExit={single ? null : () => closePage(ui.screen)}
  sidebarFoot={single ? accountFoot : null}
  onOpenSettings={() => { if (!openSettingsFromChat('ag-dimensio')) hxApp.sheet = 'settings'; }}
  onOpenArtifact={(artifact, sessionId) => openPreview({
    origin: 'harness',
    id: sessionId,
    path: artifact.path,
    name: artifact.name,
    kind: artifact.kind,
  })}
  onOpenMedia={(items, index, rect) => openPreview(items.map((x, i) => ({
    // 截图 / 用户附件：地址 harness 已算好（令牌在查询串里）；kind 'file' 交给扩展名词表判（pdf / 文档 / 文本…）
    origin: 'url',
    key: 'hx:' + x.key,
    url: x.src,
    name: x.name,
    kind: x.kind === 'file' ? undefined : x.kind,
    ...(i === index && rect ? { originRect: rect } : {}),
  })), index, { host: 'app' })}
/>
{:else}
  <div class="hx-placeholder" style:background={placeholderBg}>
    {#if !ready && ui.booted && !ui.loginOpen}
      <button class="hx-login" class:dark={placeholderDark} onclick={() => (ui.loginOpen = true)}>{t('登录')}</button>
    {/if}
  </div>
{/if}

<!-- 账户行的菜单：页面级只挂一份（见 toggleUserMenu 注释）。onpick 只收菜单——选「设置」时设置外壳盖在
     整页之上，选「工作空间」时整页换走，都不用替 harness 收抽屉 -->
{#if umAnchor && single}
  <!-- 菜单配色跟 dimensio 的明暗档（它就弹在 dimensio 侧栏上），不跟 bridge 主题：两者可以不一致 -->
  <div class="hx-um" class:dark={placeholderDark}>
    <UserMenu anchor={umAnchor} onclose={() => (umAnchor = null)} onpick={() => (umAnchor = null)} onhome={null} />
  </div>
{/if}

<style>
  .hx-placeholder { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; }
  .hx-login { height: 40px; padding: 0 22px; border: 0; border-radius: 999px; font: inherit; font-family: var(--sans); font-size: 15px;
    cursor: pointer; background: #171614; color: #f4f1ea; animation: hx-arrive var(--mo-base) var(--ea-fade) both; }
  .hx-login.dark { background: #eeeae2; color: #131210; }
  /* —— 侧栏底部账户行（ClaudePage .d-me 同一套几何：36px 行、26px 圆头像、名字 14px 次级色、末尾 ⌄；
     手机加高到 44px）。圆角 / 悬停底跟 harness 侧栏的「设置」行对齐 —— */
  .hx-me { width: 100%; height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 5px; border: 0; border-radius: 10px;
    background: none; color: var(--text2); font: inherit; font-size: 14px; text-align: left; cursor: pointer; transition: background-color .12s ease, color .12s ease; }
  .hx-me.open { background: color-mix(in srgb, var(--text) 9%, transparent); color: var(--text); }
  .hx-me:active { background: color-mix(in srgb, var(--text) 8%, transparent); }
  @media (hover: hover) { .hx-me:hover { background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text); } }
  .hx-me .av { width: 26px; height: 26px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
    background: var(--surface3); color: var(--text); font-size: 12px; font-weight: 560; }
  .hx-me .av.img { overflow: hidden; }
  .hx-me .av img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .hx-me-n { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .hx-me-r { color: var(--text3); }
  .hx-me-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--st-accent); }
  .hx-me-chev { flex: none; font-family: var(--icons); font-size: 16px; line-height: 1; color: var(--text3); transition: transform .15s ease; }
  .hx-me.open .hx-me-chev { transform: rotate(180deg); }
  @media (pointer: coarse) { .hx-me { height: 44px; } .hx-me .av { width: 30px; height: 30px; font-size: 13px; } }
  /* UserMenu 读的那几个令牌按 dimensio 明暗档重给一遍（取值同 app.css 的 :root / html[data-theme="light"]）；
     display:contents 不产生盒子，照常参与继承 */
  .hx-um { display: contents;
    --text: #121212; --st-muted: #898781; --st-hover: rgba(11,11,11,.04); --st-hair: rgba(11,11,11,.05); --st-menu: #ffffff;
    --st-menu-shadow: 0 0 0 1px rgba(11,11,11,.1),0 8px 24px rgba(0,0,0,.12),0 2px 6px rgba(0,0,0,.08); }
  .hx-um.dark {
    --text: #f8f8f6; --st-muted: #97958c; --st-hover: rgba(255,255,255,.05); --st-hair: rgba(255,255,255,.07); --st-menu: #2c2c2a;
    --st-menu-shadow: 0 0 0 1px rgba(255,255,255,.09),0 8px 24px rgba(0,0,0,.45),0 2px 6px rgba(0,0,0,.3); }
  /* 真应用挂上来时内容淡入（接在入场转场的底板后面，不是凭空蹦出来）。200ms、快起：首屏标志的出场只有 0.57s，
     原来 280ms 慢起的淡入会把它开头那 100ms（水面线射开）整个吃掉 */
  :global(.hxroot > .shell.embedded) { animation: hx-arrive var(--mo-quick) var(--ea-decel) both; }
  @keyframes -global-hx-arrive { from { opacity: 0; } }
</style>
