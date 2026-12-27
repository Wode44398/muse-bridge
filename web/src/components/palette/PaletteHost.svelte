<script>
  // 命令面板在 App 里的挂载点：全站只有这一处听 Ctrl / ⌘ + K。
  // 冒泡阶段听：编辑器先接住的（md 编辑器的 Ctrl+K 是插链接）不抢。设置、登录、启动画面盖着的时候不呼出。
  // 面板开着时：登记一层返回（手机的系统返回键 / 边缘右滑先收面板）；桌面壳里让原生浏览器视图让位（它恒在网页之上）。
  import Palette from './Palette.svelte';
  import PullPanel from './PullPanel.svelte';
  import { palette } from '../../lib/palette.svelte.js';
  import { ui, me } from '../../lib/state.svelte.js';
  import { layout, pointer } from '../../lib/layout.svelte.js';
  import { homeGlass } from '../../lib/figmaHomeGlass.svelte.js';
  import { pushBackLayer, backLayerOpen } from '../../lib/nav.js';
  import { pushNativeOverlay, isNativeDesktop } from '../../lib/nativeDesktop.js';
  import { loginPage } from '../../lib/login/page.svelte.js';
  import { watchPullDown } from '../../lib/palette/pulldown.js';
  import { loadSessions } from '../../lib/palette/sessions.svelte.js';
  import { loadOps } from '../../lib/palette/commands.svelte.js';
  import { warmRoutines } from '../../lib/palette/extras.svelte.js';

  const blocked = () => me.kind === 'none' || !ui.booted || ui.settingsOpen || ui.loginOpen || ui.serverAdminOpen || ui.pairScan || ui.serverSwitcherOpen || loginPage.finishing;
  function onKey(e) {
    if (e.defaultPrevented || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || (e.key !== 'k' && e.key !== 'K')) return;
    if (!palette.open && blocked()) return;
    e.preventDefault();
    palette.toggle({ key: true });
  }
  // 第一次呼出就该有东西：登录后闲下来先把四家的会话列表、操作表和定时任务拉一遍。
  // 之后每次呼出都是先摆上一次的、再悄悄更新；不预拉的话头一次是空的，数据到了整列再换一遍。
  $effect(() => {
    if (!ui.booted || me.kind === 'none') return;
    const id = setTimeout(() => { loadSessions(); loadOps(); warmRoutines(); }, 2500);
    return () => clearTimeout(id);
  });
  // 用手指的屏（手机、折叠屏展开、平板）：主页空白处往下拉，胶囊和 Dock 跟着手指长成面板和搜索框（分页里走侧栏的「搜索」）。
  // 看的是用什么指、不只看多宽：折叠屏开合时一直是同一个面板，开着的时候展开也只是重新排一遍
  // 桌面客户端一直用电脑那一个：它的主页没有账户胶囊可变，窗口再窄也是键盘呼出的
  const touchy = $derived(!isNativeDesktop() && (layout.compact || !pointer.fine));
  let panel = $state();
  $effect(() => {
    if (!touchy || ui.screen !== 'home') return;
    const home = document.querySelector('.home');
    if (!home) return;
    return watchPullDown(home, {
      // 主页上开着别的层（协作详情卡、展开的一叠、菜单、「更多」）时，往下拖归它们
      enabled: () => !!panel && !palette.open && !palette.leaving && !blocked() && !ui.morphing && !backLayerOpen('home'),
      // 问号：手指正按着的时候换了面板（平板接上鼠标），电脑那一个没有这几样
      arm: () => panel?.arm?.(), disarm: () => panel?.disarm?.(), start: () => panel?.grab?.(), move: (d) => panel?.pull?.(d), end: (v, c) => panel?.drop?.(v, c),
    });
  });
  // 主页闲下来后先在看不见的地方挂一次面板，第一次拉动就不用现排那些字（之后每次都是热的）
  let warmed = false;
  $effect(() => {
    if (warmed || !panel || !ui.booted || ui.screen !== 'home' || palette.open || blocked()) return;
    const id = setTimeout(() => { if (ui.screen === 'home' && !palette.open && !blocked() && !ui.morphing) { warmed = true; panel?.warm(); } }, 3400);
    return () => clearTimeout(id);
  });
  // 正要去别的页（leaving：手机面板停在原样等那一页）时也还是它的：不然这一下返回会把 App 退到后台
  $effect(() => { if (palette.open || palette.leaving) return pushBackLayer(() => palette.close(), { screen: null, name: 'palette' }); });
  $effect(() => { if (palette.open) return pushNativeOverlay(); });
  // 盖在面板上面的层一开（从面板里打开了设置），面板就收
  $effect(() => { if (palette.open && (ui.settingsOpen || me.kind === 'none')) palette.close(); });

  // 电脑面板的明暗在呼出的那一刻定
  let opened = $state(true);
  $effect(() => { if (palette.open) opened = ui.screen === 'home' ? ui.glassMode !== 'B' : ui.pageChrome ? !!ui.pageChrome.dark : ui.theme === 'dark'; });
  // 明暗在面板开着时被改了（面板里就能切）：跟着换
  const dark = $derived(palette.open && ui.screen !== 'home' && !ui.pageChrome ? ui.theme === 'dark' : palette.open && ui.screen === 'home' ? ui.glassMode !== 'B' : opened);
</script>

<svelte:window onkeydown={onKey} />

{#if touchy}
  <PullPanel bind:this={panel} m={palette} dark={ui.screen === 'home' ? ui.homeSlot !== 'light' : dark} glassy={ui.screen === 'home' && homeGlass.on} />
{:else}
  <Palette bind:this={panel} m={palette} {dark} />
{/if}
