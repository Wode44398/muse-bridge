<script>
  // 选取（方案 §13.3）：涂抹 / 画圈两种画法；笔刷四档（[ ] 也能换）；撤销一步（这里的键 + Ctrl / ⌘ + Z）、清空。
  // 画出来的是自由蒙版：画面上一层同一浓度的墨；输入栏挂一枚「蒙版」标签，写一句话发送 = 只改选区里的。
  import { t } from '../../../../lib/i18n.js';
  import { bw, undoStroke, clearStrokes } from '../../../../modules/studio/bench/state.svelte.js';
  import { brushPx, BRUSH_LEVELS } from '../../../../modules/studio/bench/mask.js';
  import { icon } from '../../../../modules/studio/icons.js';
  import Segmented from '../../ui/Segmented.svelte';

  let { ver = null, compact = false } = $props();

  const nat = $derived({ w: ver?.asset?.w || 1024, h: ver?.asset?.h || 1024 });
  const modes = $derived([
    { value: 'brush', label: t('涂抹'), glyph: icon('brush') },
    { value: 'lasso', label: t('画圈'), glyph: icon('lasso') },
  ]);
  // 笔刷档：圆点就是笔头在画面上的相对大小
  const dots = $derived(BRUSH_LEVELS.map((_, i) => ({ value: i, label: '', glyph: `<i class="bw-bdot" style="width:${5 + i * 4}px;height:${5 + i * 4}px"></i>`, title: brushPx(i, nat.w, nat.h) + ' px' })));
</script>

<div class="bw-sec">
  <div class="bw-sec-h">
    <span>{t('画法')}</span>
    <button class="bw-hbtn r" type="button" disabled={!bw.undo.length} onclick={undoStroke} title={t('撤销上一步')}>{@html icon('undo')}<span>{t('撤销')}</span></button>
  </div>
  <Segmented options={modes} value={bw.selMode} full label={t('画法')} onchange={(v) => (bw.selMode = v)} />
</div>
{#if bw.selMode === 'brush'}
  <div class="bw-sec">
    <div class="bw-sec-h"><span>{t('笔刷')}</span><span class="r mono">{brushPx(bw.brush, nat.w, nat.h)} px</span></div>
    <Segmented options={dots} value={bw.brush} full label={t('笔刷')} onchange={(v) => (bw.brush = v)} />
  </div>
{/if}
<div class="bw-sec">
  <div class="bw-sec-h">
    <span>{t('蒙版')}</span>
    {#if bw.strokes.length}<span class="r mono">{t('{n} 笔', { n: bw.strokes.length })}</span>{/if}
  </div>
  {#if !compact}
    <dl class="bw-kv">
      <dt>{t('选区内')}</dt><dd>{t('按输入栏的描述改')}</dd>
      <dt>{t('选区外')}</dt><dd>{t('像素不变')}</dd>
    </dl>
  {/if}
  <div class="bw-chips">
    <button class="bw-chip" type="button" disabled={!bw.strokes.length} onclick={() => clearStrokes()}>{@html icon('close')}<span>{t('清空')}</span></button>
  </div>
</div>
