<script>
  // 放大（方案 §13.1）：task upscale + imageSize，只发图、不带文字与比例；档位 = 这个模型放大时成立的那几档。
  // 已经不小于某一档的（长边够了）那一档淡下去。
  import { t } from '../../../../lib/i18n.js';
  import { bw } from '../../../../modules/studio/bench/state.svelte.js';
  import { upscaledDims, TIER_EDGE } from '../../../../modules/studio/bench/versions.js';
  import Segmented from '../../ui/Segmented.svelte';
  import RunButton from './RunButton.svelte';

  let { tiers = [], ver = null, editSrc = null, busy = false, compact = false, onrun } = $props();

  const w = $derived(ver?.asset?.w || 0), h = $derived(ver?.asset?.h || 0);
  const long = $derived(Math.max(w, h));
  const enough = (tier) => long > 0 && long >= (TIER_EDGE[tier] || 0) * 0.98;
  const opts = $derived(tiers.map((x) => ({ value: x, label: x, disabled: enough(x) })));
  // 默认挑第一档还够不着的（换了一版、放大完一档，都重挑）
  $effect(() => {
    const list = tiers, cur = bw.tier;
    void long;
    if (!cur || !list.includes(cur) || enough(cur)) bw.tier = list.find((x) => !enough(x)) || '';
  });
  const after = $derived(bw.tier ? upscaledDims(w, h, bw.tier) : null);
  function run() { return bw.tier ? onrun?.('upscale', { prompt: '', params: { task: 'upscale', imageSize: bw.tier }, toolArg: bw.tier }) : null; }
</script>

<div class="bw-sec">
  <div class="bw-sec-h"><span>{t('放大到')}</span></div>
  <Segmented options={opts} value={bw.tier || null} full mono label={t('放大到')} onchange={(v) => (bw.tier = v)} />
</div>
{#if !compact}
  <div class="bw-sec">
    <dl class="bw-kv">
      <dt>{t('输入')}</dt><dd>{t('只收图，不带文字和比例')}</dd>
      <dt>{t('现在')}</dt><dd class="mono">{w && h ? `${w}×${h}` : '—'}</dd>
      <dt>{t('放大后')}</dt><dd class="mono">{after ? `≈ ${after.w}×${after.h}` : '—'}</dd>
    </dl>
  </div>
{/if}
<div class="bw-foot">
  <RunButton {busy} disabled={!editSrc || !bw.tier} icon="upscale" label={bw.tier ? t('放大到 {tier}', { tier: bw.tier }) : t('已是最大一档')} onrun={run} />
</div>
