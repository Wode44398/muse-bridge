<script>
  // 单个搜索源的详情配置表单：宽屏由 SearchOverlays 对话框托管，窄屏由 ios27/Sheet 托管。
  import { getContext, untrack } from 'svelte';
  import Pick from '../../../look/Pick.svelte';
  import SToggle from '../../settings/SToggle.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import HsSeg from '../HsSeg.svelte';
  import { openHubSheet, hubUi } from '../../../lib/modelHub.svelte.js';
  import {
    hubSearch, updateSearchSource, deleteSearchSource, reorderSearchSources, probeSearchSource,
  } from '../../../lib/modelHubSearch.svelte.js';
  import { uiAlert } from '../../../lib/dialogs.js';
  import HubAsk from '../HubAsk.svelte';
  import { hubConfirm } from '../confirm.svelte.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { SEARCH_ICON } from './searchIcons.js';
  import { t, tr } from '../../../lib/i18n.js';

  let { sourceId, narrow = false, onClose, bindSubmit = null, bindDirty = null } = $props();
  const look = getContext('hub-look');   // 新设置外壳里打开的：一排选项收成一格下拉

  const src = $derived(hubSearch.sources.find((s) => s.id === sourceId) || null);
  const enabledList = $derived(hubSearch.sources.filter((s) => s.enabled));
  const enabledIdx = $derived(src ? enabledList.findIndex((s) => s.id === src.id) : -1);

  let name = $state('');
  let enabled = $state(true);
  let credMode = $state('own');
  let baseUrl = $state('');
  let authStyle = $state('bearer');
  let lang = $state('all');
  let mode = $state('');
  let useProxy = $state(false);
  let keys = $state([]);          // [{ id?, label, enabled, hasKey, keyTail, keyInput }]
  let saving = $state(false);
  let err = $state('');
  let probeRes = $state(null);
  let probing = $state(false);
  let loadedId = '';
  let was = '';                   // 打开时的样子：和它不同就是有没保存的
  const sig = () => JSON.stringify([name, enabled, credMode, baseUrl, authStyle, lang, mode, useProxy, keys]);

  $effect(() => {
    const s = src;
    if (!s || loadedId === s.id) return;
    loadedId = s.id;
    name = s.name || '';
    enabled = s.enabled !== false;
    credMode = s.credMode || 'own';
    baseUrl = s.baseUrl || '';
    authStyle = s.authStyle || 'bearer';
    lang = s.lang || 'all';
    mode = s.mode || '';
    useProxy = s.useProxy === true;
    keys = (s.keys || []).map((k) => ({ ...k, keyInput: '' }));
    if (!keys.length && s.needsKey) keys = [{ id: '', label: t('默认 Key'), enabled: true, hasKey: false, keyTail: '', keyInput: '' }];
    err = '';
    probeRes = null;
    was = untrack(sig);
  });

  const canSwitchCred = $derived(!!src && src.category === 'hub' && src.kind !== 'vertex');
  const showUrlField = $derived(!!src && (src.kind === 'searxng' || src.kind === 'custom' || credMode === 'own'));
  const credOpts = $derived([
    { value: 'hub', label: t('复用模型中心 Key') },
    { value: 'own', label: t('使用专用 Key') },
  ]);
  const langOpts = $derived([
    { value: 'all', label: t('中英通用') },
    { value: 'zh', label: t('中文优先') },
    { value: 'en', label: t('英文优先') },
    { value: 'zhOnly', label: t('仅中文') },
    { value: 'enOnly', label: t('仅英文') },
  ]);
  const authOpts = $derived([
    { value: 'bearer', label: 'Bearer' },
    { value: 'x-api-key', label: 'X-API-Key' },
    { value: 'none', label: t('无鉴权') },
  ]);

  function addKeyRow() {
    keys = [...keys, { id: '', label: t('备用 Key {n}', { n: keys.length + 1 }), enabled: true, hasKey: false, keyTail: '', keyInput: '' }];
  }
  function removeKeyRow(idx) {
    keys = keys.filter((_, i) => i !== idx);
  }

  async function save() {
    if (!src || saving) return;
    saving = true; err = '';
    try {
      const payload = {
        name: name.trim() || src.name,
        enabled,
        credMode: src.kind === 'vertex' ? 'hub' : src.kind === 'ddg' ? 'none' : credMode,
        lang,
        mode,
        useProxy,
        ...(showUrlField ? { baseUrl: baseUrl.trim() } : {}),
        ...(src.kind === 'custom' || src.kind === 'searxng' ? { authStyle } : {}),
        ...(credMode === 'own' || src.kind === 'custom' || src.kind === 'searxng'
          ? {
            keys: keys
              .filter((k) => k.id || k.keyInput.trim() || k.hasKey)
              .map((k) => ({
                ...(k.id ? { id: k.id } : {}),
                label: k.label,
                enabled: k.enabled !== false,
                ...(k.keyInput.trim() ? { key: k.keyInput.trim() } : {}),
              })),
          }
          : {}),
      };
      await updateSearchSource(src.id, payload);
      showToast(t('已保存'));
      onClose?.();
    } catch (e) {
      err = e?.message || t('保存失败');
    } finally {
      saving = false;
    }
  }

  $effect(() => { bindSubmit?.(save, () => saving); bindDirty?.(() => !!was && sig() !== was); });

  async function moveOrder(delta) {
    if (!src || !src.enabled) return;
    const allIds = hubSearch.sources.map((s) => s.id);
    const curEn = hubSearch.sources.filter((s) => s.enabled).map((s) => s.id);
    const pos = curEn.indexOf(src.id);
    const target = pos + delta;
    if (pos < 0 || target < 0 || target >= curEn.length) return;
    const swapId = curEn[target];
    const a = allIds.indexOf(src.id);
    const b = allIds.indexOf(swapId);
    if (a < 0 || b < 0) return;
    [allIds[a], allIds[b]] = [allIds[b], allIds[a]];
    try {
      await reorderSearchSources(allIds);
      showToast(t('顺序已更新'));
    } catch (e) {
      if (hubUi.look) err = e?.message || t('排序保存失败'); else uiAlert(e?.message || t('排序保存失败'), { type: 'error' });
    }
  }

  async function runProbe() {
    if (!src || probing) return;
    probing = true; probeRes = null; err = '';
    try {
      const r = await probeSearchSource(src.id);
      probeRes = r?.result || { ok: false, error: t('未收到测试响应') };
    } catch (e) {
      probeRes = { ok: false, ms: 0, error: e?.message || t('测速失败') };
    } finally {
      probing = false;
    }
  }

  async function removeSource() {
    if (!src) return;
    const ok = await hubConfirm(t('移除搜索源「{name}」？', { name: src.name }), {
      detail: t('仅从搜索资源中移除，模型中心的对话服务与 Key 不受影响。'),
      okLabel: t('移除'),
      danger: true,
      at: 'search-remove',
    });
    if (!ok) return;
    try {
      await deleteSearchSource(src.id);
      showToast(t('已移除'));
      onClose?.();
    } catch (e) {
      if (hubUi.look) err = e?.message || t('移除失败'); else uiAlert(e?.message || t('移除失败'), { type: 'error' });
    }
  }

  function jumpToHubService() {
    if (!src?.hubRef) return;
    if (src.hubRef === 'vertex') openHubSheet({ type: 'vertex' });
    else openHubSheet({ type: 'service', id: src.hubRef });
  }
