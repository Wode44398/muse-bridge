<script>
  // 模型中心 › 搜索资源主视图（挂载于 HubHome 的第二页签，兼容桌面与手机双外壳）。
  //   shell='desk'：复用 --hh-* / --dsk-* 令牌、DSwitch、滑动筛选条、轻量锚定弹出菜单；
  //   shell='ios' ：复用 --i-* 令牌、ios27/Toggle、ios27/Segmented、ios27/MorphMenu。
  import { flushSync, onMount, tick, untrack } from 'svelte';
  import BrandLogo from '../BrandLogo.svelte';
  import AgentStack from '../AgentStack.svelte';
  import DSwitch from '../../../desktop/kit/DSwitch.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import MorphMenu from '../../ios27/MorphMenu.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import { openHubSheet } from '../../../lib/modelHub.svelte.js';
  import {
    hubSearch, loadHubSearch, updateSearchSource, reorderSearchSources, probeAllSearchSources,
    updateSearchBudget, effectiveChain, langLabel, cacheLabel, fetchModeLabel, scopeLabel,
    healthTag, agentSummary,
  } from '../../../lib/modelHubSearch.svelte.js';
  import { cp, loadProviders, canUseCustomApi } from '../../../lib/claudeProviders.svelte.js';
  import { uiAlert } from '../../../lib/dialogs.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { reduced } from '../../../lib/motion.js';
  import { SEARCH_ICON, searchKindIcon } from './searchIcons.js';
  import { t, tr } from '../../../lib/i18n.js';

  // shell='look'：新设置外壳。这里只画搜索源一节（按语言看顺序、拖着排），接管、预算、抓取、共享都是清单里的行
  let { shell = 'desk', kit: K = null, phone = false, ops = null } = $props();   // ops：新外壳里启停与次序走设置唯一的写入口（settings/panels/ops.js）
  const look = untrack(() => shell) === 'look';
  const desk = $derived(shell !== 'ios');

  let view = $state('all');        // 'all' | 'zh' | 'en'
  let pend = $state({});           // sourceId / 'shareMembers' → 乐观目标值
  let dragId = $state('');         // 正在拖拽排序的搜索源 id
  let dragDy = $state(0);
  let dragging = $state(false);
  let localOrder = $state([]);     // 拖拽进行中的实时顺序 id[]
  let listEl = $state(null);

  // 锚定菜单状态（查询结果缓存 / 网页正文抓取）
  let menuKind = $state('');       // '' | 'cache' | 'fetch'
  let cacheBtn = $state(null);
  let fetchBtn = $state(null);
  let deskMenuOpen = $state('');   // 桌面端轻量锚定弹层

  onMount(() => {
    loadHubSearch();
    if (!cp.ok && canUseCustomApi()) loadProviders();
    const onDocDown = (e) => {
      if (deskMenuOpen && !e.target?.closest?.('.hs-pop-wrap')) deskMenuOpen = '';
    };
    const onKey = (e) => { if (e.key === 'Escape') { deskMenuOpen = ''; menuKind = ''; } };
    document.addEventListener('pointerdown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  });

  // 新外壳：次序已发出、还没有结果时照新的摆，结果写在挪动的那一行上
  let moved = $state('');
  const ord = $derived(look ? ops.at('order') : null);
  // 按顺序拆分启用源（可拖拽）与已停用源（沉底）
  const orderedAll = $derived.by(() => {
    const ids = dragging && localOrder.length ? localOrder : ord && ['saving', 'waiting'].includes(ord.state) ? ord.value : null;
    if (ids) {
      const byId = new Map(hubSearch.sources.map((s) => [s.id, s]));
      return ids.map((id) => byId.get(id)).filter(Boolean);
    }
    return hubSearch.sources;
  });
  const enabledSources = $derived(orderedAll.filter((s) => s.enabled));
  const disabledSources = $derived(orderedAll.filter((s) => !s.enabled));
  const previewChain = $derived(view === 'all' ? [] : effectiveChain(hubSearch.sources, view));
  const displayEnabled = $derived(view === 'all' ? enabledSources : previewChain);

  // 桌面筛选条滑块测量
  const VIEWS = $derived([
    { value: 'all', label: t('全部源') },
    { value: 'zh', label: t('中文顺序') },
    { value: 'en', label: t('英文顺序') },
  ]);
  let stripEl = $state(null);
  let tx = $state(0);
  let tw = $state(0);
  let tOn = $state(false);
  function measureStrip() {
    if (!stripEl) return;
    const el = stripEl.querySelector(`[data-v="${view}"]`);
    if (!el) return;
    tx = el.offsetLeft;
    tw = el.offsetWidth;
    if (!tOn) requestAnimationFrame(() => requestAnimationFrame(() => { tOn = true; }));
  }
  $effect(() => { view; desk; untrack(() => tick().then(measureStrip)); });
  $effect(() => {
    const el = stripEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureStrip);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // —— 启停搜索源 ——
  async function toggleSource(src, nextVal) {
    if (src.id in pend) return;
    pend = { ...pend, [src.id]: nextVal };
    try {
      await updateSearchSource(src.id, { enabled: nextVal });
    } catch (e) {
      uiAlert(e?.message || t('更新失败'), { type: 'error' });
    } finally {
      const copy = { ...pend };
      delete copy[src.id];
      pend = copy;
    }
  }

  async function toggleShareMembers(nextVal) {
    if ('shareMembers' in pend) return;
    pend = { ...pend, shareMembers: nextVal };
    try {
      await updateSearchBudget({ shareMembers: nextVal });
    } catch (e) {
      uiAlert(e?.message || t('更新失败'), { type: 'error' });
    } finally {
      const copy = { ...pend };
      delete copy.shareMembers;
      pend = copy;
    }
  }

  // —— 全部测速 ——
  async function runProbeAll() {
    if (hubSearch.probingAll) return;
    try {
      const res = await probeAllSearchSources();
      const list = res?.results || [];
      if (!list.length) { showToast(t('暂无可测速的已启用搜索源')); return; }
      const okN = list.filter((x) => x.ok).length;
      showToast(t('测速完成：{ok}/{total} 个可用', { ok: okN, total: list.length }));
    } catch (e) {
      uiAlert(e?.message || t('测速失败'), { type: 'error' });
    }
  }

  // —— 拖拽排序（仅「全部源」视图下的启用项，带实时换位与 FLIP 补间） ——
  let dragCtx = null;
  function startDrag(e, src) {
    if (view !== 'all' || !src.enabled || enabledSources.length < 2 || (look && ops.at('order').disabled)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const row = e.currentTarget.closest('[data-sid]');
    if (!row || !listEl) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    localOrder = orderedAll.map((s) => s.id);   // 前一次还没有结果时，在它上面接着排
    dragId = src.id;
    dragDy = 0;
    dragging = true;
    dragCtx = { pointerId: e.pointerId, lastY: e.clientY, startOrder: [...localOrder] };
  }

  function moveDrag(e) {
    if (!dragCtx || e.pointerId !== dragCtx.pointerId || !listEl) return;
    const stepDy = e.clientY - dragCtx.lastY;
    dragCtx.lastY = e.clientY;
    dragDy += stepDy;
    flushSync();   // 下面按画面上的位置量，先让它跟上手

    const getRows = () => [...listEl.querySelectorAll('[data-sid][data-en="1"]')];
    // 循环处理快速拖动跨越多行的情况
    let guard = 0;
    while (guard++ < 12) {
      const rows = getRows();
      const idx = rows.findIndex((el) => el.dataset.sid === dragId);
      if (idx < 0) break;
      const curRect = rows[idx].getBoundingClientRect();
      const curMid = curRect.top + curRect.height / 2;
      let swapIdx = -1;
      if (idx > 0) {
        const prevRect = rows[idx - 1].getBoundingClientRect();
        if (curMid < prevRect.top + prevRect.height / 2) swapIdx = idx - 1;
      }
      if (swapIdx < 0 && idx < rows.length - 1) {
        const nextRect = rows[idx + 1].getBoundingClientRect();
        if (curMid > nextRect.top + nextRect.height / 2) swapIdx = idx + 1;
      }
      if (swapIdx < 0) break;

      const targetId = rows[swapIdx].dataset.sid;
      const beforeTop = new Map(rows.map((el) => [el.dataset.sid, el.getBoundingClientRect().top]));
      const next = [...localOrder];
      const a = next.indexOf(dragId);
      const b = next.indexOf(targetId);
      if (a < 0 || b < 0) break;
      [next[a], next[b]] = [next[b], next[a]];
      localOrder = next;

      // 立即补偿偏移量，再做邻居 FLIP 动画
      // 换一次位，自己在版面里挪了对方那么高；从偏移里扣掉，画面上才停在手底下
      const deltaH = rows[swapIdx].getBoundingClientRect().height * (swapIdx > idx ? 1 : -1);
      dragDy -= deltaH;
      flushSync();   // 下一圈要按换过的位置量；不先落到画面上，会把同一对来回换十几次，等于没换
      if (!reduced()) {
        tick().then(() => {
          if (!listEl) return;
          for (const el of getRows()) {
            const id = el.dataset.sid;
            if (id === dragId) continue;
            const oldT = beforeTop.get(id);
            if (oldT == null) continue;
            const diff = oldT - el.getBoundingClientRect().top;
            if (Math.abs(diff) > 1) {
              el.animate([{ transform: `translateY(${diff}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
            }
          }
        });
      }
    }
  }

  async function endDrag(e) {
    if (!dragCtx || e.pointerId !== dragCtx.pointerId) return;
    const { startOrder } = dragCtx;
    const finalOrder = [...localOrder], id = dragId;
    dragCtx = null;
    dragging = false;
    dragId = '';
    dragDy = 0;
    if (look) { if (finalOrder.join(',') !== startOrder.join(',')) { moved = id; ops.set('order', '', finalOrder); } localOrder = []; return; }
    if (finalOrder.join(',') !== startOrder.join(',')) {
      try {
        await reorderSearchSources(finalOrder);
      } catch (err) {
        uiAlert(err?.message || t('排序保存失败'), { type: 'error' });
      }
    }
    localOrder = [];
  }

  // —— 副行摘要 ——
  function sourceSub(src) {
    if (hubSearch.probingIds[src.id]) return { text: t('正在测试连通性…'), warn: false };
    if (src.health === 'hub_off' || src.health === 'hub_missing' || src.health === 'tp_key' || src.health === 'no_key') {
      return { text: tr(src.healthNote || ''), warn: true };
    }
    if (src.health === 'cooldown' || src.health === 'error') {
      return { text: tr(src.healthNote || src.stats?.lastError || ''), warn: true };
    }
    const parts = [];
    if (src.credMode === 'hub') parts.push(src.hubLinked?.name ? t('复用 {name}', { name: src.hubLinked.name }) : t('复用模型中心'));
    else if (src.credMode === 'none') parts.push(t('无需 Key'));
    else parts.push(t('专用 Key'));
    parts.push(langLabel(src.lang));
    if (src.stats?.lastMs > 0 && src.stats?.ok > 0) parts.push(`${src.stats.lastMs}ms`);
    return { text: parts.join(' · '), warn: false };
  }

  // —— Agent 行数据 ——
  const AGENT_ROWS = $derived([
    { key: 'claude', agent: 'claude', name: 'Claude Code', cfg: hubSearch.agents.claude },
    { key: 'codex', agent: 'codex', name: 'Codex', cfg: hubSearch.agents.codex },
    { key: 'agy', agent: 'agy', name: 'Antigravity', cfg: hubSearch.agents.agy },
    { key: 'dimensio', agent: 'dimensio', name: 'dimensio', cfg: hubSearch.agents.dimensio },
  ]);

  function agentTag(row) {
    if (row.key === 'dimensio') return row.cfg?.enabled ? { text: t('已启用'), tone: 'on' } : { text: t('已关闭'), tone: 'mute' };
    const sc = row.cfg?.scope || 'non_native';
    return { text: scopeLabel(sc), tone: sc === 'off' ? 'mute' : 'on' };
  }

  // —— 预算与下拉项 ——
  const cacheItems = $derived([
    { label: t('关闭'), value: 0 },
    { label: t('5 分钟'), value: 5 },
    { label: t('15 分钟'), value: 15 },
    { label: t('1 小时'), value: 60 },
  ]);
  const fetchItems = $derived([
    { label: t('仅用搜索摘要'), value: 'snippet' },
    { label: t('摘要过短时抓取正文'), value: 'short' },
    { label: t('交由侧边浏览器'), value: 'browser' },
  ]);

  async function pickCache(min) {
    menuKind = ''; deskMenuOpen = '';
    if (hubSearch.budget.cacheMin === min) return;
    try { await updateSearchBudget({ cacheMin: min }); }
    catch (e) { uiAlert(e?.message || t('更新失败'), { type: 'error' }); }
  }
  async function pickFetch(mode) {
    menuKind = ''; deskMenuOpen = '';
    if (hubSearch.budget.fetchMode === mode) return;
    try { await updateSearchBudget({ fetchMode: mode }); }
    catch (e) { uiAlert(e?.message || t('更新失败'), { type: 'error' }); }
  }

  const budgetSub = $derived(t('最多 {n} 条 · 单条 {c} 字 · 超时 {s} 秒', {
    n: hubSearch.budget.maxResults, c: hubSearch.budget.maxChars, s: hubSearch.budget.timeoutSec,
  }));
  const shareMembersOn = $derived(pend.shareMembers ?? !!hubSearch.budget.shareMembers);

  const morphItems = $derived(
    menuKind === 'cache'
      ? cacheItems.map((it) => ({ label: it.label, checked: hubSearch.budget.cacheMin === it.value, onclick: () => pickCache(it.value) }))
      : menuKind === 'fetch'
        ? fetchItems.map((it) => ({ label: it.label, checked: hubSearch.budget.fetchMode === it.value, onclick: () => pickFetch(it.value) }))
        : []
  );

  function swLabel(node, label) {
    const set = (l) => node.querySelector('[role="switch"]')?.setAttribute('aria-label', l || '');
    set(label);
    return { update: set };
  }
  const guardSw = (key) => (e) => { if (key in pend) { e.stopPropagation(); e.preventDefault(); } };
</script>

{#snippet chev()}
  {#if desk}
    <svg class="hs-chev" viewBox="0 0 6 10" width="6" height="10" aria-hidden="true"><path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
  {:else}
    <span class="hs-chev" aria-hidden="true"><Sym name="chevron.right" weight={600} size={13} /></span>
  {/if}
{/snippet}

{#snippet sourceRow(src, idx, canDrag)}
  {@const tag = healthTag(src)}
  {@const sub = sourceSub(src)}
  {@const on = pend[src.id] ?? src.enabled}
  {@const isDrag = dragId === src.id}
  <div class="hs-row" class:off={!src.enabled} class:dragging={isDrag}
    data-sid={src.id} data-en={src.enabled ? '1' : '0'}
    style:transform={isDrag ? `translateY(${dragDy}px)` : null}>
    <button type="button" class="hs-hit" aria-label={t('配置 {name}', { name: src.name })}
      onclick={() => openHubSheet({ type: 'search-edit', id: src.id })}></button>

    {#if canDrag && enabledSources.length > 1}
      <button type="button" class="hs-grip" aria-label={t('拖动调整 {name} 的优先级', { name: src.name })}
        onpointerdown={(e) => startDrag(e, src)} onpointermove={moveDrag} onpointerup={endDrag} onpointercancel={endDrag}>
        {@html SEARCH_ICON.grip}
      </button>
    {:else if view !== 'all' && src.enabled}
      <span class="hs-rank" aria-hidden="true">{idx + 1}</span>
    {/if}

    {#if desk}
      {#if src.category === 'hub' && src.logo}
        <span class="hs-lead" class:off={!src.enabled}><BrandLogo logo={src.logo} name={src.name} size={36} /></span>
      {:else}
        <span class="hs-lead hs-ico" class:off={!src.enabled} aria-hidden="true">{@html searchKindIcon(src.kind)}</span>
      {/if}
    {/if}

    <span class="hs-main">
      <span class="hs-name">{src.name}</span>
      <span class="hs-sub">
        {#if tag}<span class="hs-tag hs-tin {tag.tone}">{tag.text}</span>{/if}
        <span class="hs-subt" class:warn={sub.warn}>{sub.text}</span>
      </span>
    </span>

    <span class="hs-end">
      {#if tag}<span class="hs-tag hs-tout {tag.tone}">{tag.text}</span>{/if}
      <span class="hs-sw">
        {#if desk}
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <span onclickcapture={guardSw(src.id)} use:swLabel={t('启用 {name}', { name: src.name })}>
            <DSwitch checked={on} onchange={(v) => toggleSource(src, v)} />
          </span>
        {:else}
          <Toggle checked={on} label={t('启用 {name}', { name: src.name })} onchange={() => toggleSource(src, !on)} />
        {/if}
      </span>
      {@render chev()}
    </span>
  </div>
{/snippet}

{#snippet lookRow(src, idx, canDrag)}
  {@const tag = healthTag(src)}
  {@const sub = sourceSub(src)}
  {@const said = tag && tag.tone !== 'on' && src.enabled ? tag.text : ''}
  {@const isDrag = dragId === src.id}
  {@const own = ops.at('source', src.id)}
  {@const op = !own.state && moved === src.id && ord.state ? { ...own, state: ord.state, error: ord.error, onretry: ord.onretry, onrecheck: ord.onrecheck } : own}
  <div class="hs-row hs-lkr" class:dragging={isDrag} data-sid={src.id} data-en={src.enabled ? '1' : '0'} style:transform={isDrag ? `translateY(${dragDy}px)` : null}>
    <K.Row label={src.name} sub={phone && said ? said + ' · ' + sub.text : sub.text} value={phone ? '' : said} tone={said ? 'warn' : ''} off={!src.enabled} stale={own.stale} name={t('配置 {name}', { name: src.name })}
      state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck}
      chev="go" onclick={() => openHubSheet({ type: 'search-edit', id: src.id })}>
      {#snippet lead()}
        {#if canDrag && enabledSources.length > 1}<button type="button" class="hs-lkg" aria-label={t('拖动调整 {name} 的优先级', { name: src.name })} onpointerdown={(e) => startDrag(e, src)} onpointermove={moveDrag} onpointerup={endDrag} onpointercancel={endDrag}>{@html SEARCH_ICON.grip}</button>
        {:else if view !== 'all' && src.enabled}<span class="hs-lkn">{idx + 1}</span>
        {:else if src.category === 'hub' && src.logo}<BrandLogo plain logo={src.logo} name={src.name} size={20} />
        {:else}<span class="hs-lki">{@html searchKindIcon(src.kind)}</span>{/if}
      {/snippet}
      {#snippet trail()}<K.Switch on={own.on} state={own.state} disabled={own.disabled} label={t('启用 {name}', { name: src.name })} onchange={(v) => ops.set('source', src.id, v)} />{/snippet}
    </K.Row>
  </div>
{/snippet}

{#if look}
<div class="hs hsl">
  {#if hubSearch.sources.length > 1}<div class="hs-lkbar"><K.Seg options={VIEWS} value={view} label={t('按语言查看顺序')} onchange={(v) => { view = v; }} /></div>{/if}
  <div bind:this={listEl}>
    {#if !hubSearch.ok && !hubSearch.err}{#each { length: 3 } as _, i (i)}<K.Row loading />{/each}
    {:else}
      {#each displayEnabled as src, i (src.id)}{@render lookRow(src, i, view === 'all')}{:else}<K.Empty text={view === 'all' ? t('暂无已启用的搜索源') : t('当前语言下暂无可用搜索源')} />{/each}
      {#if view === 'all'}{#each disabledSources as src, i (src.id)}{@render lookRow(src, i, false)}{/each}{/if}
    {/if}
  </div>
</div>
{:else}
<div class="hs" class:desk class:ios={!desk}>
  {#if hubSearch.err}
    <div class="hs-note" role="status">
      <span class="hs-note-tx">{hubSearch.err}</span>
      <button type="button" class="hs-go" onclick={() => loadHubSearch(true)}>{t('重试')}</button>
    </div>
  {/if}

  <!-- 顶栏：轻量视图筛选 + 批量测速 / 试搜 / 添加搜索源 -->
  <div class="hs-bar">
    <div class="hs-strip" bind:this={stripEl} role="radiogroup" aria-label={t('按语言查看顺序')}>
      <span class="hs-thumb" class:ready={tw > 0} class:anim={tOn} style:transform={`translateX(${tx}px)`} style:width={tw + 'px'} aria-hidden="true"></span>
      {#each VIEWS as item (item.value)}
        <button type="button" role="radio" class="hs-chip" class:sel={view === item.value} aria-checked={view === item.value}
          data-v={item.value} onclick={() => (view = item.value)}>{item.label}</button>
      {/each}
    </div>

    <div class="hs-acts">
      <button type="button" class="hs-sec" disabled={hubSearch.probingAll} onclick={runProbeAll}>
        <span class="hs-bi" class:spin={hubSearch.probingAll} aria-hidden="true">{@html SEARCH_ICON.bolt}</span>
        <span>{hubSearch.probingAll ? t('测速中…') : t('全部测速')}</span>
      </button>
      <button type="button" class="hs-sec" onclick={() => openHubSheet({ type: 'search-sim' })}>
        <span class="hs-bi" aria-hidden="true">{@html SEARCH_ICON.play}</span>
        <span>{t('测试搜索')}</span>
      </button>
      <button type="button" class="hs-add" onclick={() => openHubSheet({ type: 'search-add' })}>
        <span class="hs-bi" aria-hidden="true">{@html SEARCH_ICON.plus}</span>
        <span class="hs-addt">{t('添加搜索源')}</span>
      </button>
    </div>
  </div>

  <!-- 中文/英文视图的实时回退链预览 -->
  {#if view !== 'all'}
    <div class="hs-chain" role="status">
      <span class="hs-chain-lb">{view === 'zh' ? t('中文查询链') : t('英文查询链')}</span>
      {#if previewChain.length}
        <span class="hs-chain-seq">
          {#each previewChain as s, i (s.id)}
            {#if i > 0}<span class="hs-arrow" aria-hidden="true">→</span>{/if}
            <span class="hs-chain-item">{i + 1}. {s.name}</span>
          {/each}
        </span>
      {:else}
        <span class="hs-chain-empty">{t('当前语言下暂无可用搜索源')}</span>
      {/if}
    </div>
  {/if}

  <!-- 第一组：搜索源与优先级 -->
  <section class="hs-grp">
    <div class="hs-ghead">
      <h3 class="hs-glabel">{t('搜索源与优先级')}</h3>
    </div>
    <div class="hs-card" bind:this={listEl}>
      {#if hubSearch.loading && !hubSearch.ok}
        <div class="hs-empty-msg">{t('正在加载搜索源…')}</div>
      {:else if !displayEnabled.length && !disabledSources.length}
        <div class="hs-empty-msg">
          <span>{t('暂无搜索源')}</span>
          <button type="button" class="hs-go" onclick={() => openHubSheet({ type: 'search-add' })}>{t('添加搜索源')}</button>
        </div>
      {:else}
        {#each displayEnabled as src, i (src.id)}
          {@render sourceRow(src, i, view === 'all')}
        {/each}
        {#if !displayEnabled.length}
          <div class="hs-empty-msg">{t('暂无已启用的搜索源')}</div>
        {/if}
        {#if view === 'all' && disabledSources.length}
          <div class="hs-div">{t('已停用 · 不参与路由')}</div>
          {#each disabledSources as src, i (src.id)}
            {@render sourceRow(src, i, false)}
          {/each}
        {/if}
      {/if}
    </div>
  </section>

  <!-- 第二组：各 Agent 搜索接管 -->
  <section class="hs-grp">
    <h3 class="hs-glabel">{t('各 agent 搜索接管')}</h3>
    <div class="hs-card">
      {#each AGENT_ROWS as row (row.key)}
        {@const tag = agentTag(row)}
        <div class="hs-row">
          <button type="button" class="hs-hit" aria-label={t('配置 {name} 搜索接管', { name: row.name })}
            onclick={() => openHubSheet({ type: 'search-agent', agent: row.key })}></button>
          {#if desk}
            <span class="hs-lead hs-ag-box"><AgentStack agents={[row.agent]} size={22} quiet /></span>
          {/if}
          <span class="hs-main">
            <span class="hs-name">{row.name}</span>
            <span class="hs-sub">
              <span class="hs-tag hs-tin {tag.tone}">{tag.text}</span>
              <span class="hs-subt">{agentSummary(row.key, row.cfg, hubSearch.sources)}</span>
            </span>
          </span>
          <span class="hs-end">
            <span class="hs-tag hs-tout {tag.tone}">{tag.text}</span>
            {@render chev()}
          </span>
        </div>
      {/each}
    </div>
  </section>

  <!-- 第三组：预算与抓取 -->
  <section class="hs-grp">
    <h3 class="hs-glabel">{t('预算与抓取')}</h3>
    <div class="hs-card hs-card-overflow">
      <!-- 单次返回与超时预算 -->
      <div class="hs-row">
        <button type="button" class="hs-hit" aria-label={t('单次返回与超时预算')}
          onclick={() => openHubSheet({ type: 'search-budget' })}></button>
        {#if desk}<span class="hs-lead hs-ico" aria-hidden="true">{@html SEARCH_ICON.sliders}</span>{/if}
        <span class="hs-main">
          <span class="hs-name">{t('单次返回与超时预算')}</span>
          <span class="hs-sub"><span class="hs-subt">{budgetSub}</span></span>
        </span>
        <span class="hs-end">{@render chev()}</span>
      </div>

      <!-- 查询结果缓存 -->
      <div class="hs-row hs-pop-wrap">
        <button type="button" class="hs-hit" bind:this={cacheBtn} aria-label={t('查询结果缓存')}
          onclick={() => { if (desk) deskMenuOpen = deskMenuOpen === 'cache' ? '' : 'cache'; else menuKind = menuKind === 'cache' ? '' : 'cache'; }}></button>
        {#if desk}<span class="hs-lead hs-ico" aria-hidden="true">{@html SEARCH_ICON.clock}</span>{/if}
        <span class="hs-main">
          <span class="hs-name">{t('查询结果缓存')}</span>        </span>
        <span class="hs-end">
          <span class="hs-val">{cacheLabel(hubSearch.budget.cacheMin)}</span>
          {@render chev()}
        </span>
        {#if desk && deskMenuOpen === 'cache'}
          <div class="hs-pop" role="menu">
            {#each cacheItems as it (it.value)}
              <button type="button" role="menuitemradio" class="hs-pop-item" class:on={hubSearch.budget.cacheMin === it.value}
                aria-checked={hubSearch.budget.cacheMin === it.value} onclick={() => pickCache(it.value)}>
                <span>{it.label}</span>
                {#if hubSearch.budget.cacheMin === it.value}<span class="hs-chk">✓</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <!-- 网页正文抓取 -->
      <div class="hs-row hs-pop-wrap">
        <button type="button" class="hs-hit" bind:this={fetchBtn} aria-label={t('网页正文抓取')}
          onclick={() => { if (desk) deskMenuOpen = deskMenuOpen === 'fetch' ? '' : 'fetch'; else menuKind = menuKind === 'fetch' ? '' : 'fetch'; }}></button>
        {#if desk}<span class="hs-lead hs-ico" aria-hidden="true">{@html SEARCH_ICON.doc}</span>{/if}
        <span class="hs-main">
          <span class="hs-name">{t('网页正文抓取')}</span>        </span>
        <span class="hs-end">
          <span class="hs-val">{fetchModeLabel(hubSearch.budget.fetchMode)}</span>
          {@render chev()}
        </span>
        {#if desk && deskMenuOpen === 'fetch'}
          <div class="hs-pop wide" role="menu">
            {#each fetchItems as it (it.value)}
              <button type="button" role="menuitemradio" class="hs-pop-item" class:on={hubSearch.budget.fetchMode === it.value}
                aria-checked={hubSearch.budget.fetchMode === it.value} onclick={() => pickFetch(it.value)}>
                <span>{it.label}</span>
                {#if hubSearch.budget.fetchMode === it.value}<span class="hs-chk">✓</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <!-- 共享给成员 -->
      <div class="hs-row">
        {#if desk}<span class="hs-lead hs-ico" aria-hidden="true">{@html SEARCH_ICON.users}</span>{/if}
        <span class="hs-main">
          <span class="hs-name">{t('与成员共享')}</span>        </span>
        <span class="hs-end">
          <span class="hs-sw">
            {#if desk}
              <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
              <span onclickcapture={guardSw('shareMembers')} use:swLabel={t('与成员共享')}>
                <DSwitch checked={shareMembersOn} onchange={(v) => toggleShareMembers(v)} />
              </span>
            {:else}
              <Toggle checked={shareMembersOn} label={t('与成员共享')} onchange={() => toggleShareMembers(!shareMembersOn)} />
            {/if}
          </span>
        </span>
      </div>
    </div>
  </section>

  {#if !desk}
    <MorphMenu
      open={!!menuKind}
      anchor={menuKind === 'cache' ? cacheBtn : fetchBtn}
      items={morphItems}
      width={260}
      onclose={() => (menuKind = '')}
    />
  {/if}
</div>
{/if}

<style>
  :global(.look .lk-flow > .tabs + .lk-sec:has(.hsl)) { margin-top: 14px; }
  .hsl { --text: var(--lk-ink); color: inherit; font: inherit; container: none; }
  .hs-lkbar { padding: 2px 0 10px; }
  .hs-row.hs-lkr { display: block; min-height: 0; padding: 0; }
  .hs-lkr.dragging { background: var(--lk-raise); box-shadow: var(--lk-shadow); border-radius: 10px; }
  .hs-lkg { pointer-events: auto; display: grid; place-items: center; width: 34px; height: 44px; margin: 0 -7px; color: var(--lk-ink3); cursor: grab; touch-action: none; }
  .hs-lkg :global(svg) { width: 16px; height: 16px; }
  .hs-lkn { font-size: 13px; font-variant-numeric: tabular-nums; color: var(--lk-ink2); }
  .hs-lki { display: grid; }
  .hs-lki :global(svg) { width: 20px; height: 20px; }

  .hs { container: hs / inline-size; color: var(--hh-ink); font-family: var(--hh-font); }

  /* 顶栏 */
  .hs-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
  .hs-strip { position: relative; display: flex; gap: 2px; flex: 0 1 auto; }
  .hs-chip { position: relative; z-index: 1; height: 34px; padding: 0 10px; border: 0; border-radius: 999px; background: transparent;
    color: var(--hh-ink2); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap;
    transition: color 180ms ease; }
  .ios .hs-chip { font-size: 13.5px; }
  .hs-chip.sel { color: var(--hh-ink); }
  .hs-thumb { position: absolute; left: 0; top: 0; z-index: 0; height: 34px; border-radius: 999px;
    background: color-mix(in srgb, var(--hh-ink) 10%, transparent); opacity: 0; pointer-events: none; }
  .hs-thumb.ready { opacity: 1; }
  .hs-thumb.anim { transition: transform 240ms cubic-bezier(.2, 0, 0, 1), width 240ms cubic-bezier(.2, 0, 0, 1); }

  .hs-acts { display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; }
  .hs-sec, .hs-add { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 34px; padding: 0 11px;
    border-radius: 999px; border: 0; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap;
    transition: transform 90ms ease, opacity 140ms ease, background-color 140ms ease; }
  .hs-sec { background: color-mix(in srgb, var(--hh-ink) 7%, transparent); color: var(--hh-ink); }
  .hs-sec:disabled { opacity: .5; cursor: default; }
  @media (hover: hover) { .hs-sec:hover:not(:disabled) { background: color-mix(in srgb, var(--hh-ink) 12%, transparent); } }
  .hs-add { background: var(--hh-accent); color: var(--hh-on-accent); padding: 0 13px 0 10px; }
  @media (hover: hover) { .hs-add:hover { opacity: .88; } }
  .hs-sec:active:not(:disabled), .hs-add:active { transform: scale(.96); }
  @container hs (max-width: 440px) {
    .hs-acts { width: 100%; }
    .hs-add { flex: 1; }
  }
  .hs-bi { width: 15px; height: 15px; display: inline-flex; }
  .hs-bi :global(svg) { width: 15px; height: 15px; display: block; }
  .hs-bi.spin :global(svg) { animation: hs-pulse 900ms ease-in-out infinite; }
  @keyframes hs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }

  /* 回退链预览条 */
  .hs-chain { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 14px; padding: 9px 14px;
    border-radius: 12px; background: color-mix(in srgb, var(--hh-ink) 5%, transparent); font-size: 12.5px; color: var(--hh-ink2); }
  .ios .hs-chain { border-radius: 14px; padding: 10px 14px; font-size: 13px; }
  .hs-chain-lb { font-weight: 600; color: var(--hh-ink); }
  .hs-chain-seq { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 5px; }
  .hs-chain-item { color: var(--hh-ink); font-variant-numeric: tabular-nums; }
  .hs-arrow { color: var(--hh-ink3); }
  .hs-chain-empty { color: var(--hh-warn); }

  /* 分组与卡片 */
  .hs-grp { margin-bottom: 24px; }
  .hs-ghead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .hs-glabel { margin: 0; font: inherit; }
  .desk .hs-glabel { margin: 0 12px 8px; font-size: var(--dsk-fs-sm, 12px); font-weight: 500; color: var(--hh-ink3); }
  .ios .hs-glabel { padding: 0 16px 8px; font-size: 13px; font-weight: 500; letter-spacing: .2px; color: var(--hh-ink2); }
  .hs-card { position: relative; overflow: hidden; background: var(--hh-card); }
  .hs-card.hs-card-overflow { overflow: visible; }
  .hs-card::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: var(--hh-edge); pointer-events: none; z-index: 2; }
  .desk .hs-card { border-radius: 12px; }
  .ios .hs-card { border-radius: 18px; }

  /* 行 */
  .hs-row { position: relative; display: flex; align-items: center; }
  .desk .hs-row { min-height: 54px; padding: 8px 14px; gap: 11px; }
  .ios .hs-row { min-height: 54px; padding: 0 16px; gap: 12px; }
  .hs-row + .hs-row::before { content: ''; position: absolute; top: 0; height: 1px; background: var(--hh-sep); pointer-events: none; z-index: 1; }
  .desk .hs-row + .hs-row::before { left: 14px; right: 14px; }
  .ios .hs-row + .hs-row::before { left: 16px; right: 16px; }
  .hs-row.dragging { z-index: 6; background: var(--hh-card); border-radius: 10px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, .24), inset 0 0 0 1px color-mix(in srgb, var(--hh-ink) 18%, transparent); }
  .hs-hit { position: absolute; inset: 0; z-index: 0; width: 100%; border: 0; padding: 0; background: transparent; cursor: pointer;
    transition: background-color 200ms ease; }
  .hs-hit:active { background: var(--hh-press); }
  @media (hover: hover) { .desk .hs-hit:hover { background: var(--hh-hover); } }

  .hs-grip { position: relative; z-index: 2; flex: none; width: 24px; height: 32px; margin-left: -4px; padding: 0; border: 0; border-radius: 6px;
    display: grid; place-items: center; background: transparent; color: var(--hh-ink3); cursor: grab; touch-action: none; }
  .hs-grip:active { cursor: grabbing; color: var(--hh-ink); }
  .hs-grip :global(svg) { width: 16px; height: 16px; }
  .hs-rank { position: relative; z-index: 1; flex: none; width: 20px; text-align: center; font-size: 12px; font-weight: 600;
    color: var(--hh-ink3); font-variant-numeric: tabular-nums; pointer-events: none; }

  .hs-lead, .hs-main, .hs-end { position: relative; z-index: 1; pointer-events: none; }
  .hs-lead { flex: none; display: flex; }
  .hs-lead.off { opacity: .45; }
  .hs-ico { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 28%;
    background: var(--st-seg); box-shadow: inset 0 0 0 1px var(--st-hair); color: var(--hh-ink); }
  .hs-ico :global(svg) { width: 54%; height: 54%; }
  .hs-ag-box { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 28%;
    background: var(--st-seg); box-shadow: inset 0 0 0 1px var(--st-hair); }

  .hs-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .ios .hs-main { padding: 11px 0; }
  .hs-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--hh-ink); }
  .desk .hs-name { font-size: var(--dsk-fs-body, 14px); line-height: 1.35; font-weight: 500; }
  .ios .hs-name { font-size: 16px; line-height: 22px; letter-spacing: -.1px; }
  .hs-row.off .hs-name { color: var(--hh-ink2); }
  .hs-sub { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .desk .hs-sub { font-size: var(--dsk-fs-sm, 12px); line-height: 1.4; color: var(--hh-ink3); }
  .ios .hs-sub { font-size: 13px; line-height: 18px; color: var(--hh-ink2); }
  .hs-subt { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .hs-subt.warn { color: var(--hh-warn); }

  .hs-end { flex: none; display: flex; align-items: center; gap: 10px; }
  .hs-sw { pointer-events: auto; display: flex; align-items: center; }
  .hs-val { font-size: 13px; color: var(--hh-ink2); white-space: nowrap; }
  .ios .hs-val { font-size: 15px; }
  .hs-chev { flex: none; display: flex; color: var(--hh-ink3); }

  .hs-tag { flex: none; display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px;
    font-size: 11.5px; font-weight: 500; line-height: 1; white-space: nowrap;
    background: color-mix(in srgb, var(--hh-ink) 6%, transparent); color: var(--hh-ink2); }
  .hs-tag.warn { background: color-mix(in srgb, var(--hh-warn) 15%, transparent); color: var(--hh-warn); }
  .hs-tag.on { background: color-mix(in srgb, var(--hh-ink) 11%, transparent); color: var(--hh-ink); }
  .hs-tin { display: none; }
  @container hs (max-width: 519px) {
    .hs-tout { display: none; }
    .hs-tin { display: inline-flex; }
    .hs-end { gap: 8px; }
  }

  .hs-div { padding: 7px 14px; font-size: 11.5px; font-weight: 500; color: var(--hh-ink3);
    background: color-mix(in srgb, var(--hh-ink) 3.5%, transparent);
    border-top: 1px solid var(--hh-sep); border-bottom: 1px solid var(--hh-sep); }
  .ios .hs-div { padding: 8px 16px; }

  .hs-empty-msg { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 60px; padding: 14px 16px;
    font-size: 13px; color: var(--hh-ink3); }
  .hs-note { display: flex; align-items: center; gap: 12px; min-height: 44px; margin-bottom: 14px; padding: 6px 12px 6px 14px;
    border-radius: 12px; background: color-mix(in srgb, var(--hh-warn) 14%, transparent); color: var(--hh-ink); font-size: 13px; }
  .hs-note-tx { flex: 1; min-width: 0; }
  .hs-go { flex: none; height: 30px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--hh-ink);
    font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: underline; }

  /* 桌面轻量锚定弹出菜单 */
  .hs-pop { position: absolute; right: 14px; top: calc(100% - 4px); z-index: 30; min-width: 168px; padding: 5px;
    border-radius: 12px; background: var(--hh-card); color: var(--hh-ink);
    box-shadow: 0 16px 40px rgba(0, 0, 0, .28), 0 0 0 1px var(--hh-sep); display: flex; flex-direction: column; gap: 2px; }
  .hs-pop.wide { min-width: 248px; }
  .hs-pop-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; border: 0; border-radius: 8px;
    background: transparent; color: var(--hh-ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  @media (hover: hover) { .hs-pop-item:hover { background: var(--hh-hover); } }
  .hs-pop-item.on { background: color-mix(in srgb, var(--hh-ink) 7%, transparent); font-weight: 500; }
  .hs-chk { font-size: 13px; color: var(--hh-ink); }
</style>
