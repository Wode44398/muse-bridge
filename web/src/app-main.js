// 完整 app 的挂载（由 main.js 在界面语言与字典就绪后动态加载，见 lib/i18n.js）。
import './settings/dev/installBridge.js';   // 必须最先：dev ?dmock 装假的桌面客户端桥（生产构建为空模块）
import { mount } from 'svelte';
import { IS_SHARE } from './lib/share.js';
import App from './App.svelte';
import { setBootAttr, dropFirstFrame } from './lib/boot/intro.js';
import SharePage from './components/SharePage.svelte';

// 桌面壳只靠 feature detect 激活；同一份 bundle 在网页与 Android 中不加任何类。
if (window.BridgeDesktop) document.documentElement.dataset.desktop = '1';
import './lib/selection.js';    // 选区的墨 + 正文右键菜单（必须在 nativeMenu 之前：先登记的右键监听先跑）
import './lib/nativeMenu.js';   // 桌面壳原生右键菜单（无桥=空操作）
import './lib/mediaHeal.js';   // 全站媒体元素加载失败自愈（LAN→隧道 / 换 token / 重试），新写的 <img> 不用再各挂 onerror
import { watchNativeDrag } from './lib/dragRightTap.js';
import './lib/scrollbars.js';   // 全站滚动条：滚动或鼠标移到滚条上才显形、停下隐身；拉宽把手在拇指上让开

watchNativeDrag();   // 左键拖着东西时右键顶替左键（侧栏会话行、桌面壳拖文件走的那条通道）

// /w/<token> = 公开只读分享工作空间，挂轻量 SharePage（复用 FilesPanel + 预览查看器）；
// 其余照常挂完整 App。分享页不跑 App 的登录/LAN/恢复 boot。
const Root = IS_SHARE ? SharePage : App;

// dev-only：?dkit 挂桌面基件画廊、?dglass 挂玻璃双引擎画廊、?look 挂多孔桥控件的陈列页（都不跑 App）。
// DEV 守卫下 prod 构建整段死代码消除。
let app;
const devQ = import.meta.env.DEV ? new URLSearchParams(location.search) : null;
if (devQ?.has('dkit')) {
  app = import('./desktop/kit/KitGallery.svelte').then(({ default: KitGallery }) =>
    mount(KitGallery, { target: document.getElementById('app') }));
} else if (devQ?.has('look')) {
  setBootAttr(''); dropFirstFrame();   // 首帧封面平时由 App 的入场接手撤掉，这里没有 App
  app = import('./look/dev/Gallery.svelte').then(({ default: Gallery }) => mount(Gallery, { target: document.getElementById('app') }));
} else if (devQ?.has('dglass')) {
  app = import('./desktop/glass/GlassGallery.svelte').then(({ default: GlassGallery }) =>
    mount(GlassGallery, { target: document.getElementById('app') }));
} else if (devQ?.has('dvs')) {
  // 原版 liquid-glass vs bridge GL 最终版——可拖对比页
  document.documentElement.dataset.desktop = '1';
  app = import('./desktop/glass/GlassCompare.svelte').then(({ default: GlassCompare }) =>
    mount(GlassCompare, { target: document.getElementById('app') }));
} else if (devQ?.has('dhome')) {
  // 桌面主页单页验收（壁纸+Dock+Ctrl+K；无需登录/后端）
  document.documentElement.dataset.desktop = '1';
  app = Promise.all([import('./desktop/home/DesktopHome.svelte'), import('./lib/state.svelte.js')])
    .then(([{ default: DesktopHome }, { ui }]) => {
      ui.booted = true;
      return mount(DesktopHome, { target: document.getElementById('app') });
    });
} else if (devQ?.has('dsettings')) {
  // 桌面设置逻辑板单页验收（=light 预置亮色）
  document.documentElement.dataset.desktop = '1';
  if (devQ.get('dsettings') === 'light') document.documentElement.dataset.theme = 'light';
  // &dmock：装上假的桌面客户端桥，让只在 Electron 里出现的分区也能在浏览器里验（settings/dev/installBridge.js）
  app = Promise.all([import('./desktop/settings/SettingsDesktop.svelte'), import('./lib/state.svelte.js')])
    .then(([{ default: SettingsDesktop }, { setTheme }]) => {
      setTheme(devQ.get('dsettings') === 'light' ? 'light' : 'dark');   // 设置页明暗读 ui.theme
      return mount(SettingsDesktop, { target: document.getElementById('app') });
    });
} else if (devQ?.has('settings-window')) {
  // 新设置外壳按独立窗口的样子单开（不进主界面）；&sampler 加一页，把每种行、写操作的每种结果都摆出来
  // 桌面专有的几节加 &dmock；这样开的没有「旧版」可退，点还没搬的页不会有反应
  if (devQ.has('dmock')) document.documentElement.dataset.desktop = '1';
  setBootAttr(null); dropFirstFrame();
  app = Promise.all([import('./settings/index.js'), devQ.has('sampler') ? import('./settings/index.js').then((m) => m.loadSampler()) : null, import('./lib/state.svelte.js'), import('./lib/api.js')])
    .then(async ([{ loadShellForDev }, , { ui, applyMe }, { api }]) => {
      ui.booted = true;
      try { applyMe(await api.auth()); } catch (e) { if (e?.body && typeof e.body === 'object') applyMe(e.body); }
      return mount(await loadShellForDev(), { target: document.getElementById('app'), props: { mode: 'window' } });
    });
} else {
  // 开机首帧封面（index.html 的 #boot-cover + html[data-boot]）只有 App 的入场会撤；别的根（分享页）
  // 不演入场，挂载前自己撤掉，免得永远盖在页面上（index.html 已按路径跳过，这里兜底以后新加的公开页）。
  if (Root !== App) { setBootAttr(null); dropFirstFrame(); }
  app = mount(Root, { target: document.getElementById('app') });
}

export default app;
