<script>
  // 添加搜索源：两步流
  //   Step 1：分组一「复用已有模型中心服务」（一键加入，无需再填 Key）+ 分组二「专用搜索 API」预设网格；
  //   Step 2：填写选定专用源的 Key / 地址 / 语言 / 代理并保存。
  import BrandLogo from '../BrandLogo.svelte';
  import { getContext } from 'svelte';
  import Pick from '../../../look/Pick.svelte';
  import SToggle from '../../settings/SToggle.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { openHubSheet } from '../../../lib/modelHub.svelte.js';
  import { hubSearch, createSearchSource } from '../../../lib/modelHubSearch.svelte.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { searchKindIcon } from './searchIcons.js';
  import { t, tr } from '../../../lib/i18n.js';

  let { narrow = false, onClose, bindStep = null, bindSubmit = null, bindDirty = null } = $props();
  const look = getContext('hub-look');   // 新设置外壳里打开的：一排选项收成一格下拉

  let picked = $state(null);   // null = Step 1 选预设；preset 对象 = Step 2 填表
  let name = $state('');
  let baseUrl = $state('');
  let apiKey = $state('');
  let lang = $state('all');
  let mode = $state('');
  let useProxy = $state(false);
  let busy = $state(false);
  let err = $state('');
  let was = '';   // 刚挑好预设时的样子：和它不同就是填过了
  const sig = () => JSON.stringify([name, baseUrl, apiKey, lang, mode, useProxy]);

  const langOpts = $derived([
    { value: 'all', label: t('中英通用') },
    { value: 'zh', label: t('中文优先') },
    { value: 'en', label: t('英文优先') },
    { value: 'zhOnly', label: t('仅中文') },
    { value: 'enOnly', label: t('仅英文') },
  ]);

  function selectPreset(preset) {
    picked = preset;
    name = preset.name || '';
    baseUrl = preset.baseUrl || '';
    apiKey = '';
    lang = preset.defaultLang || 'all';
    mode = preset.defaultMode || '';
    useProxy = preset.defaultProxy === true;
    err = '';
    was = sig();
  }

  function stepBack() {
    picked = null;
    err = '';
  }

  async function importHubCandidate(cand) {
    if (busy) return;
    busy = true; err = '';
    try {
      const r = await createSearchSource({
        kind: cand.kind,
        name: cand.name,
        credMode: 'hub',
        hubRef: cand.hubRef,
        enabled: true,
      });
      showToast(t('已添加 {name}', { name: cand.name }));
      if (cand.tpKeyWarn && r?.source?.id) {
        openHubSheet({ type: 'search-edit', id: r.source.id });
      } else {
        onClose?.();
      }
    } catch (e) {
      err = e?.message || t('添加失败');
    } finally {
      busy = false;
    }
  }

  async function submitDedicated() {
    if (!picked || busy) return;
    if (picked.needsKey && !apiKey.trim()) {
      err = t('请先填写 API Key');
      return;
    }
    if ((picked.kind === 'searxng' || picked.kind === 'custom') && !baseUrl.trim()) {
      err = t('请先填写接口地址');
      return;
    }
    busy = true; err = '';
    try {
      await createSearchSource({
        kind: picked.kind,
        name: name.trim() || picked.name,
        credMode: picked.kind === 'ddg' ? 'none' : (picked.needsKey || apiKey.trim() ? 'own' : 'none'),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        lang,
        mode,
        useProxy,
        enabled: true,
      });
      showToast(t('已添加 {name}', { name: name.trim() || picked.name }));
      onClose?.();
    } catch (e) {
      err = e?.message || t('添加失败');
    } finally {
      busy = false;
    }
  }

  $effect(() => {
    bindStep?.(!!picked, stepBack, picked ? picked.name : t('添加搜索源'));
    bindSubmit?.(picked ? submitDedicated : null, () => busy);
    bindDirty?.(() => !!picked && sig() !== was);
  });
</script>

