<script>
  // 侧栏底部账户卡的弹出菜单（claude.ai 左下角用户菜单同款：顶部一行身份，下面「设置 / 语言 / 帮助…
  // 退出」；272px 宽，圆角 / 内边距 / 行高走全站菜单那一套 --mm-*，图标 20px）。
  // 单 agent 模式的条目：设置、关于（有新版时带标，点了直接去软件更新，在那里下载安装）、工作空间、扫一扫（手机）；没登录时多一条「登录」。
  // 常规模式（传了 onhome）：主页、设置、工作空间、扫一扫。
  // 登录了且装了插件应用：扫一扫之后再一组应用（图标 + 名字），两种模式都有——单页模式没有主页，这是进应用的地方。
  // 账户不单列：从「设置」进（顶部账户卡）；退出登录 / 切换账号也都在设置 › 账户（要先确认，免误触）。
  // 由 ClaudePage 在页面级只挂一份（侧栏在中屏会同时渲染常驻列与隐藏抽屉两份，菜单不能跟着各挂一份）。
  import { shownName as nameOf } from '../lib/profile.svelte.js';
  import { ui, me } from '../lib/state.svelte.js';
  import { openSettings } from '../lib/settingsNav.svelte.js';
  import { updateInfo } from '../lib/updateStore.svelte.js';
  import { pushBackLayer } from '../lib/nav.js';
  import { goFrom } from '../lib/screenReturn.svelte.js';
  import { menuPop, menuNav, backdropOut } from '../lib/menuMotion.js';
  import { isOffline } from '../lib/server.js';
  import { fleetPortal, returnToPortal } from '../lib/fleetPortal.js';
  import { SI } from '../lib/settingsIcons.js';
  import { t } from '../lib/i18n.js';
  import { pluginUi, uiIcon } from '../lib/pluginUi.svelte.js';
  import { openApp, appIconUrl, appKey } from '../lib/pluginApps.svelte.js';
  import { isPageWindow, canOpenPageInWindow, openPageInWindow } from '../lib/windowPage.svelte.js';

  // anchor：账户卡按钮的 DOMRect；onclose：点空白 / Esc / 返回键；onpick：选了某一项（侧栏抽屉跟着收起）；
  // onhome：常规模式回主页（单 agent 模式不传——没有主页）
  let { anchor, onclose, onpick, onhome = null } = $props();

  const canScan = (() => { try { return isOffline() || matchMedia('(pointer: coarse)').matches; } catch { return false; } })();
  const roleLabel = $derived(me.kind === 'admin' ? t('管理员') : me.kind === 'user' ? (me.tier === 'pro' || me.tier === 'full' ? t('完全信任用户') : t('普通用户')) : t('未登录'));
  const apps = $derived(me.kind === 'none' ? [] : pluginUi.apps);
  const shownName = $derived(nameOf());

  const W = Math.min(272, window.innerWidth - 16);
  const left = $derived(Math.max(8, Math.min(anchor.left, window.innerWidth - W - 8)));
  const bottom = $derived(Math.max(8, window.innerHeight - anchor.top + 6));

  $effect(() => pushBackLayer(onclose));   // 安卓返回键 / 浏览器后退先关菜单

  function pick(fn) { (onpick || onclose)?.(); fn(); }
  // 登录：常规模式进设置 › 账户（那一页没登录时就是登录页）；单 agent 模式弹压在页上的登录框（LoginDialog），
  // 不离开当前对话——它现在用的也是同一套设置，设置 › 账户同样能登录，两条路都通
  function login() { if (onhome) openSettings('account'); else ui.loginOpen = true; }
  const SCAN = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 7V5.2A2.2 2.2 0 0 1 5.2 3H7M13 3h1.8A2.2 2.2 0 0 1 17 5.2V7M17 13v1.8a2.2 2.2 0 0 1-2.2 2.2H13M7 17H5.2A2.2 2.2 0 0 1 3 14.8V13M4 10h12"/></svg>';
</script>

<!-- Esc、方向键、打开时的焦点（键盘打开落在第一项）、关后还给账户卡：use:menuNav；
     从账户卡左上那一角往上长：transition:menuPop（菜单比卡窄，对卡中心就成了从半空长出来，所以贴左） -->
