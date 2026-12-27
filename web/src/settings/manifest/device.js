// @ts-check
// 此电脑 / 此手机 / 此浏览器：只存在本机的设置
import { LANGS, t, tc } from '../../lib/i18n.js';
import { inside, signedIn } from './make.js';

/** @type {import('./types').When} */
const on = [{ is: 'notify.on' }];

/** @type {import('./types').Page} */
const notify = {
  id: 'device/notify', group: 'device', title: t('通知'), icon: 'notify', owner: 'device', value: 'notify.summary',
  sections: [
    { id: 'main', rows: [
      { type: 'toggle', id: 'notify.on', label: t('接收通知'), bind: 'notify.on' },
    ] },
    { id: 'kinds', title: t('提醒内容'), when: on, rows: [
      { type: 'toggle', id: 'notify.question', label: t('待回复'), bind: 'notify.question' },
      { type: 'toggle', id: 'notify.permission', label: t('待批准'), bind: 'notify.permission' },
      { type: 'toggle', id: 'notify.done', label: t('已完成'), bind: 'notify.done' },
      { type: 'toggle', id: 'notify.error', label: t('失败'), bind: 'notify.error' },
      // 以前在 dimensio 页关过通知的人才会看到。只看本机快照，不去读 dimensio 的接口
      { type: 'link', id: 'notify.dimensio', label: t('dimensio 的部分通知已关闭'), owner: 'account',
        go: { page: 'agents/dimensio/sessions', row: 'dimensio.notify' }, when: [{ agent: 'dimensio' }, { is: 'notify.dimensioOff' }] },
    ] },
    { id: 'how', title: t('提醒方式'), when: on, rows: [
      { type: 'toggle', id: 'notify.inApp', label: t('横幅'), bind: 'notify.inApp' },
      { type: 'toggle', id: 'notify.preview', label: t('显示内容详情'), bind: 'notify.preview', sub: { ref: 'notify.previewNote' } },
      { type: 'toggle', id: 'notify.sound', label: t('声音'), bind: 'notify.sound' },
      { type: 'choice', id: 'notify.tone', label: t('提示音'), bind: 'notify.tone', indent: true, when: [{ is: 'notify.sound' }], preview: 'notify.hear' },
      { type: 'toggle', id: 'notify.vibrate', label: t('振动'), bind: 'notify.vibrate', when: [{ cap: 'vibrate' }] },
      { type: 'choice', id: 'notify.vibe', label: t('振动方式'), bind: 'notify.vibe', indent: true, when: [{ cap: 'vibrate' }, { is: 'notify.vibrate' }], preview: 'notify.feel' },
    ] },
    { id: 'system', when: on, rows: [
      { type: 'toggle', id: 'notify.keepAlive', label: t('后台接收通知'), bind: 'notify.keepAlive', when: [{ cap: 'android.notices' }] },
      { type: 'link', id: 'notify.osSettings', label: t('系统通知设置'), go: { act: 'notify.openOsSettings' }, when: [{ cap: 'android.notifySettings' }], qa: 'skip' },
      { type: 'status', id: 'notify.browser', label: t('浏览器通知'), bind: 'notify.browser', sub: { ref: 'notify.browserNote' }, when: [{ cap: 'browser.notify' }, { is: 'notify.browserAsk' }], qa: 'skip',
        acts: [{ id: 'allow', label: t('允许'), act: 'notify.askBrowser', when: [{ is: 'notify.browser', eq: 'default' }] }] },
      { type: 'action', id: 'notify.test', label: t('测试通知'), act: 'notify.test', verb: t('发送'), done: t('已发送') },
    ] },
    // 不跟着「接收通知」走：手机操控也要它，关着通知时也得能开
    { id: 'background', rows: [
      { type: 'status', id: 'notify.battery', label: t('后台运行'), bind: 'notify.battery', when: [{ cap: 'android.battery' }], qa: 'skip',
        acts: [{ id: 'grant', label: t('开启'), act: 'notify.grantBattery', when: [{ not: [{ is: 'notify.battery' }] }] }] },
    ] },
  ],
};

