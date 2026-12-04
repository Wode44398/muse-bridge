<script>
  // 输入框上方归属栏最左边的「电脑」芯片（官方 Claude Desktop 那颗运行环境芯片的 bridge 版）：
  // 这个会话连着你哪台电脑——Claude 跑在服务端，连上的那台电脑经 mcp__device__* 让它看屏幕、在你允许时操作。
  //   · 新对话：选的是草稿，随第一条消息带上；不选＝自动（从哪台桌面客户端发起就连哪台）。
  //   · 进行中的会话：改选立刻生效（POST /api/devices/link）。
  // 没有任何设备、也不在桌面客户端里时整颗不出现（网页 / 手机用户不被打扰）。
  import { untrack } from 'svelte';
  import { session } from '../../lib/state.svelte.js';
  import { openSettingsFromChat, canOpenSettingsFromChat } from '../../lib/settingsNav.svelte.js';
  import { devices, loadDevices, loadLink, setLink, effectiveDevice, thisDeviceId } from '../../lib/devices.svelte.js';
  import { isNativeDesktop } from '../../lib/nativeDesktop.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { clampX } from '../../lib/clampx.js';
  import { menuPop, menuNav, backdropOut } from '../../lib/menuMotion.js';
  import { t } from '../../lib/i18n.js';

  let open = $state(false), btn = $state(), dir = $state('up'), err = $state('');

  $effect(() => { if (!devices.loaded) loadDevices(); });
  // 只跟着会话 id 走：loadLink 同步读写 devices.link，不隔开的话 effect 会依赖上自己写的状态，切一次会话跑三四遍
  $effect(() => { const sid = session.id; untrack(() => loadLink(sid || '')); });
  $effect(() => { if (open) return pushBackLayer(() => { open = false; }); });
  // 桌面 Esc / 方向键 / 关后焦点回输入框：菜单上的 use:menuNav（Esc 截在 window 捕获阶段，不会落到输入栏被当成「停下任务」）

  const cur = $derived(effectiveDevice(session.id));
  const show = $derived(devices.enabled && (devices.list.length > 0 || isNativeDesktop()));
  const label = $derived(
    !cur ? t('选电脑')
      : cur.none ? t('不连电脑')
        : cur.missing ? t('设备已不在')
          : cur.id && cur.id === thisDeviceId() ? t('这台电脑')
            : cur.name || t('电脑'));
  const tone = $derived(cur && !cur.none && !cur.missing && cur.id ? (cur.online ? 'on' : 'off') : 'idle');
  const selected = $derived(session.id ? (devices.link.value || 'auto') : devices.draft);

  function toggle() {
    if (!open && btn) { const r = btn.getBoundingClientRect(); dir = (window.innerHeight - r.bottom) >= r.top ? 'down' : 'up'; }
    open = !open;
    err = '';
    if (open) loadDevices(true);
  }
  async function choose(v) {
    err = '';
    if (!session.id) { devices.draft = v; open = false; return; }
    try { await setLink(session.id, v === 'auto' ? '' : v); open = false; }
    catch (e) { err = String(e?.message || e); }
  }
  function manage() {
    open = false;
    openSettingsFromChat('devices');
  }
  const tierText = (d) => {
    const tier = d.client?.tier || '';
    if (!d.online) return d.lastOnlineAt ? t('离线') : t('还没连上过');
    if (tier === 'control') return t('在线 · 可操作');
    if (tier === 'observe') return t('在线 · 只看，动手前问你');
    if (tier === 'workspace') return t('在线 · 老客户端');
    return t('在线');
  };
</script>

