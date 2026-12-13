<script>
  // 抠图 / 矢量（方案 §13.1）：面板里一句默认提示词（可改）+ 一个主键，按下去就按当前这一版发一个任务，结果是链上新的一版。
  //   抠图：背景 transparent（出带透明通道的 PNG）；看透明的那一版时可以换底（棋盘 / 白 / 墨）。
  //   矢量：task svg（回一份 SVG + 一张 PNG 预览，不带链上的历史）；这一版已经是 SVG 时主键换成下载。
  import { untrack } from 'svelte';
  import { t } from '../../../../lib/i18n.js';
  import { mediaSrc } from '../../../../modules/studio/media.svelte.js';
  import { bw, defaultPrompt } from '../../../../modules/studio/bench/state.svelte.js';
  import { isSvg } from '../../../../modules/studio/bench/versions.js';
  import { icon } from '../../../../modules/studio/icons.js';
  import Segmented from '../../ui/Segmented.svelte';
  import RunButton from './RunButton.svelte';

  let { tool, ver = null, editSrc = null, busy = false, compact = false, onrun } = $props();

  $effect(() => { tool; untrack(() => { if (!bw.prompts[tool]) bw.prompts[tool] = defaultPrompt(tool); }); });
  const svgNow = $derived(!!ver && isSvg(ver.asset));
  const clear = $derived(ver?.asset?.params?.background === 'transparent' || ver?.turn?.tool === 'cutout');
  const dims = $derived(ver?.asset?.w && ver?.asset?.h ? `${ver.asset.w}×${ver.asset.h}` : '—');
  const bgs = $derived([
    { value: 'checker', label: t('棋盘'), glyph: '<i class="bw-sw checker"></i>' },
    { value: 'light', label: t('白'), glyph: '<i class="bw-sw light"></i>' },
    { value: 'dark', label: t('墨'), glyph: '<i class="bw-sw dark"></i>' },
  ]);
  function run() {
    const prompt = (bw.prompts[tool] || '').trim() || defaultPrompt(tool);
    return onrun?.(tool, tool === 'cutout' ? { prompt, params: { background: 'transparent' } } : { prompt, params: { task: 'svg' } });
  }
  function save(a, name) {
    const el = document.createElement('a');
    el.href = mediaSrc(a); el.download = name;
    document.body.appendChild(el); el.click(); el.remove();
  }
  const base = $derived(String(ver?.asset?.prompt || 'studio').replace(/[\\/:*?"<>|\r\n]/g, ' ').trim().slice(0, 40) || 'studio');
</script>

{#if tool === 'vector' && svgNow}
  <div class="bw-sec">
    <div class="bw-sec-h"><span>{t('这一版')}</span><span class="r mono">SVG</span></div>
    {#if !compact}
      <dl class="bw-kv">
        <dt>{t('文件')}</dt><dd class="mono">image/svg+xml</dd>
        <dt>{t('附带')}</dt><dd>{ver.png ? t('PNG 预览') : '—'}</dd>
        <dt>{t('接着改')}</dt><dd>{ver.png ? t('按 PNG 预览改') : t('不能接着改')}</dd>
      </dl>
    {/if}
  </div>
  <div class="bw-foot">
    <button class="bw-btn pri" type="button" onclick={() => save(ver.asset, base + '.svg')}>{@html icon('download')}<span>{t('下载 SVG')}</span></button>
    {#if ver.png}<button class="bw-btn" type="button" onclick={() => save(ver.png, base + '.png')}><span>PNG</span></button>{/if}
  </div>
{:else}
  <div class="bw-sec">
    <div class="bw-sec-h"><span>{t('提示词')}</span>
      {#if bw.prompts[tool] !== defaultPrompt(tool)}<button class="bw-hbtn r" type="button" onclick={() => (bw.prompts[tool] = defaultPrompt(tool))}>{@html icon('reset')}<span>{t('恢复默认')}</span></button>{/if}
    </div>
    <textarea class="bw-text" rows={compact ? 2 : 3} bind:value={bw.prompts[tool]} aria-label={t('提示词')} spellcheck="false"></textarea>
  </div>
  {#if tool === 'cutout' && clear}
    <div class="bw-sec">
      <div class="bw-sec-h"><span>{t('预览底')}</span></div>
      <Segmented options={bgs} value={bw.cutBg} full label={t('预览底')} onchange={(v) => (bw.cutBg = v)} />
    </div>
  {/if}
  {#if !compact}
    <div class="bw-sec">
      <dl class="bw-kv">
        {#if tool === 'cutout'}
          <dt>{t('格式')}</dt><dd class="mono">PNG · RGBA</dd>
          <dt>{t('背景')}</dt><dd>{t('透明')}</dd>
          <dt>{t('尺寸')}</dt><dd class="mono">{dims}</dd>
        {:else}
          <dt>{t('输出')}</dt><dd>{t('SVG 分层 + PNG 预览')}</dd>
          <dt>{t('文字')}</dt><dd>{t('保留为可改的文字')}</dd>
          <dt>{t('续改链')}</dt><dd>{t('这一次不带历史')}</dd>
        {/if}
      </dl>
    </div>
  {/if}
  <div class="bw-foot">
    <RunButton {busy} disabled={!editSrc} icon={tool} label={tool === 'cutout' ? t('抠出主体') : t('转为 SVG')} onrun={run} />
  </div>
{/if}