/** @type {import('./types').Page} */
const general = {
  id: 'device/general', group: 'device', title: t('通用'), icon: 'general', owner: 'device',
  sections: [
    // 切换即整页重载，有未保存的改动时由外壳先问
    { id: 'lang', rows: [
      { type: 'choice', id: 'general.lang', label: t('语言'), bind: 'general.lang', as: 'segment', options: LANGS },
    ] },
    { id: 'media', rows: [
      { type: 'toggle', id: 'general.fullRes', label: t('加载原图'), bind: 'general.fullRes' },
      // 只有触屏的长按路径读它
      { type: 'toggle', id: 'general.sysSelect', label: t('使用系统文本选择'), bind: 'general.sysSelect', when: [{ touch: true }] },
    ] },
    { id: 'startup', rows: [
      { type: 'toggle', id: 'general.autostart', label: t('登录 Windows 时打开 Bridge'), bind: 'general.autostart', when: [{ cap: 'desktop.autostart' }], qa: 'skip' },
    ] },
    // 服务器停用了这个插件，已经开着的也得能关
    { id: 'perf', when: [{ cap: 'android.perf' }, { any: [[{ plugin: 'perf-watch' }], [{ is: 'general.perf' }]] }], rows: [
      { type: 'toggle', id: 'general.perf', label: t('性能监控'), bind: 'general.perf', note: t('记录耗电、帧率与卡顿，并上传至服务器用于分析原因。不记录对话内容。') },
      { type: 'status', id: 'general.perfLog', label: t('已记录'), bind: 'general.perfLog', sub: { ref: 'general.perfSent' }, when: [{ is: 'general.perf' }], qa: 'skip' },
    ] },
  ],
};

/** 主页、壁纸那几样：只开一个分页时没有主页；壁纸功能关着时不出 @type {import('./types').When} */
const walls = [{ single: false }, { plugin: 'wallpapers' }];

/** @type {import('./types').Page} */
const look = {
  id: 'device/look', group: 'device', title: t('外观'), icon: 'appearance', owner: 'device', value: 'look.mode', width: 'wide',
  sections: [
    { id: 'main', rows: [
      // 随时间变化开着时三个都不算选中，第二行写明现在归它管
      { type: 'choice', id: 'look.mode', label: t('主题'), bind: 'look.mode', as: 'segment', sub: { ref: 'look.modeNote' },
        options: [{ value: 'light', label: t('浅色') }, { value: 'dark', label: t('深色') }, { value: 'auto', label: t('跟随系统') }] },
    ] },
    { id: 'wallpaper', title: t('壁纸'), when: walls, rows: [
      { type: 'panel', id: 'look.walls', panel: 'Wallpapers', find: [
        { row: 'look.wall.light', label: t('浅色主题壁纸') }, { row: 'look.wall.dark', label: t('深色主题壁纸') }, { row: 'look.upload', label: t('上传壁纸'), when: [signedIn] },
      ] },
      { type: 'link', id: 'look.stage', label: t('实景预览'), go: { act: 'look.stage' }, when: [{ is: 'look.atHome' }] },
      // 两个主题用着同一张明暗通用的壁纸时才起作用
      { type: 'toggle', id: 'look.clock', label: t('随时间变化'), bind: 'look.clock', when: [{ is: 'look.dual' }] },
      { type: 'toggle', id: 'look.spatial.light', label: t('浅色主题空间壁纸'), bind: 'look.spatial.light', when: [{ is: 'look.depth.light' }] },
      { type: 'number', id: 'look.amp.light', label: t('浅色主题景深'), bind: 'look.amp.light', min: 0, max: 100, unit: '%', slider: true, live: true, indent: true, when: [{ is: 'look.spatial.light' }] },
      { type: 'toggle', id: 'look.spatial.dark', label: t('深色主题空间壁纸'), bind: 'look.spatial.dark', when: [{ is: 'look.depth.dark' }] },
      { type: 'number', id: 'look.amp.dark', label: t('深色主题景深'), bind: 'look.amp.dark', min: 0, max: 100, unit: '%', slider: true, live: true, indent: true, when: [{ is: 'look.spatial.dark' }] },
      { type: 'link', id: 'look.flux', label: t('流体壁纸'), go: { page: 'device/flux' } },
      // 有参数的壁纸一张一行，名字随壁纸走
      { type: 'list', id: 'look.tunes', label: t('壁纸参数'), items: 'look.tunes', when: [{ is: 'look.tunable' }] },
    ] },
    { id: 'interface', title: t('界面'), rows: [
      { type: 'toggle', id: 'look.motion', label: t('转场动画'), bind: 'look.motion' },
      { type: 'link', id: 'look.home', label: t('主页布局'), go: { page: 'device/home' }, value: 'home.state' },
    ] },
    // 不看壁纸功能开没开：关着只是不能换壁纸，主页照样画着现在这张
    { id: 'advanced', title: t('高级'), fold: true, when: [{ single: false }, { cap: 'android.nativeWall' }], rows: [
      { type: 'toggle', id: 'look.native', label: t('原生渲染壁纸'), bind: 'look.native', qa: 'skip' },
    ] },
  ],
};