{#if show}
  <div class="dvc">
    <button type="button" class="chip" bind:this={btn} aria-haspopup="menu" aria-expanded={open}
      title={cur && cur.id ? (cur.online ? t('Claude 可以使用这台电脑') : t('这台电脑现在离线')) : t('Claude 要用哪台电脑')}
      onclick={toggle}>
      <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="2" y="3" width="12" height="8" rx="1.3" /><path d="M6 13.5h4M8 11v2.5" />
      </svg>
      <span class="lbl">{label}</span>
      <span class="dot {tone}" aria-hidden="true"></span>
    </button>

    {#if open}
      <button class="backdrop" data-mm-bd aria-label={t('关闭')} onclick={() => (open = false)} out:backdropOut></button>
      <div class="menu mm-stagger" class:down={dir === 'down'} role="menu" use:clampX={{ anchor: 'left' }}
        use:menuNav={{ onClose: () => (open = false), trigger: btn, restore: 'composer' }} transition:menuPop={{ at: btn }}>
        <div class="mh">{session.id ? t('这个会话连哪台电脑') : t('新对话连哪台电脑')}</div>
        <button type="button" class="mi" role="menuitemradio" aria-checked={selected === 'auto'} onclick={() => choose('auto')}>
          <span class="txt">
            <span class="nm">{t('自动')}</span>
            <span class="ds">{thisDeviceId() ? t('连发消息的这台电脑') : t('只有一台在线时就用它')}</span>
          </span>
          {#if selected === 'auto'}<svg class="ck" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>{/if}
        </button>
        {#each devices.list as d (d.id)}
          <button type="button" class="mi" role="menuitemradio" aria-checked={selected === d.id} onclick={() => choose(d.id)}>
            <span class="dot {d.online ? 'on' : 'off'}" aria-hidden="true"></span>
            <span class="txt">
              <span class="nm">{d.name}{#if d.id === thisDeviceId()}<span class="badge">{t('这台')}</span>{/if}</span>
              <span class="ds">{tierText(d)}</span>
            </span>
            {#if selected === d.id}<svg class="ck" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>{/if}
          </button>
        {/each}
        <button type="button" class="mi" role="menuitemradio" aria-checked={selected === 'none'} onclick={() => choose('none')}>
          <span class="txt">
            <span class="nm">{t('不连电脑')}</span>
            <span class="ds">{t('Claude 只在服务器上干活')}</span>
          </span>
          {#if selected === 'none'}<svg class="ck" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>{/if}
        </button>
        {#if err}<div class="er">{err}</div>{/if}
        {#if !devices.list.length}
          <div class="mf">{isNativeDesktop() ? t('登录后这台电脑会自动出现在这里') : t('在电脑上装 bridge 桌面客户端并登录同一个账号，它就会出现在这里')}</div>
        {/if}
        {#if canOpenSettingsFromChat}<button type="button" class="mf link" role="menuitem" onclick={manage}>{t('管理设备…')}</button>{/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .dvc { position: relative; display: flex; flex: none; min-width: 0; }
  /* 形制同归属栏的目录芯片（WorkspaceChips .chip）：高 24 / 圆角 6 / 字 13 */
  .chip {
    display: flex; align-items: center; gap: 6px; height: 24px; padding: 0 7px 0 6px; border: 0; border-radius: 6px;
    font-size: 13px; line-height: 19px; color: var(--serif); min-width: 0; max-width: 220px;
    /* 底色与页底色预混成实色（同 WorkspaceChips 的 --wc-bg）：芯片浮在正文上，悬停时也不能变半透明 */
    --dc-bg: color-mix(in srgb, #fff 7%, var(--bg)); --dc-bg-hi: color-mix(in srgb, #fff 10%, var(--bg));
    background-color: var(--wc-bg, var(--dc-bg));
    box-shadow: var(--wc-ring, none);
    transition: background-color var(--mo-micro) var(--ea-std), color var(--mo-micro) var(--ea-std);
  }
  :global(html[data-theme="light"]) .chip { --dc-bg: color-mix(in srgb, #000 5%, var(--bg)); --dc-bg-hi: color-mix(in srgb, #000 7%, var(--bg)); }
  .chip:active { background-color: var(--wc-bg-hi, var(--dc-bg-hi)); color: var(--text); }
  @media (hover: hover) { .chip:hover { background-color: var(--wc-bg-hi, var(--dc-bg-hi)); color: var(--text); } }
  .ic { flex: none; width: 15px; height: 15px; }
  .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--muted); opacity: .5; }
  .dot.on { background: #2e9d5b; opacity: 1; }
  .dot.off { background: var(--muted); opacity: .55; }
  .dot.idle { display: none; }

  .backdrop { position: fixed; inset: 0; z-index: 60; }
  /* 全站菜单那一套：圆角 12、内边距 5、行圆角 8；进退场由 transition:menuPop 管（从芯片那一角长出来）。
     这里的行是两行（名字 + 一行说明），行高 32 当下限，内容撑高 */
  .menu { position: absolute; left: 0; bottom: calc(100% + 8px); z-index: 61; width: max-content; min-width: 240px; max-width: min(340px, 92vw);
    padding: var(--mm-pad); background: var(--q-card); border-radius: var(--mm-radius); box-shadow: var(--q-shadow); max-height: 70vh; overflow-y: auto;
    cursor: default; }
  .menu.down { bottom: auto; top: calc(100% + 8px); }
  .mh { padding: 6px var(--mm-row-px) 4px; font-size: var(--mm-head-fs); color: var(--muted); }
  .mi { width: 100%; min-height: var(--mm-row-h); display: flex; align-items: flex-start; gap: var(--mm-gap); padding: 6px var(--mm-row-px);
    border-radius: var(--mm-row-r); text-align: left; color: var(--text); transition: background-color 60ms ease; }
  .mi .dot { margin-top: 7px; }
  .mi:active { background: var(--hover); }
  @media (hover: hover) { .mi:hover { background: var(--hover); } }
  .mi:focus-visible { outline: none; background: var(--hover); }
  /* 点中的那一行先亮一下，菜单退场那段时间里一直亮着（menuNav 运行时挂的类） */
  .mi:global(.mm-picked), .mf.link:global(.mm-picked) { background: var(--hover-strong); }
  .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .nm { display: flex; align-items: center; gap: 6px; font-size: var(--mm-fs); line-height: 20px; }
  .ds { font-size: 12px; line-height: 16px; color: var(--muted); }
  .badge { padding: 0 5px; border-radius: 4px; font-size: 10.5px; line-height: 15px; color: var(--muted); background: var(--hover-strong, var(--hover)); }
  .ck { flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--text); }
  .er { padding: 4px var(--mm-row-px); font-size: 12px; color: var(--crit, #d9534f); }
  .mf { display: block; width: 100%; text-align: left; padding: 6px var(--mm-row-px) 2px; margin-top: var(--mm-sep-my); border-top: 1px solid var(--divider); font-size: 11.5px; color: var(--muted); }
  .mf.link { min-height: var(--mm-row-h); padding: 0 var(--mm-row-px); border-radius: 0 0 var(--mm-row-r) var(--mm-row-r); color: var(--text); font-size: 13px; }
  @media (hover: hover) { .mf.link:hover { background: var(--hover); } }
  .mf.link:focus-visible { outline: none; background: var(--hover); }
</style>