<div class="sa-body" class:narrow>
  {#if !picked}
    {#if hubSearch.hubCandidates.length}
      <div class="sa-sec">
        <div class="sa-sh">{t('复用模型中心服务')}</div>
        <div class="sa-list">
          {#each hubSearch.hubCandidates as cand (cand.hubRef)}
            <button type="button" class="sa-hub-row" disabled={busy} onclick={() => importHubCandidate(cand)}>
              <span class="sa-av"><BrandLogo logo={cand.logo || ''} name={cand.name} size={32} /></span>
              <span class="sa-hm">
                <span class="sa-hn">{cand.name}</span>
                <span class="sa-hs">{tr(cand.note || '')}</span>
              </span>
              {#if cand.tpKeyWarn}<span class="sa-tag warn">{t('需按量计费 Key')}</span>{:else}<span class="sa-tag">{t('启用')}</span>{/if}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <div class="sa-sec">
      <div class="sa-sh">{t('专用搜索 API')}</div>
      <div class="sa-grid">
        {#each hubSearch.presets as pr (pr.kind)}
          <button type="button" class="sa-tile" onclick={() => selectPreset(pr)}>
            <span class="sa-ico" aria-hidden="true">{@html searchKindIcon(pr.kind)}</span>
            <span class="sa-pn">{pr.name}</span>
            <span class="sa-pd">{tr(pr.note || '')}</span>
            <span class="sa-ptag">{pr.needsKey ? t('需 API Key') : t('无需 Key')}</span>
          </button>
        {/each}
      </div>
    </div>

    {#if err}<div class="sa-err" role="alert">{err}</div>{/if}
  {:else}
    <div class="sa-card">
      <div class="sa-row sa-col">
        <label class="sa-fl" for="sa-name">{t('名称')}</label>
        <input id="sa-name" class="sa-in" type="text" maxlength="50" bind:value={name} />
      </div>

      {#if picked.kind !== 'ddg'}
        <div class="sa-row sa-col">
          <label class="sa-fl" for="sa-key">{picked.needsKey ? 'API Key' : t('API Key（可选）')}</label>
          <input id="sa-key" class="sa-in mono" type="password" autocomplete="off" spellcheck="false" bind:value={apiKey}
            placeholder={picked.keyPlaceholder || t('粘贴 API Key')} />
        </div>
      {/if}

      {#if picked.kind === 'searxng' || picked.kind === 'custom'}
        <div class="sa-row sa-col">
          <label class="sa-fl" for="sa-url">{t('接口地址')}</label>
          <input id="sa-url" class="sa-in mono" type="url" autocomplete="off" spellcheck="false" bind:value={baseUrl}
            placeholder={picked.baseUrl || 'https://example.com/search'} />
        </div>
      {/if}

      {#if look?.()}<div class="sa-row"><span class="sa-lbl">{t('语言偏好')}</span><Pick label={t('语言偏好')} options={langOpts} value={lang} onchange={(v) => (lang = v)} /></div>
      {:else}<div class="sa-row sa-col">
        <span class="sa-fl">{t('语言偏好')}</span>
        <div class="sa-chips" role="radiogroup" aria-label={t('语言偏好')}>
          {#each langOpts as opt (opt.value)}
            <button type="button" role="radio" class="sa-chip" class:on={lang === opt.value} aria-checked={lang === opt.value}
              onclick={() => (lang = opt.value)}>{opt.label}</button>
          {/each}
        </div>
      </div>{/if}

      <div class="sa-row">
        <div class="sa-col-tx">
          <span class="sa-lbl">{t('使用 Bridge 出站代理')}</span>
        </div>
        {#if narrow}
          <Toggle checked={useProxy} label={t('使用 Bridge 出站代理')} onchange={() => (useProxy = !useProxy)} />
        {:else}
          <SToggle checked={useProxy} label={t('使用 Bridge 出站代理')} onchange={(v) => (useProxy = v)} />
        {/if}
      </div>
    </div>

    {#if err}<div class="sa-err" role="alert">{err}</div>{/if}

    {#if !narrow}
      <div class="sa-foot">
        <button type="button" class="sa-btn" onclick={stepBack}>{t('返回')}</button>
        <button type="button" class="sa-btn primary" disabled={busy} onclick={submitDedicated}>{busy ? t('正在添加…') : t('添加搜索源')}</button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .sa-body { display: flex; flex-direction: column; gap: 18px; }
  .sa-sec { display: flex; flex-direction: column; gap: 8px; }
  .sa-sh { padding: 0 4px; font-size: 12px; font-weight: 500; color: var(--st-muted, var(--i-label2)); }
  .narrow .sa-sh { padding: 0 10px; font-size: 13px; }

  .sa-list { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; display: flex; flex-direction: column; }
  .narrow .sa-list { border-radius: 18px; }
  .sa-hub-row { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border: 0; background: transparent;
    color: var(--text, var(--i-label)); font: inherit; text-align: left; cursor: pointer; }
  .sa-hub-row + .sa-hub-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  @media (hover: hover) { .sa-hub-row:hover { background: var(--st-hover, var(--i-press)); } }
  .sa-av { flex: none; display: flex; }
  .sa-hm { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sa-hn { font-size: 14px; font-weight: 500; }
  .sa-hs { font-size: 12px; color: var(--st-muted, var(--i-label2)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sa-tag { flex: none; height: 22px; padding: 0 8px; border-radius: 6px; display: inline-flex; align-items: center;
    background: var(--st-seg, var(--i-fill3)); color: var(--st-text2, var(--i-label)); font-size: 11.5px; font-weight: 500; }
  .sa-tag.warn { background: color-mix(in srgb, var(--pm-warn, var(--i-warn, #d9a441)) 16%, transparent); color: var(--pm-warn, var(--i-warn, #d9a441)); }

  .sa-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 10px; }
  .narrow .sa-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .sa-tile { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; padding: 13px; border-radius: 13px;
    border: 1px solid var(--st-line, var(--i-label4)); background: var(--st-surface, var(--i-card));
    color: var(--text, var(--i-label)); font: inherit; text-align: left; cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease, transform 90ms ease; }
  @media (hover: hover) { .sa-tile:hover { background: var(--st-hover, var(--i-press)); border-color: color-mix(in srgb, var(--text, var(--i-label)) 24%, transparent); } }
  .sa-tile:active { transform: scale(.98); }
  .sa-ico { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center;
    background: var(--st-seg, var(--i-fill3)); color: var(--text, var(--i-label)); margin-bottom: 4px; }
  .sa-ico :global(svg) { width: 18px; height: 18px; }
  .sa-pn { font-size: 14px; font-weight: 600; }
  .sa-pd { font-size: 11.5px; color: var(--st-muted, var(--i-label2)); line-height: 1.4; }
  .sa-ptag { margin-top: auto; padding: 2px 7px; border-radius: 6px; background: var(--st-seg, var(--i-fill3));
    color: var(--st-text2, var(--i-label2)); font-size: 11px; }

  .sa-card { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .narrow .sa-card { border-radius: 18px; }
  .sa-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; }
  .sa-row + .sa-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sa-row.se-col, .sa-row.sa-col { flex-direction: column; align-items: stretch; gap: 8px; }
  .sa-col-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sa-fl { font-size: 12.5px; font-weight: 500; color: var(--st-text2, var(--i-label2)); }
  .sa-lbl { font-size: 14px; font-weight: 500; }
  .sa-in { width: 100%; height: 38px; padding: 0 11px; box-sizing: border-box; border-radius: 9px;
    border: 1px solid var(--st-line, var(--i-label4)); background: var(--st-surface, var(--i-field));
    color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; outline: none; }
  .sa-in:focus { border-color: var(--st-accent, var(--i-accent)); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  .sa-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .sa-chip { height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--st-text2, var(--i-label2)); font: inherit; font-size: 12.5px; cursor: pointer; }
  .sa-chip.on { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; font-weight: 500; }
  .sa-err { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent);
    color: var(--pm-red, var(--i-red, #e2725f)); font-size: 13px; }
  .sa-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .sa-btn { height: 34px; padding: 0 16px; border-radius: 9px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; }
  .sa-btn.primary { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; }
  .sa-btn:disabled { opacity: .45; cursor: default; }
</style>