/** 安卓 App 与桌面客户端才换得了服务器：网页开在哪个地址上就连着哪台 @type {import('./types').When} */
const movable = [{ any: [[{ on: 'android' }], [{ cap: 'desktop.connection' }]] }];

/** 断线、未登录时也要能进：换地址就在这里 @type {import('./types').Page} */
const server = {
  id: 'device/server', group: 'device', title: t('服务器连接'), icon: 'connect', owner: 'device', value: 'connection.state', sections: [
    { id: 'now', rows: [
      // 安卓 App 存着好几台，名字是自己起的；别处没有名字可改，名字就是地址的不另写，下一行有地址
      { type: 'text', id: 'connection.rename', label: t('服务器名称'), bind: 'connection.rename', max: 24, when: [{ is: 'connection.switchable' }] },
      { type: 'status', id: 'connection.name', label: t('当前服务器'), bind: 'connection.name', when: [{ not: [{ is: 'connection.switchable' }] }, { is: 'connection.name' }] },
      { type: 'status', id: 'connection.route', label: t('当前线路'), bind: 'connection.route', sub: { ref: 'connection.address' },
        note: (cx) => (cx.on === 'desktop' && !cx.cap('desktop.connection') ? t('如需更换服务器，请使用托盘菜单中的「更换服务器…」。') : '') },
      { type: 'status', id: 'connection.public', label: t('公网地址'), bind: 'connection.public', sub: { ref: 'connection.publicAt' }, owner: 'server', when: [signedIn],
        acts: [{ id: 'copy', label: t('复制'), act: 'connection.copyPublic', done: t('已复制'), when: [{ is: 'connection.public' }] }] },
      { type: 'link', id: 'connection.change', label: t('更换服务器'), go: { sheet: 'ServerAddress', title: t('更换服务器') }, when: movable },
      { type: 'link', id: 'connection.manage', label: t('线路管理'), owner: 'server', go: { page: 'server/network' }, when: [inside] },
    ] },
    { id: 'lines', title: t('线路'), when: [{ is: 'connection.multi' }], rows: [
      { type: 'list', id: 'connection.lines', label: t('线路'), items: 'connection.lines' },
    ] },
    { id: 'others', title: t('其他服务器'), when: [{ is: 'connection.switchable' }], rows: [
      { type: 'list', id: 'connection.others', label: t('其他服务器'), items: 'connection.others', when: [{ is: 'connection.others' }] },
      // 整页重载后落在「连接服务器」那一屏，那里有扫码和填地址两种方式
      { type: 'action', id: 'connection.add', icon: 'plus', label: t('添加服务器'), act: 'connection.add', qa: 'skip' },
    ] },
  ],
};

/** 检查、下载、安装都问客户端或 App；连本机工程的客户端没有这一套，只写版本 @type {import('./types').When} */
const updates = [{ any: [[{ on: 'android' }], [{ cap: 'desktop.updates' }]] }];

