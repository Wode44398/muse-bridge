<script>
  // 单次返回与超时预算配置：窄屏用真 ios27/Slider 液态滑块，宽屏用中性精调滑杆。
  import Slider from '../../ios27/Slider.svelte';
  import { hubSearch, updateSearchBudget } from '../../../lib/modelHubSearch.svelte.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { t } from '../../../lib/i18n.js';

  let { narrow = false, onClose, bindSubmit = null } = $props();

  let maxResults = $state(hubSearch.budget.maxResults || 6);
  let maxChars = $state(hubSearch.budget.maxChars || 600);
  let timeoutSec = $state(hubSearch.budget.timeoutSec || 25);
  let saving = $state(false);
  let err = $state('');

  const estTokens = $derived(Math.round((maxResults * maxChars) / 1.8));

  const resFrac = $derived((maxResults - 3) / 12);
  const charFrac = $derived((maxChars - 200) / 1000);
  const timeFrac = $derived((timeoutSec - 5) / 55);

  const setResFrac = (f) => { maxResults = Math.round(3 + f * 12); };
  const setCharFrac = (f) => { maxChars = Math.round((200 + f * 1000) / 100) * 100; };
  const setTimeFrac = (f) => { timeoutSec = Math.round((5 + f * 55) / 5) * 5; };

  async function save() {
    if (saving) return;
    saving = true; err = '';
    try {
      await updateSearchBudget({ maxResults, maxChars, timeoutSec });
      showToast(t('已保存'));
      onClose?.();
    } catch (e) {
      err = e?.message || t('没保存上');
    } finally {
      saving = false;
    }
  }

  $effect(() => { bindSubmit?.(save, () => saving); });
</script>

<div class="sb-body" class:narrow>
  <div class="sb-card">
    <div class="sb-row">
      <div class="sb-head">
        <span class="sb-lbl">{t('单次最多返回条数')}</span>
        <span class="sb-val">{t('{n} 条', { n: maxResults })}</span>
      </div>
      {#if narrow}
        <Slider value={resFrac} steps={13} label={t('单次最多返回条数')} oninput={setResFrac} onchange={setResFrac} />
      {:else}
        <input class="sb-range" type="range" min="3" max="15" step="1" bind:value={maxResults} aria-label={t('单次最多返回条数')} />
      {/if}
    </div>

    <div class="sb-row">
      <div class="sb-head">
        <span class="sb-lbl">{t('单条摘要截断字符')}</span>
        <span class="sb-val">{t('{n} 字', { n: maxChars })}</span>
      </div>
      {#if narrow}
        <Slider value={charFrac} steps={11} label={t('单条摘要截断字符')} oninput={setCharFrac} onchange={setCharFrac} />
      {:else}
        <input class="sb-range" type="range" min="200" max="1200" step="100" bind:value={maxChars} aria-label={t('单条摘要截断字符')} />
      {/if}
    </div>

    <div class="sb-row">
      <div class="sb-head">
        <span class="sb-lbl">{t('整次搜索总超时')}</span>
        <span class="sb-val">{t('{s} 秒', { s: timeoutSec })}</span>
      </div>
      {#if narrow}
        <Slider value={timeFrac} steps={12} label={t('整次搜索总超时')} oninput={setTimeFrac} onchange={setTimeFrac} />
      {:else}
        <input class="sb-range" type="range" min="5" max="60" step="5" bind:value={timeoutSec} aria-label={t('整次搜索总超时')} />
      {/if}
    </div>
  </div>

  <div class="sb-est">
    <span>{t('预估单次上下文消耗')}</span>
    <strong>≈ {estTokens.toLocaleString()} tokens</strong>
  </div>

  {#if err}<div class="sb-err" role="alert">{err}</div>{/if}

  {#if !narrow}
    <div class="sb-foot">
      <button type="button" class="sb-btn" onclick={onClose}>{t('取消')}</button>
      <button type="button" class="sb-btn primary" disabled={saving} onclick={save}>{saving ? t('保存中…') : t('保存')}</button>
    </div>
  {/if}
</div>

<style>
  .sb-body { display: flex; flex-direction: column; gap: 16px; }
  .sb-card { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .narrow .sb-card { border-radius: 18px; }
  .sb-row { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; }
  .sb-row + .sb-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sb-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .sb-lbl { font-size: 14px; font-weight: 500; color: var(--text, var(--i-label)); }
  .sb-val { font-size: 13.5px; font-weight: 600; color: var(--text, var(--i-label)); font-variant-numeric: tabular-nums; }
  .sb-range { width: 100%; accent-color: var(--st-accent, var(--i-accent)); cursor: pointer; }

  .sb-est { display: flex; align-items: center; justify-content: space-between; padding: 11px 14px; border-radius: 12px;
    background: var(--st-field, var(--i-fill4)); font-size: 13px; color: var(--st-text2, var(--i-label2)); }
  .sb-est strong { color: var(--text, var(--i-label)); font-variant-numeric: tabular-nums; }
  .sb-err { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent);
    color: var(--pm-red, var(--i-red, #e2725f)); font-size: 13px; }
  .sb-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sb-btn { height: 34px; padding: 0 16px; border-radius: 9px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; }
  .sb-btn.primary { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; }
  .sb-btn:disabled { opacity: .45; cursor: default; }
</style>