<button class="um-bd" data-mm-bd aria-label={t('关闭菜单')} tabindex="-1" onclick={onclose} out:backdropOut></button>
<div class="um mm-stagger" role="menu" tabindex="-1" aria-label={t('账户菜单')} use:menuNav={{ onClose: onclose }} transition:menuPop={{ at: anchor, align: 'start' }}
  style:left="{left}px" style:bottom="{bottom}px" style:width="{W}px">
  <div class="um-h">{me.kind === 'none' ? t('未登录') : `${shownName} · ${roleLabel}`}</div>
  {#if onhome}
    <button class="um-i" role="menuitem" onclick={() => pick(onhome)}><span class="ic" aria-hidden="true">&#xe08a;</span><span class="um-l">{t('主页')}</span></button>
  {/if}
  {#if fleetPortal()}
    <button class="um-i" role="menuitem" onclick={() => pick(returnToPortal)}>
      <span class="ic svg" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.6">{@html SI.users}</svg></span>
      <span class="um-l">{t('返回成员门户')}</span>
    </button>
  {/if}
  <button class="um-i" role="menuitem" onclick={() => pick(() => openSettings())}><span class="ic" aria-hidden="true">&#xe0d6;</span><span class="um-l">{t('设置')}</span></button>
  {#if !onhome}
    <button class="um-i" role="menuitem" onclick={() => pick(() => openSettings(updateInfo.available ? 'device/update' : 'tail/about'))}>
      <span class="ic" aria-hidden="true">&#xe08f;</span><span class="um-l">{t('关于')}</span>
      {#if updateInfo.available}<span class="badge">{t('新版本')}</span>{/if}
    </button>
  {/if}
  <div class="um-sep" role="separator"></div>
  <button class="um-i" role="menuitem" onclick={() => pick(() => { if (isPageWindow() && canOpenPageInWindow()) openPageInWindow('files', { title: t('工作空间') }); else goFrom('files', () => { ui.screen = 'files'; }); })}><span class="ic" aria-hidden="true">&#xe072;</span><span class="um-l">{t('工作空间')}</span></button>
  {#if canScan && me.kind !== 'none'}
    <button class="um-i" role="menuitem" onclick={() => pick(() => { ui.pairScan = { mode: 'scan' }; })}><span class="ic svg" aria-hidden="true">{@html SCAN}</span><span class="um-l">{t('扫码登录网页版')}</span></button>
  {/if}
  {#if apps.length}
    <div class="um-sep" role="separator"></div>
    <div class="um-apps">
      {#each apps as a (a.key || appKey(a))}
        {@const url = appIconUrl(a, ui.theme === 'light')}
        <button class="um-i" role="menuitem" onclick={() => pick(() => { if (isPageWindow() && canOpenPageInWindow()) openPageInWindow(a.key || appKey(a), { title: a.title || a.id }); else openApp(a); })}>
          {#if url}<span class="ic img" aria-hidden="true"><img src={url} alt="" draggable="false" /></span>
          {:else}<span class="ic svg" aria-hidden="true">{@html uiIcon(a.icon?.name)}</span>{/if}
          <span class="um-l">{a.title || a.id}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#if me.kind === 'none'}
    <div class="um-sep" role="separator"></div>
    <button class="um-i" role="menuitem" onclick={() => pick(login)}><span class="ic" aria-hidden="true">&#xe105;</span><span class="um-l">{t('登录')}</span></button>
  {/if}
</div>

<style>
  .um-bd { position: fixed; inset: 0; z-index: 57; border: 0; background: transparent; cursor: default; }
  /* 底色：默认是设置外壳那套暖色菜单（dimensio 侧栏上用，HarnessPage 的 .hx-um 再按它的明暗档改）；
     挂在 Claude 页里（.cc-tone）换成 Claude 页自己的中性实底，和其它菜单同一张卡 */
  .um { --um-bg: var(--st-menu); --um-shadow: var(--st-menu-shadow); --um-hover: var(--st-hover); --um-line: var(--st-hair); --um-muted: var(--st-muted);
    position: fixed; z-index: 58; padding: var(--mm-pad); border-radius: var(--mm-radius); background: var(--um-bg); box-shadow: var(--um-shadow);
    font-family: var(--sans); outline: none; }
  :global(.cc-tone) .um { --um-bg: var(--q-card); --um-shadow: var(--q-shadow); --um-hover: var(--hover); --um-line: var(--divider); --um-muted: var(--muted); }
  .um-h { padding: 6px var(--mm-row-px) 4px; font-size: var(--mm-head-fs); line-height: 16px; color: var(--um-muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .um-i { width: 100%; height: var(--mm-row-h); display: flex; align-items: center; gap: var(--mm-gap); padding: 0 var(--mm-row-px); border: 0; border-radius: var(--mm-row-r);
    background: none; color: var(--text); font: inherit; font-size: var(--mm-fs); text-align: left; cursor: pointer; outline: none; transition: background-color 60ms ease; }
  .um-i:focus-visible, .um-i:active { background: var(--um-hover); }
  @media (hover: hover) { .um-i:hover { background: var(--um-hover); } }
  /* 点中的那一行先亮一下，菜单退场那段时间里一直亮着（menuNav 运行时挂的类） */
  .um-i:global(.mm-picked) { background: var(--hover-strong); }
  .ic { width: 20px; flex: none; font-family: var(--icons); font-size: 20px; font-weight: 433; line-height: 1; color: var(--text);
    display: inline-flex; align-items: center; justify-content: center; }
  .ic.svg :global(svg) { width: 18px; height: 18px; }
  .ic.img img { width: 18px; height: 18px; object-fit: contain; }
  /* 应用多了别把菜单顶出屏幕：这一组自己滚 */
  .um-apps { max-height: min(36vh, 264px); overflow-y: auto; scrollbar-width: thin; }
  .um-l { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .badge { flex: none; font-size: 11.5px; line-height: 18px; padding: 0 7px; border-radius: 999px; color: #fff; background: var(--st-accent); }
  .um-sep { height: 1px; margin: var(--mm-sep-my) var(--mm-sep-mx); background: var(--um-line); }
</style>