/** @type {import('./types').Page} */
const update = {
  id: 'device/update', group: 'device', title: t('软件更新'), icon: 'update', owner: 'device', attention: 'update.ready', when: [{ on: ['android', 'desktop'] }], sections: [
    { id: 'main', rows: [
      { type: 'status', id: 'update.version', label: t('当前版本'), bind: 'update.version', sub: { ref: 'update.line' }, note: (cx) => String(cx.read('update.note') || ''), qa: 'skip',
        acts: [{ id: 'check', label: t('检查更新'), act: 'update.check', busy: t('正在检查…'), when: [...updates, { is: 'update.phase', in: ['idle', 'latest', 'checking', 'done'] }] }] },
      { type: 'status', id: 'update.next', label: t('新版本'), bind: 'update.next', sub: { ref: 'update.nextNote' }, when: [{ is: 'update.has' }], qa: 'skip', acts: [
        { id: 'get', label: t('下载'), act: 'update.check', busy: t('正在检查…'), when: [{ is: 'update.phase', eq: 'available' }] },
        { id: 'install', label: t('立即更新'), act: 'update.install', busy: t('正在启动安装程序…'), when: [{ is: 'update.phase', eq: 'ready' }] },
        { id: 'again', label: t('重试'), act: 'update.check', busy: t('正在检查…'), when: [{ is: 'update.phase', eq: 'failed' }] },
        { id: 'cancel', label: tc('update', '取消等待'), act: 'update.cancelWait', when: [{ is: 'update.phase', eq: 'waiting' }] },
      ] },
      { type: 'action', id: 'update.now', label: t('立即安装'), act: 'update.installNow', verb: t('安装'), busy: t('正在启动安装程序…'), when: [{ is: 'update.phase', eq: 'waiting' }], qa: 'skip',
        confirm: { title: t('立即安装更新？'), body: t('进行中的对话将中断。'), yes: t('立即安装') } },
      { type: 'action', id: 'update.discard', label: (cx) => (cx.read('update.phase') === 'ready' ? t('丢弃已下载的新版本') : t('取消下载')), act: 'update.discard', verb: (cx) => (cx.read('update.phase') === 'ready' ? t('丢弃') : t('取消')), when: [{ on: 'android' }, { is: 'update.phase', in: ['downloading', 'ready'] }], qa: 'skip' },
      { type: 'link', id: 'update.page', label: t('前往发布页下载'), go: { url: 'update.page' }, when: [{ on: 'android' }, { is: 'update.noBuild' }], qa: 'skip' },
    ] },
    { id: 'how', rows: [
      { type: 'toggle', id: 'update.auto', label: t('自动检查并下载更新'), bind: 'update.auto', when: updates },
      { type: 'status', id: 'update.permission', label: t('安装权限'), bind: 'update.permission', when: [{ on: 'android' }], qa: 'skip',
        acts: [{ id: 'grant', label: t('前往设置'), act: 'update.permit', when: [{ not: [{ is: 'update.permission' }] }] }] },
    ] },
    { id: 'device', title: t('设备信息'), when: [{ on: 'android' }], rows: [
      { type: 'status', id: 'update.system', label: t('系统'), bind: 'update.system' },
      { type: 'status', id: 'update.model', label: t('机型'), bind: 'update.model' },
      { type: 'status', id: 'update.first', label: t('首次安装'), bind: 'update.first' },
      { type: 'status', id: 'update.last', label: t('最近更新'), bind: 'update.last' },
    ] },
  ],
};

/** 客户端给什么动作就有什么；登记在这里的搜得到 @param {string} id @param {string} label @returns {import('./types').Find} */
const key = (id, label) => ({ row: `keys.${id}`, label, when: [{ is: `keys.has.${id}` }] });

/** @param {import('./types').Cx} cx */
const controlTitle = (cx) => (cx.on === 'desktop' ? t('让 agent 操作此电脑') : t('让 agent 操作此手机'));

/** @type {import('./types').When} */
const pc = [{ cap: 'desktop.localPc' }];
/** @type {import('./types').When} */
const pcOn = [...pc, { not: [{ is: 'control.mode', eq: 'off' }] }];
/** 三档全站一种写法，和「我的设备」里写的一样 @type {import('./types').Option[]} */
const TIERS = [{ value: 'off', label: tc('开关', '关闭') }, { value: 'observe', label: t('仅查看') }, { value: 'control', label: t('可操作') }];
/** @type {import('./types').When} */
const mobile = [{ cap: 'android.phoneControl' }];
/** @type {import('./types').When} */
const mobileOn = [...mobile, { is: 'phone.on' }];
/** 都问客户端或 App，拨测碰不得：逐行要人点，流程用假桥走 @type {'skip'} */
const byHand = 'skip';

