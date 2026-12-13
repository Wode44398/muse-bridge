<script>
  // 命令面板在 App 里的挂载点：全站只有这一处听 Ctrl / ⌘ + K。
  // 冒泡阶段听：编辑器先接住的（md 编辑器的 Ctrl+K 是插链接）不抢。设置、登录、启动画面盖着的时候不呼出。
  // 面板开着时：登记一层返回（手机的系统返回键 / 边缘右滑先收面板）；桌面壳里让原生浏览器视图让位（它恒在网页之上）。
  import Palette from './Palette.svelte';
  import { palette } from '../../lib/palette.svelte.js';
  import { ui, me } from '../../lib/state.svelte.js';
  import { layout } from '../../lib/layout.svelte.js';
  import { homeGlass } from '../../lib/figmaHomeGlass.svelte.js';
  import { hasBackground, glassState } from '../collab/glass/engine.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { pushNativeOverlay } from '../../lib/nativeDesktop.js';
  import { loginPage } from '../../lib/login/page.svelte.js';
  import { watchPullDown } from '../../lib/palette/pulldown.js';
  import { loadSessions } from '../../lib/palette/sessions.svelte.js';
  import { loadOps } from '../../lib/palette/commands.svelte.js';

  const blocked = () => me.kind === 'none' || !ui.booted || ui.settingsOpen || ui.loginOpen || ui.serverAdminOpen || ui.pairScan || ui.serverSwitcherOpen || loginPage.finishing;
  function onKey(e) {
    if (e.defaultPrevented || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || (e.key !== 'k' && e.key !== 'K')) return;
    if (!palette.open && blocked()) return;
    e.preventDefault();
    palette.toggle();
  }
  // 第一次呼出就该有东西：登录后闲下来先把四家的会话列表和操作表拉一遍。
  // 之后每次呼出都是先摆上一次的、再悄悄更新；不预拉的话头一次是空的，数据到了整列再换一遍。
  $effect(() => {
    if (!ui.booted || me.kind === 'none') return;
    const id = setTimeout(() => { loadSessions(); loadOps(); }, 2500);
    return () => clearTimeout(id);
  });
  // 手机没有键盘：主页空白处下拉呼出（分页里走侧栏的「搜索」）
  $effect(() => {
    if (!layout.compact) return;
    return watchPullDown({ enabled: () => ui.screen === 'home' && !palette.open && !blocked(), fire: () => palette.show() });
  });
  $effect(() => { if (palette.open) return pushBackLayer(() => palette.close(), { screen: null, name: 'palette' }); });
  $effect(() => { if (palette.open) return pushNativeOverlay(); });
  // 盖在面板上面的层一开（从面板里打开了设置），面板就收
  $effect(() => { if (palette.open && (ui.settingsOpen || me.kind === 'none')) palette.close(); });

  // 这三样在呼出的那一刻定，开着的时候不换（动画途中换材质会闪）
  let shape = $state({ real: false, solid: false, dark: true });
  $effect(() => {
    if (!palette.open) return;
    const home = ui.screen === 'home';
    // 主页：玻璃引擎拿得到壁纸就画真玻璃；手机 App 的原生壁纸垫在网页底下、网页采不到，底改成不透的
    shape = {
      real: home && hasBackground() && !glassState.native && !homeGlass.native,
      solid: home && !!homeGlass.native,
      dark: home ? ui.glassMode !== 'B' : (ui.pageChrome ? !!ui.pageChrome.dark : ui.theme === 'dark'),
    };
  });
  // 明暗在面板开着时被改了（面板里就能切）：跟着换
  const dark = $derived(palette.open && ui.screen !== 'home' && !ui.pageChrome ? ui.theme === 'dark' : palette.open && ui.screen === 'home' ? ui.glassMode !== 'B' : shape.dark);
</script>

<svelte:window onkeydown={onKey} />

<Palette m={palette} {dark} phone={layout.compact} real={shape.real} solid={shape.solid} />
