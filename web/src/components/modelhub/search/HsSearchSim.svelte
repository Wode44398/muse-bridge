<script>
  // 试搜 / 路由预演面板：支持真发搜索或仅预演路由、按 Agent 模拟、点击搜索源注入模拟故障以验证 failover。
  import Segmented from '../../ios27/Segmented.svelte';
  import HsSeg from '../HsSeg.svelte';
  import { hubUi } from '../../../lib/modelHub.svelte.js';
  import { hubSearch, simulateSearch } from '../../../lib/modelHubSearch.svelte.js';
  import { t, tr } from '../../../lib/i18n.js';

  let { narrow = false } = $props();

  let query = $state(t('2026 Node.js LTS 最新版本'));
  let agent = $state('claude');
  let dryRun = $state(false);
  let failIds = $state([]);
  let running = $state(false);
  let result = $state(null);
  let err = $state('');

  const agentOpts = [
    { value: 'claude', label: 'Claude' },
    { value: 'codex', label: 'Codex' },
    { value: 'agy', label: hubUi.look ? 'Antigravity' : 'AGY' },   // 旧外壳手机上四格等宽，写全名放不下
    { value: 'dimensio', label: 'dimensio' },
  ];
  const modeOpts = $derived([
    { value: 'live', label: t('实际搜索') },
    { value: 'dry', label: t('仅预演路由') },
  ]);
  const samples = $derived([
    { label: t('中文示例'), q: t('2026 Node.js LTS 最新版本') },
    { label: t('英文示例'), q: 'Svelte 5 runes release notes' },
  ]);
  const enabledSources = $derived(hubSearch.sources.filter((s) => s.enabled));

  function toggleFail(id) {
    failIds = failIds.includes(id) ? failIds.filter((x) => x !== id) : [...failIds, id];
  }

  async function run() {
    if (running || !query.trim()) return;
    running = true; err = ''; result = null;
    try {
      result = await simulateSearch({ query: query.trim(), agent, dryRun, failIds });
    } catch (e) {
      err = e?.message || t('测试搜索失败');
    } finally {
      running = false;
    }
  }

  function stepLabel(st) {
    if (st === 'ok') return t('命中');
    if (st === 'cached') return t('命中缓存');
    if (st === 'planned') return t('预计命中');
    if (st === 'backup') return t('备选回退');
    if (st === 'failed') return t('失败回退');
    return t('跳过');
  }
</script>

