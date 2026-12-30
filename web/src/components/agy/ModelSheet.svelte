<script>
  // 输入框底栏的独立小菜单（kind）：model 模型 / effort 思考深度 / mode 运行模式 / device 这个会话连哪台电脑。
  // mode 由开口仪表（AgyGauge）打开：上半选模式，下半是上下文与额度明细（AgyUsageSection）。
  // 手机档底栏没有电脑芯片（放不下），它成了 mode 菜单里的一行「运行环境」：点开就地展开候选，选完即关。
  // 各自贴着自己的芯片弹出，选完即关，全部保持紧凑单行、不挂冗余说明字。
  // effort 菜单：型号有速度档时（模型中心官方 OpenAI 服务上的外接型号），档位行下面隔一道线多一行只有图形的等分格：
  //   空心闪电 Standard / 闪电 Fast / 双闪电 Ultrafast（lib/speedTier.js 的 speedSvg，四页共用；Material 的 bolt 两枚叠起来像 #，不用）；
  //   当前格（生效的档）是选中底色，选完即关；档名只进 aria-label / title。样稿：bridge前端设计/未实装/speed-tier-demo（12-12 定稿）
  // mode 菜单里还有一行「提示词预设」（只有主机账号有）：新对话里点开就地选；对话开始后系统提示词已经定下，只写明是哪一套
  import { agy, fallbackAgyCaps, changeAgyConfig, setAgyDevice, refreshAgyStatus, setAgySpeed, noteAgyDraftInput } from '../../lib/agy/store.svelte.js';
  import { agyHostAdmin } from '../../lib/agy/settings.svelte.js';
  import { agyPresets } from '../../lib/agy/promptPresets.svelte.js';
  import { presetName } from '../../lib/promptPresets/create.svelte.js';
  import { openSettingsFromChat, canOpenSettingsFromChat } from '../../lib/settingsNav.svelte.js';
  import { devices, loadDevices, thisDeviceId } from '../../lib/devices.svelte.js';
  import { groupModels, extractThoughtOptions, extractModeOptions, modelSpeedsOf, agySpeedOf } from '../../lib/agy/logic.js';
  import { tiersOf, speedSvg, TIER_NAME } from '../../lib/speedTier.js';
  import { brandLogoOfSeries } from '../../lib/agy/composer-meta.js';
  import { t } from '../../lib/i18n.js';
  import BrandLogo from '../modelhub/BrandLogo.svelte';
  import AgyModeIcon from './AgyModeIcon.svelte';
  import AgyPopover from './AgyPopover.svelte';
  import AgyUsageSection from './AgyUsageSection.svelte';
  import { slide } from 'svelte/transition';
  import { haptic } from '../../lib/dragdrop.svelte.js';
  import { layout } from '../../lib/layout.svelte.js';
  import { isNativeDesktop } from '../../lib/nativeDesktop.js';
  import { agyDeviceView, agyDeviceText } from '../../lib/agy/device-view.js';

  const { kind = 'model', onClose } = $props();

  const fb = $derived(fallbackAgyCaps());
  const modelData = $derived(groupModels(agy.configOptions, fb.models));
  const activeModel = $derived(agy.model || modelData.current);
  const thoughtData = $derived(extractThoughtOptions(agy.configOptions, fb.efforts, activeModel, fb.models));
  const activeThought = $derived(
    thoughtData.options.some((o) => o.id === agy.thoughtLevel) ? agy.thoughtLevel : thoughtData.current
  );
  const modeData = $derived(extractModeOptions(agy.configOptions, agy.modes, fb.modes));
  const activeMode = $derived(agy.mode || modeData.current);
  // 速度档：能选哪几格看当前型号的 speeds；亮的是想要的档在这个型号上生效的那档
  const speedTiers = $derived(tiersOf(modelSpeedsOf(activeModel, fb.models)));
  const tierNow = $derived(agySpeedOf(activeModel, agy.speed, fb.models));
  function pickSpeed(v) {
    haptic('tick');
    setAgySpeed(v);
    if (pop) pop.close();
    else onClose?.();
  }

  // 选完走弹层自己的 close()：卡片缩回芯片 / 仪表再摘掉（container transform 的后半段）
  let pop = $state(null);
  function pick(configId, value) {
    haptic('tick');
    changeAgyConfig(configId, value);
    if (pop) pop.close();
    else onClose?.();
  }

  // 电脑：打开时拉一次最新的在线状态
  // envRow：手机档的仪表菜单里带「运行环境」行（与输入框底栏那颗芯片同一个条件，二者只出现一个）
  const envRow = $derived(kind === 'mode' && layout.compact && devices.enabled && (devices.list.length > 0 || isNativeDesktop()));
  $effect(() => { if (kind === 'device' || (kind === 'mode' && layout.compact)) loadDevices(true); });
  // 模型 / 档位：打开时拉一次状态——模型中心刚给 agy 加了、撤了外接模型，菜单当场就对（服务端那份清单是准的）
  $effect(() => { if (kind === 'model' || kind === 'effort') refreshAgyStatus(false); });
  const devSel = $derived(agy.sessionId ? (agy.deviceLink || 'auto') : agy.deviceDraft);
  const devView = $derived(agyDeviceView(devices.list, devSel === 'auto' ? '' : devSel, thisDeviceId()));
  // 行右端写当前连的那台；自动而又定不下具体哪台时就写「自动」（芯片上那句「选电脑」是招呼人去点，放在已展开候选的行里不对）
  const envText = $derived(devView.kind === 'unset' && devSel === 'auto' ? t('自动') : agyDeviceText(devView, t));
  let envOpen = $state(false);
  function pickDevice(v) {
    haptic('tick');
    setAgyDevice(v);
    if (pop) pop.close();
    else onClose?.();
  }

  // 提示词预设：输入框那边随会话 / 项目取过一次（Composer），打开菜单再取一次（文件夹指派、别处的改动）
  const hostAdmin = $derived(agyHostAdmin());
  $effect(() => { if (kind === 'mode' && hostAdmin) agyPresets.loadPick(); });
  const presetView = $derived(kind === 'mode' && hostAdmin ? agyPresets.pickView() : null);
  const preset = $derived(presetView ? agyPresets.currentPreset() : null);
  let presetOpen = $state(false);
  function pickPreset(id) {
    haptic('tick');
    presetOpen = false;
    if (id === preset?.id) return;
    agyPresets.choosePreset(id);
    noteAgyDraftInput();   // 备着的会话是按之前那套建的
  }
  function managePresets() {
    if (pop) pop.close(); else onClose?.();
    openSettingsFromChat('agents/agy/prompt');
  }

  const titles = $derived({ model: t('模型'), effort: t('思考深度'), mode: t('运行模式与用量'), device: t('此对话使用的电脑') });
  const widths = { model: 280, effort: 168, mode: 260, device: 232 };