/** @type {import('./types').Page} */
const control = {
  id: 'device/control', group: 'device', title: controlTitle, icon: 'remote', owner: 'device', value: 'control.state',
  when: [{ any: [pc, [...mobile, { plugin: 'phone-control' }]] }], sections: [
    // 升到「可操作」由客户端弹系统确认，这里不再问一遍
    { id: 'pc', when: pc, rows: [
      { type: 'choice', id: 'control.mode', label: t('操作权限'), bind: 'control.mode', as: 'segment', options: TIERS, qa: byHand,
        note: (cx) => (cx.read('control.mode') === 'off' ? '' : cx.read('control.shortcut') ? t('被操作时，屏幕顶部将显示提示条，可随时急停或按 {shortcut} 停止。权限由此电脑设定，服务器无法更改。', { shortcut: String(cx.read('control.shortcut')) }) : t('被操作时，屏幕顶部将显示提示条，可随时急停。权限由此电脑设定，服务器无法更改。')) },
      { type: 'status', id: 'control.running', label: t('进行中的操作'), bind: 'control.doing', sub: { ref: 'control.doingNote' }, when: [{ is: 'control.active' }], qa: byHand, acts: [{ id: 'stop', label: t('停止并关闭权限'), act: 'control.stop' }] },
      { type: 'status', id: 'control.link', label: t('与服务器的连接'), bind: 'control.link', sub: { ref: 'control.linkNote' }, qa: byHand,
        acts: [{ id: 'again', label: t('重新连接'), act: 'control.reconnect', busy: t('正在连接…'), when: [{ is: 'control.canReconnect' }] }] },
    ] },
    { id: 'apps', title: t('可操作的程序'), when: [{ cap: 'desktop.localPcOptions' }, { is: 'control.mode', eq: 'control' }], rows: [
      { type: 'choice', id: 'control.scope', label: t('范围'), bind: 'control.scope', as: 'segment', options: [{ value: 'all', label: t('不限制') }, { value: 'apps', label: t('按应用授权') }], qa: byHand },
      { type: 'list', id: 'control.apps', label: t('始终允许的程序'), items: 'control.apps', empty: t('暂无始终允许的程序'), when: [{ is: 'control.scope', eq: 'apps' }], qa: byHand },
    ] },
    { id: 'more', when: pc, rows: [
      { type: 'toggle', id: 'control.esc', label: t('按 Esc 停止'), bind: 'control.esc', sub: { ref: 'control.escNote' }, when: pcOn, qa: byHand },
      { type: 'status', id: 'control.extension', label: t('浏览器扩展 Web Bridge'), bind: 'control.extension', sub: { ref: 'control.extensionNote' }, when: [{ cap: 'desktop.webBridge' }], qa: byHand,
        acts: [{ id: 'install', label: (cx) => (cx.read('control.extension') ? t('安装到其他浏览器…') : t('安装到浏览器…')), act: 'control.install' }] },
    ] },
    { id: 'advanced', title: t('高级'), fold: true, when: [...pcOn, { cap: 'desktop.localPcOptions' }], rows: [
      { type: 'choice', id: 'control.pointer', label: t('默认鼠标操作方式'), bind: 'control.pointer', as: 'segment', options: [{ value: 'foreground', label: t('真实鼠标') }, { value: 'background', label: t('后台') }], qa: byHand },
    ] },

    // 悬浮外壳不跟着操控走：操控关着时也能先设好
    { id: 'phone', when: mobile, rows: [
      { type: 'toggle', id: 'phone.on', label: t('允许 agent 操控此手机'), bind: 'phone.on', qa: byHand },
      { type: 'toggle', id: 'phone.shell', label: t('操作时显示悬浮外壳'), bind: 'phone.shell', when: [{ cap: 'android.overlay' }], qa: byHand },
    ] },
    { id: 'rights', title: t('权限'), when: mobileOn, rows: [
      { type: 'status', id: 'phone.access', label: t('无障碍权限'), bind: 'phone.access', qa: byHand, acts: [{ id: 'open', label: t('前往设置'), act: 'phone.openAccess' }] },
      { type: 'status', id: 'phone.ime', label: t('Bridge 输入法'), bind: 'phone.ime', qa: byHand, acts: [{ id: 'open', label: (cx) => (cx.read('phone.ime') ? t('选择输入法') : t('前往设置')), act: 'phone.openIme' }] },
      { type: 'status', id: 'phone.battery', label: t('后台运行'), bind: 'phone.battery', when: [{ cap: 'android.battery' }], qa: byHand, acts: [{ id: 'open', label: t('前往'), act: 'phone.openBattery' }] },
      { type: 'link', id: 'phone.details', label: t('自启动与后台活动'), go: { act: 'phone.openDetails' }, qa: byHand },
    ] },
    { id: 'estop', title: t('急停'), when: [...mobileOn, { cap: 'android.phonePolicy' }], note: (cx) => (cx.read('phone.estop') && !cx.read('phone.estopStuck') ? t('操作期间按住音量下键约 0.5 秒即可立即停止，之后 20 秒内不接受新操作。') : ''), rows: [
      { type: 'toggle', id: 'phone.estop', label: t('音量下键急停'), bind: 'phone.estop', qa: byHand },
      { type: 'link', id: 'phone.estopFix', label: t('打开无障碍设置'), sub: t('将 Bridge 关闭并重新开启后，急停才能生效'), go: { act: 'phone.openAccess' }, when: [{ is: 'phone.estopStuck' }], qa: byHand },
    ] },
    { id: 'phoneApps', title: t('可操作的应用'), when: [...mobileOn, { cap: 'android.phonePolicy' }], note: (cx) => (cx.read('phone.scope') === 'ask' ? t('支付、银行与密码类应用需在每个会话中单独授权。') : ''), rows: [
      { type: 'choice', id: 'phone.scope', label: t('范围'), bind: 'phone.scope', as: 'segment', options: [{ value: 'all', label: t('不限制') }, { value: 'ask', label: t('按应用授权') }], qa: byHand },
      { type: 'list', id: 'phone.apps', label: t('始终允许的应用'), items: 'phone.apps', empty: t('暂无始终允许的应用'), when: [{ is: 'phone.scope', eq: 'ask' }], qa: byHand },
    ] },
  ],
};