<div class="ss-body" class:narrow>
  <div class="ss-card">
    <div class="ss-row ss-col">
      <div class="ss-qbar">
        <input class="ss-in" type="text" bind:value={query} placeholder={t('输入搜索词测试路由与结果…')}
          onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } }} />
        <button type="button" class="ss-go" disabled={running || !query.trim()} onclick={run}>
          {running ? t('搜索中…') : dryRun ? t('预演') : t('测试搜索')}
        </button>
      </div>
      <div class="ss-samples">
        {#each samples as sp (sp.q)}
          <button type="button" class="ss-sp" onclick={() => (query = sp.q)}>{sp.label}</button>
        {/each}
      </div>
    </div>

    <div class="ss-row ss-col">
      <span class="ss-fl">{t('模拟来源 agent')}</span>
      {#if narrow}
        <Segmented size="small" options={agentOpts} value={agent} onchange={(v) => (agent = v)} />
      {:else}
        <HsSeg options={agentOpts} value={agent} onchange={(v) => (agent = v)} />
      {/if}
    </div>

    <div class="ss-row ss-col">
      <span class="ss-fl">{t('执行方式')}</span>
      {#if narrow}
        <Segmented size="small" options={modeOpts} value={dryRun ? 'dry' : 'live'} onchange={(v) => (dryRun = v === 'dry')} />
      {:else}
        <HsSeg options={modeOpts} value={dryRun ? 'dry' : 'live'} onchange={(v) => (dryRun = v === 'dry')} />
      {/if}
    </div>

    {#if enabledSources.length > 1}
      <div class="ss-row ss-col">
        <span class="ss-fl">{t('模拟失败的搜索源')}</span>
        <div class="ss-chips">
          {#each enabledSources as s (s.id)}
            <button type="button" class="ss-chip" class:fault={failIds.includes(s.id)} aria-pressed={failIds.includes(s.id)}
              onclick={() => toggleFail(s.id)}>{s.name}{failIds.includes(s.id) ? ' ×' : ''}</button>
          {/each}
        </div>
      </div>
    {/if}
  </div>

  {#if err}<div class="ss-err" role="alert">{err}</div>{/if}

  {#if result}
    <div class="ss-sec">
      <div class="ss-sh">
        <span>{t('路由轨迹')}</span>
        <span class="ss-meta">
          {result.lang === 'zh' ? t('识别为中文') : t('识别为英文')}
          {#if result.ms} · {result.ms}ms{/if}
        </span>
      </div>
      <div class="ss-trace">
        {#each result.trace || [] as step, i (step.sourceId + ':' + i)}
          <div class="ss-tr {step.status}">
            <span class="ss-tr-n">{step.name}</span>
            <span class="ss-tr-m">
              {#if step.ms}{step.ms}ms · {/if}
              {#if step.error}{tr(step.error)}{:else if step.reason}{tr(step.reason)}{:else if step.hits != null}{t('{n} 条', { n: step.hits })}{/if}
            </span>
            <span class="ss-tr-st {step.status}">{stepLabel(step.status)}</span>
          </div>
        {/each}
      </div>
    </div>

    {#if !result.ok && result.error}
      <div class="ss-err" role="alert">{tr(result.error)}</div>
    {/if}

    {#if result.answer}
      <div class="ss-ans">
        <div class="ss-ans-hd">{t('综合摘要')}</div>
        <div class="ss-ans-tx">{result.answer}</div>
      </div>
    {/if}

    {#if result.hits?.length}
      <div class="ss-sec">
        <div class="ss-sh">{t('命中结果（{n} 条）', { n: result.hits.length })}</div>
        <div class="ss-hits">
          {#each result.hits as hit, i (hit.url + i)}
            <a class="ss-hit" href={hit.url} target="_blank" rel="noopener noreferrer">
              <div class="ss-hit-t">{i + 1}. {hit.title}</div>
              <div class="ss-hit-u">{hit.url}</div>
              {#if hit.snippet}<div class="ss-hit-s">{hit.snippet}</div>{/if}
            </a>
          {/each}
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .ss-body { display: flex; flex-direction: column; gap: 16px; }
  .ss-card { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .narrow .ss-card { border-radius: 18px; }
  .ss-row { display: flex; gap: 8px; padding: 12px 14px; }
  .ss-row + .ss-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .ss-row.ss-col { flex-direction: column; align-items: stretch; }
  .ss-fl { font-size: 12.5px; font-weight: 500; color: var(--st-text2, var(--i-label2)); }

  .ss-qbar { display: flex; gap: 8px; }
  .ss-in { flex: 1; min-width: 0; height: 38px; padding: 0 12px; border-radius: 9px;
    border: 1px solid var(--st-line, var(--i-label4)); background: var(--st-surface, var(--i-field));
    color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; outline: none; }
  .ss-in:focus { border-color: var(--st-accent, var(--i-accent)); }
  .ss-go { flex: none; height: 38px; padding: 0 16px; border: 0; border-radius: 9px;
    background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent));
    font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; }
  .ss-go:disabled { opacity: .45; cursor: default; }
  .ss-samples { display: flex; gap: 6px; flex-wrap: wrap; }
  .ss-sp { border: 0; border-radius: 6px; padding: 3px 9px; background: var(--st-seg, var(--i-fill3));
    color: var(--st-text2, var(--i-label2)); font: inherit; font-size: 12px; cursor: pointer; }

  .ss-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .ss-chip { height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--st-text2, var(--i-label2)); font: inherit; font-size: 12px; cursor: pointer; }
  .ss-chip.fault { background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 16%, transparent);
    border-color: var(--pm-red, var(--i-red, #e2725f)); color: var(--pm-red, var(--i-red, #e2725f)); font-weight: 500; }

  .ss-sec { display: flex; flex-direction: column; gap: 8px; }
  .ss-sh { display: flex; align-items: center; justify-content: space-between; padding: 0 4px; font-size: 12px; font-weight: 500; color: var(--st-muted, var(--i-label2)); }
  .ss-meta { font-variant-numeric: tabular-nums; }
  .ss-trace { border-radius: 12px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .ss-tr { display: flex; align-items: center; gap: 10px; padding: 9px 13px; font-size: 13px; }
  .ss-tr + .ss-tr { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .ss-tr-n { font-weight: 500; color: var(--text, var(--i-label)); white-space: nowrap; }
  .ss-tr-m { flex: 1; min-width: 0; font-size: 12px; color: var(--st-muted, var(--i-label2)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ss-tr-st { flex: none; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 500;
    background: var(--st-seg, var(--i-fill3)); color: var(--st-text2, var(--i-label2)); }
  .ss-tr-st.ok, .ss-tr-st.cached, .ss-tr-st.planned { background: color-mix(in srgb, var(--i-ok, #4f8a5b) 18%, transparent); color: var(--i-ok, #4f8a5b); }
  .ss-tr-st.failed { background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 16%, transparent); color: var(--pm-red, var(--i-red, #e2725f)); }

  .ss-ans { padding: 12px 14px; border-radius: 12px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); }
  .ss-ans-hd { font-size: 12px; font-weight: 600; color: var(--st-muted, var(--i-label2)); margin-bottom: 5px; }
  .ss-ans-tx { font-size: 13px; line-height: 1.55; color: var(--text, var(--i-label)); white-space: pre-wrap; }

  .ss-hits { display: flex; flex-direction: column; gap: 8px; }
  .ss-hit { display: block; padding: 11px 13px; border-radius: 12px; text-decoration: none;
    background: var(--st-field, var(--i-card)); box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); }
  .ss-hit-t { font-size: 13.5px; font-weight: 600; color: var(--text, var(--i-label)); line-height: 1.35; }
  .ss-hit-u { font-size: 11.5px; color: var(--st-muted, var(--i-label2)); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ss-hit-s { font-size: 12.5px; color: var(--st-text2, var(--i-label2)); margin-top: 5px; line-height: 1.45; }

  .ss-err { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent);
    color: var(--pm-red, var(--i-red, #e2725f)); font-size: 13px; }
</style>
