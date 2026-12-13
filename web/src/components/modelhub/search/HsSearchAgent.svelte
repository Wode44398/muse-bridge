<script>
  // 各 Agent 搜索接管配置（Claude Code / Codex / Antigravity / dimensio）+ 实时执行路径示意。
  import SToggle from '../../settings/SToggle.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import HsSeg from '../HsSeg.svelte';
  import { hubSearch, updateSearchAgent } from '../../../lib/modelHubSearch.svelte.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { t } from '../../../lib/i18n.js';

  let { agent = 'claude', narrow = false, onClose, bindSubmit = null } = $props();

  const initial = $derived(hubSearch.agents[agent] || {});
  let scope = $state('non_native');
  let enabled = $state(true);
  let mode = $state('');
  let preferUpstream = $state(true);
  let route = $state('global');
  let saving = $state(false);
  let err = $state('');
  let loadedAgent = '';

  $effect(() => {
    if (!agent || loadedAgent === agent) return;
    loadedAgent = agent;
    const c = hubSearch.agents[agent] || {};
    scope = c.scope || 'non_native';
    enabled = c.enabled !== false;
    mode = c.mode || (agent === 'claude' ? 'proxy' : agent === 'codex' ? 'dynamic' : agent === 'agy' ? 'hybrid' : 'native_first');
    preferUpstream = c.preferUpstream !== false;
    route = c.route || 'global';
    err = '';
  });

  const scopeOpts = $derived([
    { value: 'non_native', label: t('仅非原生模型') },
    { value: 'all', label: t('所有模型') },
    { value: 'off', label: t('关闭') },
  ]);

  const modeCards = $derived.by(() => {
    if (agent === 'claude') return [
      { value: 'proxy', title: t('代理接管原生 WebSearch'), badge: t('推荐'), desc: t('本机代理拦截 web_search_20250305 请求，按统一搜索链执行并合成标准结果块返回，不增加额外工具 schema。') },
      { value: 'mcp', title: t('外置 MCP 工具并禁用原生'), desc: t('禁用内置 WebSearch，挂载只读的 mcp__search__web_search，适合希望显式控制搜索参数与所有模型的场景。') },
    ];
    if (agent === 'codex') return [
      { value: 'dynamic', title: t('外置动态工具（关内置 web_search）'), badge: t('推荐'), desc: t('在线程级配置关闭内置 web_search，下发 bridge_search.web_search 动态工具，协议稳定且无额外流式等待。') },
      { value: 'proxy_loop', title: t('代理内循环伪装原生搜索'), desc: t('在模型中心 Responses 翻译层自动拦截托管 web_search，在代理内部执行检索并回喂结果后流式输出。') },
    ];
    if (agent === 'agy') return [
      { value: 'hybrid', title: t('保留原生 search_web + 补中文 MCP'), badge: t('推荐'), desc: t('保留 Antigravity 自带搜索，同时挂载精简版 mcp_bridge_web_search，中文检索和多引擎场景可随时调用。') },
      { value: 'hook', title: t('PreToolUse 强拦截改走统一搜索'), desc: t('在工具调用守卫拦截原生 search_web，引导改用 mcp_bridge_web_search，确保全部搜索走统一配额。') },
      { value: 'native_only', title: t('仅用自带 search_web'), desc: t('不挂载 bridge 搜索工具，不占 Antigravity 工具声明额度。') },
    ];
    return [
      { value: 'native_first', title: t('同厂商原生搜索优先，失败进主链'), badge: t('推荐'), desc: t('当前会话模型厂商在搜索池中可用时优先用它，失败自动按此处主链顺序回退。') },
      { value: 'chain_only', title: t('始终按此处主链顺序搜索'), desc: t('忽略会话所属厂商，严格按照搜索源优先级与中英文路由执行。') },
    ];
  });

  const enabledSources = $derived(hubSearch.sources.filter((s) => s.enabled));
  const pinnedName = $derived(route !== 'global' ? (hubSearch.sources.find((s) => s.id === route)?.name || '') : '');
  const isOff = $derived(agent === 'dimensio' ? !enabled : scope === 'off');

  const pathSteps = $derived.by(() => {
    const dest = pinnedName ? t('优先 {name} → 主链回退', { name: pinnedName }) : t('统一搜索主链');
    if (isOff) return [t('模型触发搜索'), t('沿用 Agent 自身默认逻辑')];
    if (agent === 'claude') {
      if (mode === 'mcp') return [t('禁用原生 WebSearch'), 'mcp__search__web_search', dest];
      return preferUpstream
        ? [t('拦截 web_search_20250305'), t('Gemini/官方自带优先'), dest, t('合成原生结果块')]
        : [t('拦截 web_search_20250305'), dest, t('合成原生结果块')];
    }
    if (agent === 'codex') {
      if (mode === 'proxy_loop') return [t('Responses 翻译层拦截'), dest, t('代理内回喂再流式输出')];
      return [t('线程关闭内置 web_search'), 'bridge_search.web_search', dest];
    }
    if (agent === 'agy') {
      if (mode === 'native_only') return [t('仅使用自带 search_web')];
      if (mode === 'hook') return [t('守卫拦截 search_web'), 'mcp_bridge_web_search', dest];
      return [t('自带 search_web 与 mcp_bridge_web_search 并存'), dest];
    }
    return mode === 'chain_only'
      ? ['dimensio WebSearch', dest]
      : ['dimensio WebSearch', t('同厂商原生优先'), dest];
  });

  async function save() {
    if (saving) return;
    saving = true; err = '';
    try {
      const patch = agent === 'dimensio'
        ? { enabled, mode, route }
        : { scope, mode, preferUpstream, route };
      await updateSearchAgent(agent, patch);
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

<div class="sg-body" class:narrow>
  <div class="sg-card">
    {#if agent === 'dimensio'}
      <div class="sg-row">
        <div class="sg-tx">
          <span class="sg-lbl">{t('启用模型中心统一搜索接管')}</span>
          <span class="sg-hint">{t('关闭后 dimensio 退回独立内置后端链')}</span>
        </div>
        {#if narrow}
          <Toggle checked={enabled} label={t('启用模型中心统一搜索接管')} onchange={() => (enabled = !enabled)} />
        {:else}
          <SToggle checked={enabled} label={t('启用模型中心统一搜索接管')} onchange={(v) => (enabled = v)} />
        {/if}
      </div>
    {:else}
      <div class="sg-row sg-col">
        <span class="sg-fl">{t('生效范围')}</span>
        {#if narrow}
          <Segmented size="small" options={scopeOpts} value={scope} onchange={(v) => (scope = v)} />
        {:else}
          <HsSeg options={scopeOpts} value={scope} onchange={(v) => (scope = v)} />
        {/if}
      </div>
    {/if}
  </div>

  {#if !isOff}
    <div class="sg-sec">
      <div class="sg-sh">{t('接管方式')}</div>
      <div class="sg-radios" role="radiogroup" aria-label={t('接管方式')}>
        {#each modeCards as card (card.value)}
          <button type="button" role="radio" class="sg-opt" class:on={mode === card.value} aria-checked={mode === card.value}
            onclick={() => (mode = card.value)}>
            <span class="sg-dot" aria-hidden="true"></span>
            <span class="sg-oc">
              <span class="sg-ot">{card.title}{#if card.badge}<span class="sg-badge">{card.badge}</span>{/if}</span>
              <span class="sg-od">{card.desc}</span>
            </span>
          </button>
        {/each}
      </div>
    </div>

    <div class="sg-card">
      {#if agent !== 'dimensio' && !(agent === 'agy' && mode === 'native_only')}
        <div class="sg-row">
          <div class="sg-tx">
            <span class="sg-lbl">{t('优先使用上游自带搜索')}</span>
            <span class="sg-hint">{t('当所选模型上游本身支持原生搜索（如 Gemini Grounding）时优先走上游')}</span>
          </div>
          {#if narrow}
            <Toggle checked={preferUpstream} label={t('优先使用上游自带搜索')} onchange={() => (preferUpstream = !preferUpstream)} />
          {:else}
            <SToggle checked={preferUpstream} label={t('优先使用上游自带搜索')} onchange={(v) => (preferUpstream = v)} />
          {/if}
        </div>
      {/if}

      <div class="sg-row sg-col">
        <span class="sg-fl">{t('首选搜索源')}</span>
        <div class="sg-chips" role="radiogroup" aria-label={t('首选搜索源')}>
          <button type="button" role="radio" class="sg-chip" class:on={route === 'global'} aria-checked={route === 'global'}
            onclick={() => (route = 'global')}>{t('跟随全局主链')}</button>
          {#each enabledSources as s (s.id)}
            <button type="button" role="radio" class="sg-chip" class:on={route === s.id} aria-checked={route === s.id}
              onclick={() => (route = s.id)}>{s.name}</button>
          {/each}
        </div>
      </div>
    </div>
  {/if}

  <!-- 实时执行路径示意 -->
  <div class="sg-path">
    <div class="sg-path-lb">{t('当前生效路径')}</div>
    <div class="sg-path-flow">
      {#each pathSteps as step, i (i)}
        {#if i > 0}<span class="sg-arr" aria-hidden="true">→</span>{/if}
        <span class="sg-step">{step}</span>
      {/each}
    </div>
  </div>

  {#if err}<div class="sg-err" role="alert">{err}</div>{/if}

  {#if !narrow}
    <div class="sg-foot">
      <button type="button" class="sg-btn" onclick={onClose}>{t('取消')}</button>
      <button type="button" class="sg-btn primary" disabled={saving} onclick={save}>{saving ? t('保存中…') : t('保存')}</button>
    </div>
  {/if}
</div>

<style>
  .sg-body { display: flex; flex-direction: column; gap: 16px; }
  .sg-sec { display: flex; flex-direction: column; gap: 8px; }
  .sg-sh { padding: 0 4px; font-size: 12px; font-weight: 500; color: var(--st-muted, var(--i-label2)); }
  .narrow .sg-sh { padding: 0 10px; font-size: 13px; }

  .sg-card { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .narrow .sg-card { border-radius: 18px; }
  .sg-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; }
  .sg-row + .sg-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sg-row.sg-col { flex-direction: column; align-items: stretch; gap: 8px; }
  .sg-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sg-fl { font-size: 12.5px; font-weight: 500; color: var(--st-text2, var(--i-label2)); }
  .sg-lbl { font-size: 14px; font-weight: 500; color: var(--text, var(--i-label)); }
  .sg-hint { font-size: 12px; color: var(--st-muted, var(--i-label2)); line-height: 1.4; }

  .sg-radios { display: flex; flex-direction: column; gap: 8px; }
  .sg-opt { display: flex; align-items: flex-start; gap: 11px; padding: 12px 14px; border-radius: 12px;
    border: 1px solid var(--st-line, var(--i-label4)); background: var(--st-surface, var(--i-card));
    color: var(--text, var(--i-label)); font: inherit; text-align: left; cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease; }
  .narrow .sg-opt { border-radius: 16px; }
  .sg-opt.on { border-color: var(--st-accent, var(--i-accent)); background: color-mix(in srgb, var(--st-accent, var(--i-accent)) 6%, var(--st-surface, var(--i-card))); }
  .sg-dot { flex: none; width: 16px; height: 16px; margin-top: 2px; border-radius: 50%;
    border: 1.5px solid var(--st-muted, var(--i-label3)); box-sizing: border-box; position: relative; }
  .sg-opt.on .sg-dot { border-color: var(--st-accent, var(--i-accent)); }
  .sg-opt.on .sg-dot::after { content: ''; position: absolute; inset: 3px; border-radius: 50%; background: var(--st-accent, var(--i-accent)); }
  .sg-oc { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .sg-ot { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sg-badge { font-size: 11px; font-weight: 500; padding: 1px 6px; border-radius: 5px;
    background: var(--st-seg, var(--i-fill3)); color: var(--st-text2, var(--i-label2)); }
  .sg-od { font-size: 12.5px; color: var(--st-muted, var(--i-label2)); line-height: 1.45; }

  .sg-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .sg-chip { height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--st-text2, var(--i-label2)); font: inherit; font-size: 12.5px; cursor: pointer; }
  .sg-chip.on { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; font-weight: 500; }

  .sg-path { padding: 12px 14px; border-radius: 12px; background: var(--st-field, var(--i-fill4));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); display: flex; flex-direction: column; gap: 8px; }
  .sg-path-lb { font-size: 11.5px; font-weight: 500; color: var(--st-muted, var(--i-label2)); }
  .sg-path-flow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .sg-step { padding: 4px 9px; border-radius: 7px; background: var(--st-surface, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-line, var(--i-sep)); font-size: 12px; font-weight: 500; color: var(--text, var(--i-label)); }
  .sg-arr { color: var(--st-muted, var(--i-label3)); font-size: 12px; }

  .sg-err { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent);
    color: var(--pm-red, var(--i-red, #e2725f)); font-size: 13px; }
  .sg-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sg-btn { height: 34px; padding: 0 16px; border-radius: 9px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; }
  .sg-btn.primary { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; }
  .sg-btn:disabled { opacity: .45; cursor: default; }
</style>