</script>

<AgyPopover
  bind:this={pop}
  cover={kind === 'mode'}
  anchor={agy.popAnchor}
  anchorEl={agy.popAnchorEl}
  width={widths[kind] || 280}
  title={titles[kind] || t('模型')}
  {onClose}
>
  {#if kind === 'model'}
    {#each modelData.groups as grp, gi (grp.series)}
      {#if gi > 0}<div class="agy-menu-sep"></div>{/if}
      <div class="agy-menu-label ms-series">
        <BrandLogo logo={grp.logo || brandLogoOfSeries(grp.series)} name={grp.series} size={13} plain />
        <span>{grp.series}</span>
      </div>
      {#each grp.models as item (item.id)}
        <button
          type="button"
          class="agy-menu-row ms-compact ms-model"
          class:cur={activeModel === item.id}
          onclick={() => pick('model', item.id)}
        >
          <span class="row-main">
            <span class="row-name">{item.name}</span>
          </span>
          <!-- 本机模型：此刻的状态（选了没加载的，第一条消息要等它加载）；沿用「这台 / 离线」那种行尾淡字，行仍是单行 -->
          {#if item.local}<span class="ms-tag">{item.loaded ? t('已加载') : t('按需加载')}</span>{/if}
          {#if activeModel === item.id}<span class="msr4 row-chk">check</span>{/if}
        </button>
      {/each}
    {/each}
  {:else if kind === 'effort'}
    {#if thoughtData.options.length === 0}
      <div class="ms-empty">{t('当前模型不支持调整思考深度')}</div>
    {:else}
      {#each thoughtData.options as opt (opt.id)}
        <button
          type="button"
          class="agy-menu-row ms-compact ms-effort"
          class:cur={activeThought === opt.id}
          onclick={() => pick('thought_level', opt.id)}
        >
          <!-- 档位行只有文字（维护者 11-21 定）：low / medium / high 这几个词就是全部信息，信号格 / 楔形那类图标含义是手机信号、放这儿错位 -->
          <span class="row-main">
            <span class="row-name">{opt.name}</span>
          </span>
          {#if activeThought === opt.id}<span class="msr4 row-chk">check</span>{/if}
        </button>
      {/each}
    {/if}
    {#if speedTiers.length}
      <div class="agy-menu-sep"></div>
      <div class="ms-speed" role="radiogroup" aria-label="Speed">
        {#each speedTiers as v (v)}
          <button type="button" class="ms-sp" class:cur={tierNow === v} data-tier={v} role="radio"
            aria-checked={tierNow === v} aria-label={TIER_NAME[v]} title={TIER_NAME[v]} onclick={() => pickSpeed(v)}>
            <span class="ms-g">{@html speedSvg(v)}</span>
          </button>
        {/each}
      </div>
    {/if}
  {:else if kind === 'device'}
    {@render deviceRows()}
  {:else}
    {#each modeData.options as m (m.id)}
      <button
        type="button"
        class="agy-menu-row ms-compact ms-mode"
        class:cur={activeMode === m.id}
        onclick={() => pick('mode', m.id)}
      >
        <span class="row-ico mode-ico"><AgyModeIcon mode={m.id} size={18} /></span>
        <span class="row-main">
          <span class="row-name">{m.name}</span>
        </span>
        {#if activeMode === m.id}<span class="msr4 row-chk">check</span>{/if}
      </button>
    {/each}
    {#if envRow}
      <div class="agy-menu-sep"></div>
      <button
        type="button"
        class="agy-menu-row ms-compact ms-env"
        aria-expanded={envOpen}
        title={t('此对话使用的电脑')}
        onclick={() => { haptic('tick'); envOpen = !envOpen; }}
      >
        <span class="msr4 row-ico" aria-hidden="true">desktop_windows</span>
        <span class="row-main"><span class="row-name">{t('运行环境')}</span></span>
        <span class="ms-env-val">{envText}</span>
        {#if devView.tone !== 'idle'}<span class="ms-dot" class:on={devView.tone === 'on'} aria-hidden="true"></span>{/if}
        <span class="msr ms-env-chev" class:open={envOpen} aria-hidden="true">expand_more</span>
      </button>
      {#if envOpen}
        <div class="ms-env-list" role="group" aria-label={t('此对话使用的电脑')} transition:slide={{ duration: 200 }}>
          {@render deviceRows()}
        </div>
      {/if}
    {/if}
    {#if preset}
      {#if !envRow}<div class="agy-menu-sep"></div>{/if}
      {#if presetView.fixed}
        <div class="agy-menu-row ms-compact ms-fixed">
          <span class="msr4 row-ico" aria-hidden="true">description</span>
          <span class="row-main"><span class="row-name">{t('提示词预设')}</span><span class="row-desc">{t('仅可在新对话中选用')}</span></span>
          <span class="ms-env-val">{presetName(preset)}</span>
        </div>
      {:else}
        <button type="button" class="agy-menu-row ms-compact ms-env" aria-expanded={presetOpen} onclick={() => { haptic('tick'); presetOpen = !presetOpen; }}>
          <span class="msr4 row-ico" aria-hidden="true">description</span>
          <span class="row-main"><span class="row-name">{t('提示词预设')}</span></span>
          <span class="ms-env-val">{presetName(preset)}</span>
          <span class="msr ms-env-chev" class:open={presetOpen} aria-hidden="true">expand_more</span>
        </button>
        {#if presetOpen}
          <div class="ms-env-list" role="group" aria-label={t('提示词预设')} transition:slide={{ duration: 200 }}>
            {#each presetView.presets as p (p.id)}
              <button type="button" class="agy-menu-row ms-compact" class:cur={p.id === preset.id} disabled={!p.ok && p.id !== preset.id} onclick={() => pickPreset(p.id)}>
                <span class="row-main"><span class="row-name">{presetName(p)}</span></span>
                {#if p.id === presetView.assigned && p.id !== 'default'}<span class="ms-tag">{t('项目默认')}</span>{/if}
                {#if p.id === preset.id}<span class="msr4 row-chk">check</span>{/if}
              </button>
            {/each}
            {#if canOpenSettingsFromChat}
              <div class="agy-menu-sep"></div>
              <button type="button" class="agy-menu-row ms-compact" onclick={managePresets}>
                <span class="row-main"><span class="row-name">{t('管理预设')}</span></span>
              </button>
            {/if}
          </div>
        {/if}
      {/if}
    {/if}
    <AgyUsageSection />
  {/if}
</AgyPopover>

{#snippet deviceRows()}
  <button type="button" class="agy-menu-row ms-compact" class:cur={devSel === 'auto'} onclick={() => pickDevice('auto')}>
    <span class="row-main"><span class="row-name">{t('自动')}</span></span>
    {#if devSel === 'auto'}<span class="msr4 row-chk">check</span>{/if}
  </button>
  {#each devices.list as d (d.id)}
    <button type="button" class="agy-menu-row ms-compact" class:cur={devSel === d.id} onclick={() => pickDevice(d.id)}>
      <span class="ms-dot" class:on={d.online} aria-hidden="true"></span>
      <span class="row-main">
        <span class="row-name">{d.name}</span>
      </span>
      {#if d.id === thisDeviceId()}<span class="ms-tag">{t('此设备')}</span>{:else if !d.online}<span class="ms-tag">{t('离线')}</span>{/if}
      {#if devSel === d.id}<span class="msr4 row-chk">check</span>{/if}
    </button>
  {/each}
  <div class="agy-menu-sep"></div>
  <button type="button" class="agy-menu-row ms-compact" class:cur={devSel === 'none'} onclick={() => pickDevice('none')}>
    <span class="row-main"><span class="row-name">{t('不连接电脑')}</span></span>
    {#if devSel === 'none'}<span class="msr4 row-chk">check</span>{/if}
  </button>
{/snippet}

<style>
  .ms-series {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px 2px;
  }
  .agy-menu-row.cur {
    background: var(--ag-active);
  }
  .ms-compact {
    min-height: 36px;
    padding: 5px 12px;
  }
  :global(.sheet) .ms-compact,
  :global(.agy-root.ag-touch) .ms-compact {
    min-height: 44px;
    padding: 8px 14px;
  }
  .ms-model .row-name { font-weight: 500; }
  .mode-ico {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .ms-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--ag-on-faint); opacity: 0.5; }
  .ms-dot.on { background: var(--ag-ok); opacity: 1; }
  .ms-tag { font-size: 12px; color: var(--ag-on-faint); flex: none; }
  /* 速度：一行等分的图形格，选中格用菜单当前行的底色；Fast / Ultrafast 是实心闪电，Ultrafast 两枚错叠 */
  .ms-speed { display: flex; gap: 2px; padding: 2px 0 0; }
  .ms-sp {
    flex: 1 1 0;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    font-size: 18px;
    color: var(--ag-on-faint);
    transition: background var(--ag-dur-micro) var(--ag-ease-std), color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .ms-sp:hover { background: var(--ag-chip-hover); color: var(--ag-on-sub); }
  .ms-sp.cur { background: var(--ag-active); color: var(--ag-on); }
  .ms-g { display: grid; width: 1em; height: 1em; }
  .ms-g :global(svg) { width: 100%; height: 100%; }
  :global(.sheet) .ms-sp,
  :global(.agy-root.ag-touch) .ms-sp { height: 44px; font-size: 20px; }
  /* 运行环境：一行显示当前连的那台（淡字 + 在线点），点开在下面就地展开候选；候选缩进到与行名对齐 */
  .ms-env-val {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 55%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ag-on-faint);
  }
  .ms-env-chev {
    flex: none;
    font-size: 18px;
    margin: 0 -3px 0 -4px;
    color: var(--ag-on-faint);
    transition: transform var(--ag-dur-quick) var(--ag-ease-std);
  }
  .ms-env-chev.open { transform: rotate(180deg); }
  .ms-env-list { padding-left: 27px; overflow: hidden; }
  .ms-env-list :global(.agy-menu-sep) { margin: 3px 4px; }
  /* 对话开始后换不了的那一行：只陈述，不响应指针 */
  .agy-menu-row.ms-fixed, .agy-menu-row.ms-fixed:hover { cursor: default; background: none; }
  .ms-fixed .row-desc { white-space: normal; }
  .ms-fixed .ms-env-val { max-width: 45%; }
  .ms-empty {
    padding: 16px 12px;
    font-size: 13px;
    color: var(--ag-on-faint);
  }
</style>