</script>

{#if !src}
  <div class="se-empty">{t('此搜索源已不存在')}</div>
{:else}
  <div class="se-body" class:narrow>
    {#if src.health === 'hub_off' && credMode === 'hub'}
      <div class="se-warn">
        <span class="se-warn-tx">{t('关联的模型中心服务已停用，此搜索源暂不参与路由。')}</span>
        <button type="button" class="se-link" onclick={jumpToHubService}>{t('前往启用')}</button>
      </div>
    {:else if src.health === 'tp_key' && credMode === 'hub'}
      <div class="se-warn">
        <span class="se-warn-tx">{t('小米 Token Plan（tp-）Key 无法使用联网搜索插件，可改用按量计费的专用 Key，对话仍使用 Token Plan。')}</span>
        <button type="button" class="se-link" onclick={() => { credMode = 'own'; if (!keys.length) addKeyRow(); }}>{t('改用专用 Key')}</button>
      </div>
    {:else if src.health === 'hub_missing' && credMode === 'hub'}
      <div class="se-warn">
        <span class="se-warn-tx">{t('关联的模型中心服务已删除，请改用专用 Key 或移除此搜索源。')}</span>
      </div>
    {/if}

    <!-- 基本启停与名称 -->
    <div class="se-card">
      <div class="se-row">
        <span class="se-lbl">{t('启用此搜索源')}</span>
        {#if narrow}
          <Toggle checked={enabled} label={t('启用此搜索源')} onchange={() => (enabled = !enabled)} />
        {:else}
          <SToggle checked={enabled} label={t('启用此搜索源')} onchange={(v) => (enabled = v)} />
        {/if}
      </div>
      <div class="se-row se-col">
        <label class="se-fl" for="se-name">{t('显示名称')}</label>
        <input id="se-name" class="se-in" type="text" maxlength="50" bind:value={name} />
      </div>
    </div>

    <!-- 凭据与接口 -->
    <div class="se-sec">
      <div class="se-sh">{t('凭据与连接')}</div>
      <div class="se-card">
        {#if canSwitchCred}
          <div class="se-row se-col">
            <span class="se-fl">{t('凭据来源')}</span>
            {#if narrow}
              <Segmented size="small" options={credOpts} value={credMode} onchange={(v) => { credMode = v; if (v === 'own' && !keys.length) addKeyRow(); }} />
            {:else}
              <HsSeg options={credOpts} value={credMode} onchange={(v) => { credMode = v; if (v === 'own' && !keys.length) addKeyRow(); }} />
            {/if}
          </div>
        {/if}

        {#if credMode === 'hub'}
          <div class="se-row">
            <span class="se-lbl">{t('关联服务')}</span>
            <span class="se-meta">{src.hubLinked?.name || (src.kind === 'vertex' ? 'Vertex AI' : src.hubRef)}</span>
          </div>
        {:else if credMode === 'none' && src.kind === 'ddg'}
          <div class="se-row">
            <span class="se-lbl">{t('鉴权方式')}</span>
            <span class="se-meta">{t('无需 Key（匿名 HTML 检索）')}</span>
          </div>
        {:else}
          <div class="se-row se-col">
            <div class="se-khead">
              <span class="se-fl">{t('专用 API Key 池')}</span>
              <button type="button" class="se-mini" onclick={addKeyRow}>{t('＋ 添加备用 Key')}</button>
            </div>
            {#each keys as item, idx (item.id || idx)}
              <div class="se-krow">
                <input class="se-in mono se-kin" type="password" autocomplete="off" spellcheck="false"
                  bind:value={item.keyInput}
                  placeholder={item.hasKey ? t('已配置（尾号 {tail}），留空则保持不变', { tail: item.keyTail }) : t('粘贴 API Key')} />
                {#if keys.length > 1}
                  <button type="button" class="se-delk" aria-label={t('删除此 Key')} onclick={() => removeKeyRow(idx)}>✕</button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}

        {#if showUrlField}
          <div class="se-row se-col">
            <label class="se-fl" for="se-url">{t('接口地址')}</label>
            <input id="se-url" class="se-in mono" type="url" autocomplete="off" spellcheck="false" bind:value={baseUrl}
              placeholder="https://..." />
          </div>
        {/if}

        {#if src.kind === 'custom' || src.kind === 'searxng'}
          <div class="se-row se-col">
            <span class="se-fl">{t('鉴权头')}</span>
            {#if narrow}
              <Segmented size="small" options={authOpts} value={authStyle} onchange={(v) => (authStyle = v)} />
            {:else}
              <HsSeg options={authOpts} value={authStyle} onchange={(v) => (authStyle = v)} />
            {/if}
          </div>
        {/if}

        <div class="se-row">
          <div class="se-col-tx">
            <span class="se-lbl">{t('使用 Bridge 出站代理')}</span>
          </div>
          {#if narrow}
            <Toggle checked={useProxy} label={t('使用 Bridge 出站代理')} onchange={() => (useProxy = !useProxy)} />
          {:else}
            <SToggle checked={useProxy} label={t('使用 Bridge 出站代理')} onchange={(v) => (useProxy = v)} />
          {/if}
        </div>
      </div>
    </div>

    <!-- 语言路由与搜索模式 -->
    <div class="se-sec">
      <div class="se-sh">{t('语言路由与引擎档位')}</div>
      <div class="se-card">
        {#if look?.()}<div class="se-row"><span class="se-lbl">{t('语言偏好')}</span><Pick label={t('语言偏好')} options={langOpts} value={lang} onchange={(v) => (lang = v)} /></div>
        {:else}<div class="se-row se-col">
          <span class="se-fl">{t('语言偏好')}</span>
          <div class="se-chips" role="radiogroup" aria-label={t('语言偏好')}>
            {#each langOpts as opt (opt.value)}
              <button type="button" role="radio" class="se-chip" class:on={lang === opt.value} aria-checked={lang === opt.value}
                onclick={() => (lang = opt.value)}>{opt.label}</button>
            {/each}
          </div>
        </div>{/if}

        {#if src.modes?.length > 1}
          {#if look?.()}<div class="se-row"><span class="se-lbl">{t('搜索模式 / 型号')}</span><Pick label={t('搜索模式 / 型号')} options={src.modes} value={mode} onchange={(v) => (mode = v)} /></div>
          {:else}<div class="se-row se-col">
            <span class="se-fl">{t('搜索模式 / 型号')}</span>
            <div class="se-chips" role="radiogroup" aria-label={t('搜索模式 / 型号')}>
              {#each src.modes as m (m)}
                <button type="button" role="radio" class="se-chip mono" class:on={mode === m} aria-checked={mode === m}
                  onclick={() => (mode = m)}>{m}</button>
              {/each}
            </div>
          </div>{/if}
        {/if}

        {#if src.enabled && enabledList.length > 1}
          <div class="se-row">
            <span class="se-lbl">{t('主链优先级')} <span class="se-rank">#{enabledIdx + 1}</span></span>
            <div class="se-ord">
              <button type="button" class="se-ord-btn" disabled={enabledIdx <= 0} onclick={() => moveOrder(-1)}>
                <span class="se-oi">{@html SEARCH_ICON.up}</span>{t('上移')}
              </button>
              <button type="button" class="se-ord-btn" disabled={enabledIdx < 0 || enabledIdx >= enabledList.length - 1} onclick={() => moveOrder(1)}>
                <span class="se-oi">{@html SEARCH_ICON.down}</span>{t('下移')}
              </button>
            </div>
          </div>
        {/if}
      </div>
    </div>

    <!-- 实测连通与延迟 -->
    <div class="se-sec">
      <div class="se-sh">{t('连通测试')}</div>
      <div class="se-card">
        <div class="se-row">
          <div class="se-col-tx">
            <span class="se-lbl">{t('测试连接与延迟')}</span>
          </div>
          <button type="button" class="se-probe" disabled={probing} onclick={runProbe}>
            {probing ? t('正在测试…') : t('立即测试')}
          </button>
        </div>
        {#if probeRes}
          <div class="se-pres" class:ok={probeRes.ok} class:fail={!probeRes.ok}>
            {#if probeRes.ok}
              <div class="se-pres-hd">{t('已连接 · {ms} ms · {n} 条结果', { ms: probeRes.ms, n: probeRes.hitsCount || 0 })}</div>
              {#if probeRes.sample?.length}
                <ul class="se-pres-ul">
                  {#each probeRes.sample as hit (hit.url)}
                    <li>{hit.title}</li>
                  {/each}
                </ul>
              {/if}
            {:else}
              <div class="se-pres-hd">{t('测试失败')}{probeRes.ms ? ` · ${probeRes.ms} ms` : ''}</div>
              <div class="se-pres-err">{tr(probeRes.error || '')}</div>
            {/if}
          </div>
        {/if}
      </div>
    </div>

    {#if err}<div class="se-err" role="alert">{err}</div>{/if}

    <div class="se-danger">
      <button type="button" class="se-rm" onclick={removeSource}>{t('移除此搜索源')}</button>
    </div>

    <HubAsk at="search-remove" />
    {#if !narrow}
      <div class="se-foot">
        <button type="button" class="se-btn" onclick={onClose}>{t('取消')}</button>
        <button type="button" class="se-btn primary" disabled={saving} onclick={save}>{saving ? t('保存中…') : t('保存')}</button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .se-body { display: flex; flex-direction: column; gap: 16px; }
  .se-empty { padding: 32px 16px; text-align: center; color: var(--st-muted, var(--i-label2)); font-size: 14px; }
  .se-warn { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 12px;
    background: color-mix(in srgb, var(--pm-warn, var(--i-warn, #d9a441)) 14%, transparent);
    color: var(--text, var(--i-label)); font-size: 13px; line-height: 1.45; }
  .se-warn-tx { flex: 1; min-width: 0; }
  .se-link { flex: none; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; cursor: pointer; }

  .se-sec { display: flex; flex-direction: column; gap: 6px; }
  .se-sh { padding: 0 4px; font-size: 12px; font-weight: 500; color: var(--st-muted, var(--i-label2)); }
  .narrow .se-sh { padding: 0 12px; font-size: 13px; }
  .se-card { border-radius: 14px; background: var(--st-field, var(--i-card));
    box-shadow: inset 0 0 0 1px var(--st-hair, var(--i-sep)); overflow: hidden; }
  .narrow .se-card { border-radius: 18px; }
  .se-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; }
  .se-row + .se-row { border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .se-row.se-col { flex-direction: column; align-items: stretch; gap: 8px; }
  .se-col-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .se-lbl { font-size: 14px; font-weight: 500; color: var(--text, var(--i-label)); }
  .narrow .se-lbl { font-size: 15.5px; }
  .se-fl { font-size: 12.5px; font-weight: 500; color: var(--st-text2, var(--i-label2)); }
  .se-meta { font-size: 13.5px; color: var(--st-text2, var(--i-label2)); }
  .se-rank { margin-left: 6px; font-size: 12px; color: var(--st-muted, var(--i-label2)); font-variant-numeric: tabular-nums; }

  .se-in { width: 100%; height: 38px; padding: 0 11px; box-sizing: border-box; border-radius: 9px;
    border: 1px solid var(--st-line, var(--i-label4)); background: var(--st-surface, var(--i-field));
    color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; outline: none; }
  .se-in:focus { border-color: var(--st-accent, var(--i-accent)); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  .se-khead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .se-mini { border: 0; background: transparent; color: var(--text, var(--i-label)); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; padding: 2px 4px; }
  .se-krow { display: flex; align-items: center; gap: 6px; }
  .se-kin { flex: 1; min-width: 0; }
  .se-delk { width: 32px; height: 32px; flex: none; border: 0; border-radius: 8px; background: var(--st-seg, var(--i-fill3));
    color: var(--st-text2, var(--i-label2)); cursor: pointer; }

  .se-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .se-chip { height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--st-text2, var(--i-label2)); font: inherit; font-size: 12.5px; cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease; }
  .se-chip.on { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent));
    border-color: transparent; font-weight: 500; }

  .se-ord { display: flex; gap: 6px; }
  .se-ord-btn { display: inline-flex; align-items: center; gap: 4px; height: 30px; padding: 0 10px; border-radius: 8px;
    border: 1px solid var(--st-line, var(--i-label4)); background: transparent; color: var(--text, var(--i-label));
    font: inherit; font-size: 12.5px; cursor: pointer; }
  .se-ord-btn:disabled { opacity: .38; cursor: default; }
  .se-oi { width: 14px; height: 14px; display: inline-flex; }
  .se-oi :global(svg) { width: 14px; height: 14px; }

  .se-probe { flex: none; height: 32px; padding: 0 13px; border-radius: 8px; border: 1px solid var(--st-line, var(--i-label4));
    background: var(--st-surface, var(--i-fill3)); color: var(--text, var(--i-label)); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
  .se-probe:disabled { opacity: .5; cursor: default; }
  .se-pres { margin: 0 14px 12px; padding: 10px 12px; border-radius: 10px; font-size: 12.5px; line-height: 1.45; }
  .se-pres.ok { background: color-mix(in srgb, var(--i-ok, #4f8a5b) 14%, transparent); color: var(--text, var(--i-label)); }
  .se-pres.fail { background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent); color: var(--text, var(--i-label)); }
  .se-pres-hd { font-weight: 600; margin-bottom: 4px; }
  .se-pres-ul { margin: 4px 0 0; padding-left: 16px; color: var(--st-text2, var(--i-label2)); }
  .se-pres-err { color: var(--pm-red, var(--i-red, #e2725f)); word-break: break-word; }

  .se-err { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--pm-red, var(--i-red, #e2725f)) 14%, transparent);
    color: var(--pm-red, var(--i-red, #e2725f)); font-size: 13px; }
  .se-danger { display: flex; justify-content: flex-start; padding-top: 2px; }
  .se-rm { border: 0; background: transparent; color: var(--pm-red, var(--i-red, #e2725f)); font: inherit; font-size: 13.5px; font-weight: 500; padding: 6px 4px; cursor: pointer; }

  .se-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--st-hair, var(--i-sep)); }
  .se-btn { height: 34px; padding: 0 16px; border-radius: 9px; border: 1px solid var(--st-line, var(--i-label4));
    background: transparent; color: var(--text, var(--i-label)); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; }
  .se-btn.primary { background: var(--st-primary, var(--i-accent)); color: var(--st-primary-ink, var(--i-on-accent)); border-color: transparent; }
  .se-btn:disabled { opacity: .45; cursor: default; }
</style>
