<script>
  // 主页右上的账户胶囊与它长成的菜单：这里管「写什么、点了去哪、什么时候开着」，样子和动作在 AccountMenu。
  //   没登录：胶囊写「登录」，点了盖上整屏的登录页（LoginPage，由 LoginCard 编排），不展开。
  //   已登录：胶囊写名字，点了长成菜单。菜单只回答两件事——我是谁、连着哪台服务器——再给几个从主页出发的去处。
  //     不列任何分页的用量，也不写某一家的订阅档：bridge 不只有 Claude 分页，用量在各分页和各自的设置里看。
  // 菜单里的东西本机都有，打开时不发请求。
  import { untrack } from 'svelte';
  import AccountMenu from './AccountMenu.svelte';
  import { ui, me } from '../../lib/state.svelte.js';
  import { openPage } from '../../lib/pageMorph.js';
  import { pushBackLayer } from '../../lib/nav/layers.js';
  import { openSettings as openSettingsAt } from '../../lib/settingsNav.svelte.js';
  import { loginPage } from '../../lib/login/page.svelte.js';
  import { warmSettings } from '../../lib/settings/warm.js';
  import { shownName } from '../../lib/profile.svelte.js';
  import { activeProfile, listProfiles, canSwitchServers, hostLabel } from '../../lib/serverProfiles.js';
  import { isOffline } from '../../lib/server.js';
  import { fleetPortal, returnToPortal } from '../../lib/fleetPortal.js';
  import { wcoRightInset } from '../../desktop/chrome/wco.svelte.js';
  import { t, tc } from '../../lib/i18n.js';

  const signedIn = $derived(me.kind !== 'none');
  // 登录页收尾那一下（finishing）身份已经有了，菜单先别展开
  const open = $derived(ui.loginOpen && signedIn && !loginPage.finishing);
  const close = () => { ui.loginOpen = false; };
  // 明暗跟主页此刻画的那一槽走（壁纸天色过半才换），和玻璃一致，不跟全局主题
  const dark = $derived(ui.homeSlot !== 'light');

  const name = $derived(signedIn ? shownName() || t('我') : t('登录'));
  const role = $derived(me.kind === 'admin' ? t('管理员') : me.tier === 'pro' ? t('完全信任用户') : t('普通用户'));

  // 连着哪台服务器：App 里是当前档案（名字 + 它自己的颜色）；网页里是地址的主机名，本机打开的写「此电脑」
  const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;
  function serverOf() {
    try {
      const p = canSwitchServers() ? activeProfile() : null;
      if (p) return { name: p.name, color: p.color, others: listProfiles().filter((x) => !x.pending && !x.active).length };
      return { name: LOOPBACK.test(location.hostname) ? t('此电脑') : hostLabel(location.origin), others: 0 };
    } catch { return { name: '', others: 0 }; }
  }
  // 每次打开时现读（档案存在本机，不是响应式的；换服务器是整页重载，开着的时候不会变）
  const server = $derived.by(() => { void open; return serverOf(); });
  // 扫码只在手机上：桌面浏览器拿摄像头对着另一块屏幕扫码不是正常用法
  const canScan = (() => { try { return isOffline() || matchMedia('(pointer: coarse)').matches; } catch { return false; } })();

  // 最多四格，摆成一排（手机主页上进工作空间只有这一处，排第一）
  const items = $derived([
    { k: 'files', icon: 'files', label: t('工作空间') },
    ...(canScan ? [{ k: 'scan', icon: 'scan', label: tc('图标', '扫码登录'), title: t('扫码登录网页版') }] : []),
    ...(fleetPortal() ? [{ k: 'portal', icon: 'portal', label: t('成员门户'), title: t('返回成员门户') }] : []),
    { k: 'settings', icon: 'faders', label: t('设置') },
  ]);

  function onpick(k, el) {
    if (k === 'files') { openPage('files', { from: el, radius: 20, onSwitch: close }); return; }   // 从那一格长开（同 Dock 入口的转场），切页那一拍再收菜单
    close();
    if (k === 'account') openSettingsAt('account');
    else if (k === 'scan') ui.pairScan = { mode: 'scan' };   // 全屏取景层（PairScan，App 挂载），扫网页登录页上的码替它登录
    else if (k === 'server') ui.serverSwitcherOpen = true;
    else if (k === 'portal') returnToPortal();
    else if (k === 'settings') ui.settingsOpen = true;
  }

  $effect(() => { if (open) return pushBackLayer(close, { name: 'menu' }); });
  // 「设置」是最常走的下一步：菜单停稳之后再把设置根页要的数据拉上，不在展开途中发，回包落在动画中间会抢主线程
  $effect(() => {
    if (!open) return;
    const id = setTimeout(() => untrack(warmSettings), 700);
    return () => clearTimeout(id);
  });
</script>

<!-- 整层随主页露出淡入，略晚于入口图标；占满视口、自身不拦事件。开机落位（lib/boot/landing.js）给这一层加位移 -->
<div class="lc-fade" class:appeared={ui.booted}>
  <AccountMenu {open} {dark} {name} {server} {items} expands={signedIn} inset={wcoRightInset()}
    label={t('账户：{name}，{role}', { name, role })} ontoggle={() => (ui.loginOpen = !ui.loginOpen)} onclose={close} {onpick} />
</div>

<style>
  .lc-fade { position: fixed; inset: 0; z-index: 30; pointer-events: none; opacity: 0; transition: opacity 180ms var(--ea-fade) 50ms; }
  .lc-fade.appeared { opacity: 1; }
</style>
