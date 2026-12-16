<script>
  // 画幅（方案 §13.1）：改图时换比例（整张重出）。点一格比例，画布上画框先按新比例长出来、原图留在正中（预览）；
  // 主键「扩成 16:9」按当前这一版发任务，带一句默认提示词（可改）。
  import { untrack } from 'svelte';
  import { t, tc } from '../../../../lib/i18n.js';
  import { bw, defaultPrompt } from '../../../../modules/studio/bench/state.svelte.js';
  import { ratioLabel } from '../../../../modules/studio/bench/versions.js';
  import { aspectBox, icon } from '../../../../modules/studio/icons.js';
  import { pickRatio } from '../../../../modules/studio/size.js';
  import Segmented from '../../ui/Segmented.svelte';
  import RunButton from './RunButton.svelte';

  let { spec = null, ver = null, editSrc = null, busy = false, compact = false, onrun } = $props();

  $effect(() => { untrack(() => { if (!bw.prompts.reframe) bw.prompts.reframe = defaultPrompt('reframe'); }); });
  const cur = $derived(ver?.asset?.w && ver?.asset?.h ? ratioLabel(ver.asset.w, ver.asset.h, ver.asset.params?.aspectRatio) : '');
  const opts = $derived((spec?.ratios || []).map((r) => ({ value: r, label: r, glyph: aspectBox(r, 16), disabled: r === cur })));
  // 选中的比例不在这个模型的列表里（换了模型）就作废
  $effect(() => { const list = spec?.ratios || []; untrack(() => { if (bw.ratio && !list.includes(bw.ratio)) bw.ratio = ''; }); });

  function params() {
    if (!spec || !bw.ratio) return null;
    if (spec.type === 'enum') return { [spec.key]: bw.ratio };
    // 自由宽高的模型：按新比例、原图的长边换算成合规的宽高
    const long = Math.max(ver?.asset?.w || 1024, ver?.asset?.h || 1024);
    const s = pickRatio(spec.spec, { width: long, height: long }, bw.ratio);
    return s ? { [spec.key]: { width: s.width, height: s.height } } : null;
  }
  function run() {
    const p = params();
    if (!p) return null;
    return onrun?.('reframe', { prompt: (bw.prompts.reframe || '').trim() || defaultPrompt('reframe'), params: p, toolArg: bw.ratio });
  }
</script>

<div class="bw-sec">
  <div class="bw-sec-h"><span>{t('画幅')}</span>{#if cur}<span class="r mono">{cur}</span>{/if}</div>
  <Segmented options={opts} value={bw.ratio || null} layout="grid" cols={compact ? Math.min(6, opts.length) : Math.min(4, opts.length)} mono clearable label={t('画幅')}
    onchange={(v) => (bw.ratio = v || '')} />
</div>
<div class="bw-sec">
  <div class="bw-sec-h"><span>{t('提示词')}</span>
    {#if bw.prompts.reframe !== defaultPrompt('reframe')}<button class="bw-hbtn r" type="button" onclick={() => (bw.prompts.reframe = defaultPrompt('reframe'))}>{@html icon('reset')}<span>{t('恢复默认')}</span></button>{/if}
  </div>
  <textarea class="bw-text" rows={compact ? 2 : 3} bind:value={bw.prompts.reframe} aria-label={t('提示词')} spellcheck="false"></textarea>
</div>
{#if !compact}
  <div class="bw-sec">
    <dl class="bw-kv">
      <dt>{t('当前')}</dt><dd class="mono">{ver?.asset?.w && ver?.asset?.h ? `${ver.asset.w}×${ver.asset.h}` : '—'}</dd>
      <dt>{t('新画幅')}</dt><dd class="mono">{bw.ratio || '—'}</dd>
      <dt>{tc('vertex', '做法')}</dt><dd>{t('整张重新生成，主体位置可能改变')}</dd>
    </dl>
  </div>
{/if}
<div class="bw-foot">
  <RunButton {busy} disabled={!editSrc || !bw.ratio} icon="reframe" label={bw.ratio ? t('扩展为 {r}', { r: bw.ratio }) : t('选择画幅')} onrun={run} />
</div>
