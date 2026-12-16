<script>
  // 工具面板（方案 §13.3）：头上写着工具名和「现在由谁做」（点开模型选择器）；正文按工具摆选项；底下一个主键（选取没有，发送走输入栏）。
  // 当前模型做不了这个工具：正文换成「能做的模型」，点一下换过去。
  // 宽屏是右列里的一张卡；手机是工具条上面的一段（最高 30vh，自己滚；头和说明行收起，给画面多留高度）。
  import { t, tr } from '../../../lib/i18n.js';
  import { providerLogo } from '../../../lib/providerLogos.js';
  import { pickModel } from '../../../modules/studio/media.svelte.js';
  import { whoCan } from '../../../modules/studio/bench/caps.js';
  import { icon } from '../../../modules/studio/icons.js';
  import { edgeFade } from '../../../modules/studio/edge.js';
  import { SPRING_SOFT, springEasing } from '../../../modules/studio/motion.js';
  import { quiet } from '../wall/fx.js';
  import { fadeOverflow } from '../../../lib/fadeOverflow.js';
  import ModelPicker from '../ModelPicker.svelte';
  import SelectTool from './tools/SelectTool.svelte';
  import PromptTool from './tools/PromptTool.svelte';
  import ReframeTool from './tools/ReframeTool.svelte';
  import UpscaleTool from './tools/UpscaleTool.svelte';
  import { toolName } from './words.js';

  let {
    tool = '', tools = [], caps, model = null, models = [], ver = null, editSrc = null, busy = false, compact = false,
    onrun,                    // (tool, opts) => Promise<{ ok, error }>
  } = $props();

  const off = $derived(!!tool && !caps?.[tool]);
  const who = $derived(off ? whoCan(models, tool) : []);
  const logo = $derived(model?.provider ? providerLogo(model.provider) : '');
  const no = $derived(String(tools.indexOf(tool) + 1).padStart(2, '0') + ' / ' + String(tools.length).padStart(2, '0'));
  let pickAt = $state(null);

  // 换工具：正文从下面轻轻升上来（只有宽屏；手机那一段高度会变，直接换）
  let body = $state();
  let lastTool = '';
  $effect(() => {
    const tl = tool, b = body;
    if (!b || compact) { lastTool = tl; return; }
    if (lastTool && tl !== lastTool && !quiet(b)) b.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: SPRING_SOFT.ms, easing: springEasing(SPRING_SOFT) });
    lastTool = tl;
  });
  async function switchTo(m) { await pickModel('image', m); }
</script>

{#snippet content()}
  {#if off}
    <div class="bw-sec">
      <div class="bw-offline">
        {#if logo}<span class="lg" aria-hidden="true">{@html logo}</span>{/if}
        <span class="tx"><b use:fadeOverflow>{model ? tr(model.label || model.id) : t('暂无可用模型')}</b><span>{t('不支持{tool}', { tool: toolName(tool) })}</span></span>
      </div>
    </div>
    {#if who.length}
      <div class="bw-sec">
        <div class="bw-sec-h"><span>{t('支持的模型')}</span><span class="r mono">{who.length}</span></div>
        <div class="bw-alts">
          {#each who as m (m.key)}
            <button class="bw-alt" type="button" onclick={() => switchTo(m)}>
              <span class="lg" aria-hidden="true">{@html providerLogo(m.provider) || icon('image')}</span>
              <span class="grow"><b use:fadeOverflow>{tr(m.label || m.id)}</b><span class="sub" use:fadeOverflow>{tr(m.provider?.name || '')}</span></span>
              {@html icon('chevR')}
            </button>
          {/each}
        </div>
      </div>
    {/if}
  {:else if tool === 'select'}
    <SelectTool {ver} {compact} />
  {:else if tool === 'cutout' || tool === 'vector'}
    <PromptTool {tool} {ver} {editSrc} {busy} {compact} {onrun} />
  {:else if tool === 'reframe'}
    <ReframeTool spec={caps.reframe} {ver} {editSrc} {busy} {compact} {onrun} />
  {:else if tool === 'upscale'}
    <UpscaleTool tiers={caps.upscale?.tiers || []} {ver} {editSrc} {busy} {compact} {onrun} />
  {/if}
{/snippet}

{#if compact}
  <div class="bw-tray" bind:this={body} use:edgeFade={{ top: 10, bot: 12 }}>{@render content()}</div>
{:else}
  <section class="bw-card bw-panel" aria-label={toolName(tool)}>
    <header class="bw-ph">
      <h3><span class="nm">{toolName(tool)}</span><span class="no mono">{no}</span></h3>
      <button class="bw-mchip" type="button" aria-haspopup="dialog" aria-expanded={!!pickAt} title={model ? tr(model.label || model.id) : ''}
        onclick={(e) => { pickAt = pickAt ? null : e.currentTarget; }}>
        {#if logo}<span class="lg" aria-hidden="true">{@html logo}</span>{/if}
        <span class="nm" use:fadeOverflow>{model ? tr(model.label || model.id) : t('暂无可用模型')}</span>{@html icon('down')}
      </button>
    </header>
    <div class="bw-pbody" bind:this={body} use:edgeFade={{ top: 12, bot: 16 }}>{@render content()}</div>
  </section>
{/if}

{#if pickAt}
  <ModelPicker page="image" current={model?.key || ''} anchor={pickAt} trigger={pickAt} onclose={() => (pickAt = null)} />
{/if}