/** @type {import('./types').Page[]} */
const pages = [
  general,
  look,
  // 滑块由 lib/state.svelte.js、lib/wallpaperTune/schema.js 的参数表生成
  { id: 'device/flux', group: 'device', parent: 'device/look', title: t('流体壁纸'), owner: 'device', when: [...walls, { is: 'look.fluxOn' }], sections: [], more: 'look.fluxSections' },
  { id: 'device/tune', group: 'device', parent: 'device/look', title: t('壁纸参数'), owner: 'device',
    when: walls, arg: { title: 'look.tuneTitle', exists: 'look.tunable' }, sections: [], more: 'look.tuneSections' },
  { id: 'device/home', group: 'device', parent: 'device/look', title: t('主页布局'), owner: 'device', when: [{ single: false }], sections: [
    { id: 'entries', rows: [{ type: 'panel', id: 'home.entries', panel: 'HomeLayout' }] },
    { id: 'reset', rows: [{ type: 'action', id: 'home.reset', label: t('恢复默认'), act: 'home.reset', verb: tc('defaults', '恢复'), when: [{ is: 'home.changed' }] }] },
  ] },
  notify,
  { id: 'device/keys', group: 'device', title: t('快捷键'), icon: 'keys', owner: 'device', when: [{ cap: 'desktop.shortcuts' }], sections: [
    { id: 'list', rows: [{ type: 'panel', id: 'keys.list', panel: 'Shortcuts', find: [
      key('quick-ask', t('快速提问')), key('toggle-window', t('显示或隐藏主窗口')), key('focus-pending', t('跳转到待回复的轮次')), key('new-session', t('新建会话')),
      key('stop-local-pc', t('本机 Agent 急停')), key('stop-remote-control', t('远程控制急停')),
    ] }] },
    { id: 'reset', rows: [{ type: 'action', id: 'keys.reset', label: t('全部恢复默认'), act: 'keys.resetAll', verb: tc('defaults', '恢复'), confirm: { title: t('全部快捷键恢复默认？'), body: t('已更改和已停用的快捷键都将恢复为默认组合键。'), yes: t('恢复默认') } }] },
  ] },
  server,
  control,
  // 能进「运行状况」就去那里的「本机服务器」一节，不能（没登录、不是管理员、服务器停着）就开客户端的「启停与日志」窗口：由 act 决定
  { id: 'device/local-server', group: 'device', title: t('本机服务器'), icon: 'server', owner: 'device', value: 'localServer.state', go: { act: 'localServer.open' },
    when: [{ serverHere: true }, { cap: 'desktop.serverProcess' }], sections: [] },
  update,
];
export default pages;
