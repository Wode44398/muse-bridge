<script>
  // 工作台「记忆」卡：这个项目里的 agent 记忆 + 四家开工自动读的手册（CLAUDE.md / AGENTS.md…），画成一块「记忆板」。
  // 这里只做编排：找数据（来源、共用记忆、手册）、监听改动静默重拉、开阅读面板；板面本身在 ./memory/MemoryBoard.svelte。
  //
  // 图由服务端按【链接】长出来（runtime/memory-graph.mjs），不认固定格式：根＝MEMORY.md，树边＝索引里的 [标题](x.md)，
  // 索引分了 ## 小节就多一层分组；Claude Code 默认的两层、bridge 的三层索引都照样长对。板上按「版」排（lib/memoryBoard/）。
  // 点一篇 = 现成的 md 查看器（阅读 / 编辑 / 源码，保存走 /api/file/save 带冲突校验；记忆目录当 ws 根，[[双链]] 照样能跳），
  // 查看器实例 host='memory'，挂在板的阅读面板容器里（窄卡盖满、宽卡停在右边）。
  // 手册：GET /api/memory/handbooks?ws=（四家各自的载入规则见 runtime/handbooks.mjs）；正文搜索：GET /api/memory/search。
  //
  // 记忆来源可切：Claude（md 文件）/ dimensio（结构化记忆，lib/dimensioMemory.js 映射成同一张图：根 = 项目，
  // 第一层 = 待确认 / 被隔离 / 生效 / 已退场）。dimensio 的一条点开是 DimensioMemoryNote：确认 / 驳回 / 编辑都走 dimensio
  // 自己的接口与治理规则，不直接改它的文件。agent = 初始来源（dimensio 分页的工作区里挂这张卡时给 'dimensio'）；
  // theme = 嵌在 dimensio 里时跟它的明暗档，不跟 bridge 全站主题。
  //
  // 共用记忆（全 agent 协作的协作空间，接口 GET /api/collab/memory?ws=，形状见 lib/memoryTree.js 的 sharedData）：
  //   · Claude 来源照旧只读 /api/claude/memory——协作空间外逐字照旧；空间里它自己就回共用目录的图（source:'collab'，files[rel].edit 带着）。
  //     另外旁路问一次共用记忆，拿左下角的「最近改动」；目录在空间里、共用记忆此刻用不了（pending / conflict / boundary）时
  //     左上胶囊下面说一声是什么情况，内容仍是 Claude 自己的记忆。
  //   · agent = 'agy' / 'codex'（它们没有自己的文件式记忆库）：只看共用记忆，没有来源切换与项目切换。
  //   · dimensio 来源：来源切换里多一项「共用记忆」（共用记忆对这个目录开着时）。
  //   · 每篇的「谁改的」：台账里的 edit 优先，其次 frontmatter 的 last_edited_by（板上的卡与搜索结果都画标志）。
  //   · 总线 collab.memory 是这张卡的（记忆目录或空间对得上）就静默重拉，不转圈、不丢机位。
  import { untrack } from 'svelte';
  import { api } from '../../lib/api.js';
  import { busOn } from '../../lib/bus.js';
  import { hub, spaceOfDir, collabOn } from '../../lib/collab/hub.svelte.js';
  import { anyCollabSpace } from '../../lib/dock/collabMemory.svelte.js';
  import { getMemory, isGone } from '../../lib/collab/api.js';
  import { openPreview, closePreview, preview } from '../../lib/preview.svelte.js';
  import { fsChange } from '../../lib/fsSync.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { relTime } from '../../lib/format.js';
  import { latestChange, sharedData, offReason, OFF_IN_SPACE, memoryEventHits, panelAsk } from '../../lib/memoryTree.js';
  import MediaViewer from '../preview/MediaViewer.svelte';
  import MemoryBoard from './memory/MemoryBoard.svelte';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { screenOn, ui } from '../../lib/state.svelte.js';
  import { dimensioGraph, dimensioRoots, bucketFor } from '../../lib/dimensioMemory.js';
  import { loadPage } from '../../modules/pages.js';   // DimensioMemoryNote 归 dimensio 扩展，经懒加载入口进来

  // worktree = 工作区 meta 说这个目录是 git worktree（总览按路径前缀认不出它在不在协作空间里，dimensio 来源据此多问一次）
  let { ws = '', agent = 'claude', theme = '', worktree = false } = $props();

  // —— 来源：Claude / dimensio（两边都对这个身份开着才给切）/ 共用记忆（collab）——
  // 没有自己记忆库的分页（Antigravity、Codex）只有共用记忆一个来源
  const sharedOnly = untrack(() => agent !== 'claude' && agent !== 'dimensio');
  const canClaude = !sharedOnly && screenOn('claude');
  const canDim = !sharedOnly && screenOn('harness');
  let src = $state(untrack(() => sharedOnly ? 'collab' : agent === 'dimensio' && canDim ? 'dimensio' : canClaude ? 'claude' : canDim ? 'dimensio' : 'claude'));
  const isDim = $derived(src === 'dimensio');
  const isShared = $derived(src === 'collab');
  let dnote = $state(null);      // 点开的那条 dimensio 记忆 { ws, id }
  let dimRoots = null;
  function setSrc(v) { if (v === src) return; src = v; pick = ''; data = null; roots = null; dimRoots = null; dnote = null; }

  // —— 共用记忆：GET /api/collab/memory?ws= 的原样结果（{ on, reason, latest, rev, space… }）；null = 没问 / 问不到 ——
  let shared = $state(null);
  let sharedGone = $state(false); // 接口不存在（老服务端、快照访客）：这张卡不再问
  let sharedSeq = 0;
  async function probeShared() {
    const my = ++sharedSeq;
    try { const m = await getMemory(ws); if (my === sharedSeq) shared = m || null; }
    catch (e) { if (isGone(e)) sharedGone = true; if (my === sharedSeq) shared = null; }
  }
  const LANE = () => ({ proposed: t('待确认'), held: t('被隔离'), active: t('生效'), retired: t('已退场') });
  const TYPEL = () => ({ user: t('偏好'), feedback: t('做法'), project: t('项目'), reference: t('参考') });
  async function loadDim() {
    const ov = await api.get('/api/harness/api/memory/overview');
    dimRoots = dimensioRoots(ov);
    const b = pick ? (ov.buckets || []).find((x) => norm(x.ws) === norm(pick)) || null : bucketFor(ov, ws);
    const name = !b ? '' : b.kind === 'global' ? t('全局记忆') : b.name || '';
    return {
      dir: b?.ws || pick || ws, base: b?.kind === 'global' ? '' : b?.ws || ws, source: 'dimensio', name,
      exists: !!b?.items?.length, graph: b?.items?.length ? dimensioGraph(b.items, { root: name || tail(ws), lane: LANE(), type: TYPEL() }) : null,
    };
  }

  // —— 数据 ——
  let pick = $state('');         // '' = 跟当前会话的项目；否则 = 切换列表里点的那个记忆目录
  let data = $state(null);       // { dir, source, base, exists, graph }
  let loading = $state(true);
  let err = $state('');
  let seq = 0;
  let loaded = $state(0);         // Claude / dimensio 来源每拉成一次 +1（静默重拉也算）：旁路那一份跟着重问
  async function load(quiet = false) {
    const my = ++seq;
    if (!quiet) { loading = true; err = ''; }
    try {
      if (isShared) {
        const m = await getMemory(ws);
        if (my !== seq) return;
        sharedSeq++; shared = m || null;
        data = sharedData(m); err = '';
      } else {
        const q = pick ? `dir=${encodeURIComponent(pick)}` : `ws=${encodeURIComponent(ws)}`;
        const d = isDim ? await loadDim() : await api.get(`/api/claude/memory?${q}`);
        if (my !== seq) return;
        data = d; err = '';
        loaded++;
      }
    } catch (e) {
      if (my !== seq) return;
      if (!quiet) { err = tr(e?.body?.error) || t('加载失败'); data = null; }
    }
    if (my === seq) loading = false;
    loadBooks();
  }
  $effect(() => { pick; ws; src; untrack(() => load()); });

  // —— 手册：四家开工时自动读的说明文件（看的是别的项目的记忆时，跟着那个项目走；反解不出项目就不列）——
  let books = $state(null), bookSeq = 0;
  const bookWs = $derived.by(() => {
    if (!pick) return ws;
    if (isDim) return data?.base || '';
    return roots?.find((x) => norm(x.dir) === norm(pick))?.project || '';
  });
  async function loadBooks() {
    const w = untrack(() => bookWs);
    const my = ++bookSeq;
    if (!w) { books = null; return; }
    try { const r = await api.get(`/api/memory/handbooks?ws=${encodeURIComponent(w)}`); if (my === bookSeq) books = r; }
    catch { if (my === bookSeq) books = null; }
  }

  // 要不要旁路问共用记忆（判法 lib/memoryTree.js 的 panelAsk，有单测）
  const askShared = $derived(!!ws && !!data && panelAsk({
    src, pick: !!pick, gone: sharedGone, dataSource: data?.source || '',
    ready: hub.ready, on: hub.ready && collabOn(), inSpace: hub.ready && !!spaceOfDir(ws), anySpace: hub.ready && anyCollabSpace(), worktree,
  }));
  $effect(() => {
    const want = askShared; void loaded;
    untrack(() => { if (want) probeShared(); else if (!isShared && shared) { sharedSeq++; shared = null; } });
  });

  const graph = $derived(data?.graph || null);
  const dir = $derived(data?.dir || '');
  const files = $derived(graph?.files || {});

  // agent 写了记忆：目录下有文件变了就静默重读（连着几次 Edit 只读最后一拍）；工作目录里的手册变了也重读手册
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  let fsSeen = fsChange.seq, fsT = 0;
  $effect(() => {
    const s = fsChange.seq;
    if (s === fsSeen) return;
    fsSeen = s;
    const d = norm(untrack(() => dir)), p = norm(fsChange.path);
    if (/(^|\/)(claude|agents|gemini|guide)(\.local|\.override)?\.md$/i.test(p)) { clearTimeout(fsT); fsT = setTimeout(() => load(true), 600); return; }
    if (untrack(() => isDim) || !d || !p.startsWith(d + '/')) return;
    clearTimeout(fsT);
    fsT = setTimeout(() => load(true), 600);
  });
  // 共用记忆定下了一次改动（任何一家、任何一页写的）：是这张卡的就静默重拉；协作空间开关 / 改了记忆目录同样重拉
  const spacePath = $derived(data?.collab?.path || shared?.space?.path || '');
  let busT = 0;
  const under = (p, base) => { const a = norm(p), b = norm(base); return !!a && !!b && (a === b || a.startsWith(b + '/')); };
  $effect(() => busOn((ev) => {
    const type = ev && ev.type;
    if (type !== 'collab.memory' && type !== 'collab.space') return;
    if (untrack(() => isDim || !!pick)) return;
    if (type === 'collab.memory') {
      const card = untrack(() => ({ dir, space: spacePath, rev: shared?.on ? shared.rev : 0 }));
      if (!memoryEventHits(ev, card)) return;
    } else if (untrack(() => !isShared && !shared && data?.source !== 'collab' && !under(ws, ev.path))) return;
    clearTimeout(busT);
    busT = setTimeout(() => load(true), 250);
  }));
  $effect(() => () => clearTimeout(busT));

  // —— 阅读面板：查看器（md 记忆、手册）或 dimensio 的详情 ——
  const pvOpen = $derived(preview.open && preview.host === 'memory');
  let pvWas = false;
  $effect(() => { const on = pvOpen; if (pvWas && !on) untrack(() => load(true)); pvWas = on; });
  $effect(() => () => { clearTimeout(fsT); if (preview.open && preview.host === 'memory') closePreview(); });
  // 返回键先关阅读面板（登记得最晚，压在板上的搜索 / 浮层与工作台 sheet 之上）
  $effect(() => { if (pvOpen) return pushBackLayer(closePreview); });
  $effect(() => { if (dnote) return pushBackLayer(() => { dnote = null; }); });
  // 查看器此刻在看板上的哪一张（翻页时板跟着飞过去、连出关联）
  const pvId = $derived.by(() => {
    if (dnote) return 'm:' + dnote.id;
    if (!pvOpen) return '';
    const cur = preview.items[preview.index];
    const st = cur?.saveTarget;
    if (!st?.ws) return '';
    if (norm(st.ws) === norm(dir)) return 'm:' + st.rel;
    const b = books?.books?.find((x) => norm(x.dir) === norm(st.ws) && x.name === st.rel);
    return b ? 'h:' + b.id : '';
  });
  const item = (rel, w, mt) => ({ origin: 'cloud', rel, ws: w, name: rel.split('/').pop(), mt: mt || 0 });
  function openNote(id, { order = [id] } = {}) {
    if (id.startsWith('h:')) {
      const list = order.map((x) => books?.books?.find((b) => 'h:' + b.id === x)).filter(Boolean);
      const i = Math.max(0, list.findIndex((b) => 'h:' + b.id === id));
      if (list.length) openPreview(list.map((b) => item(b.name, b.dir, b.mtime)), i, { host: 'memory' });
      return;
    }
    const ref = id.slice(2);
    if (isDim) { dnote = { ws: dir, id: ref }; return; }
    const refs = order.map((x) => x.slice(2)).filter((r) => files[r]);
    if (!refs.includes(ref)) refs.splice(0, refs.length, ref);
    openPreview(refs.map((r) => item(r, dir, files[r]?.mtime)), Math.max(0, refs.indexOf(ref)), { host: 'memory' });
  }
  function openFile(o) { if (o?.ws && o?.rel) openPreview([item(o.rel, o.ws)], 0, { host: 'memory' }); }
  const searchBody = $derived(isDim || !dir ? null : (q) => api.get(`/api/memory/search?dir=${encodeURIComponent(untrack(() => dir))}&q=${encodeURIComponent(q)}`)
    .then((r) => new Map((r.hits || []).map((h) => [h.rel, h.snip]))));

  // —— 名字：项目名（切换列表里点进来的用列表里的名字）——
  const tail = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const parentOf = (p) => { const parts = String(p || '').split(/[\\/]/).filter(Boolean); parts.pop(); return parts.join('/') || '/'; };
  let roots = $state(null);
  const rootName = (r) => r.name || (r.quick ? t('临时对话') : r.key ? r.key.replace(/^([A-Za-z])--/, '$1:/').replace(/-/g, ' ').trim() : tail(r.dir));
  const projName = $derived.by(() => {
    if (isDim) return data?.name || tail(pick || ws) || 'dimensio';
    if (pick) { const r = roots?.find((x) => norm(x.dir) === norm(pick)); return r ? rootName(r) : tail(tail(pick) === 'memory' ? pick.replace(/[\\/]memory[\\/]?$/i, '') : pick); }
    const base = data?.base || ws;
    if (/[\\/]\.bridge-quickchat[\\/]/i.test(base)) return t('临时对话');
    return tail(base) || tc('claude', '记忆');
  });

  // —— 切换列表（项目胶囊点开）——
  let rootsErr = $state('');
  async function ensureRoots() {
    if (roots || isShared) return;
    try {
      if (isDim) roots = dimRoots || dimensioRoots(await api.get('/api/harness/api/memory/overview'));
      else roots = (await api.get('/api/claude/memory/roots')).roots || [];
    } catch (e) { rootsErr = tr(e?.body?.error) || t('加载失败'); }
  }
  function choose(d, close) { close(); if ((d || '') !== pick) { pick = d || ''; data = null; } }
  const SOURCE = { local: '.claude/settings.local.json', project: '.claude/settings.json', user: tc('claude', '用户设置') };

  // —— 共用记忆在卡上的几处 ——
  const dark = $derived(theme === 'dark' || (theme !== 'light' && ui.theme !== 'light'));
  const onShared = $derived(!pick && !isDim && (isShared || data?.source === 'collab'));
  const latestInfo = $derived(onShared && shared?.on ? latestChange(shared.latest, files) : null);
  const recent = $derived(latestInfo ? { ref: latestInfo.file, label: latestInfo.label, who: latestInfo, at: latestInfo.at, gone: latestInfo.gone } : null);
  const offNote = $derived(!pick && src === 'claude' && data && data.source !== 'collab' && shared && !shared.on && OFF_IN_SPACE.includes(shared.reason) ? offReason(shared.reason) : '');
  const canShared = $derived(!sharedOnly && !!shared?.on && (isShared || data?.source !== 'collab'));
  const sources = $derived([
    ...(canClaude ? [{ v: 'claude', label: 'Claude' }] : []),
    ...(canDim ? [{ v: 'dimensio', label: 'dimensio' }] : []),
    ...(canShared ? [{ v: 'collab', label: t('共用记忆') }] : []),
  ]);
  const menuable = $derived(!sharedOnly);
  const dirNote = $derived(data?.source && SOURCE[data.source] ? tc('claude', '由 {src} 指定', { src: SOURCE[data.source] }) : '');
  const boardKey = $derived(src + '|' + (pick || ws));
  const CK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5l4.2 4.2L18.5 7.5"/></svg>';
</script>

{#snippet projectMenu(close)}
  {#if sources.length > 1}
    <div class="pop-h">{t('记忆来自')}</div>
    <div class="src-seg" role="radiogroup" aria-label={t('记忆来自')}>
      {#each sources as o (o.v)}
        <button role="radio" aria-checked={src === o.v} class:on={src === o.v} onclick={() => { setSrc(o.v); close(); }}>{o.label}</button>
      {/each}
    </div>
    {#if !isShared}<div class="sep"></div>{/if}
  {/if}
  {#if !isShared}
    <div class="pop-h">{tc('claude', '看哪个项目的记忆')}</div>
    <button class="mi" role="menuitemradio" aria-checked={!pick} onclick={() => choose('', close)}>
      <span class="tx"><b>{tc('claude', '当前对话所在项目')}</b><i>{isDim ? t('dimensio 在这个项目里记下的（按项目隔离）') : tc('claude', '与 Claude Code 读写的是同一个目录')}</i></span>
      <span class="ck">{@html CK}</span>
    </button>
    <div class="sep"></div>
    {#await untrack(ensureRoots)}
      <div class="res-empty">{t('加载中…')}</div>
    {:then}
      {#if roots}
        {#each roots as r (r.dir)}
          <button class="mi" role="menuitemradio" aria-checked={norm(pick) === norm(r.dir)} title={r.dir} onclick={() => choose(r.dir, close)}>
            <span class="tx"><b>{r.kind === 'global' ? t('全局记忆') : rootName(r)}</b><i>{#if r.project}{parentOf(r.project) + ' · '}{/if}{t('{n} 篇', { n: r.count })} · {relTime(r.mtime)}{r.source ? ' · ' + (SOURCE[r.source] || r.source) : ''}</i></span>
            <span class="ck">{@html CK}</span>
          </button>
        {:else}
          <div class="res-empty">{tc('claude', '这台机器上还没有别的记忆')}</div>
        {/each}
      {:else}
        <div class="res-empty">{rootsErr || t('加载失败')}</div>
      {/if}
    {/await}
  {/if}
{/snippet}

{#snippet statusBody()}
  {#if err}
    <svg viewBox="0 0 56 56" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="11" y="13" width="34" height="26" rx="4"/><path d="M28 21v8M28 33.2v.2"/></svg>
    <b>{t('记忆目录读取失败')}</b>
    <span>{err}</span>
    <button class="pill" onclick={() => load()}>{t('重试')}</button>
  {:else if data?.off}
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="13" cy="24" r="5"/><circle cx="36" cy="12" r="4" stroke-dasharray="2.5 3"/><circle cx="36" cy="36" r="4" stroke-dasharray="2.5 3"/><path d="M18 24h6M17 21c3-1 4-5 7-7M17 27c3 1 4 5 7 7" stroke-dasharray="2.5 3"/></svg>
    <b>{offReason(data.off)}</b>
    {#if data.off === 'conflict'}<span>{t('在设置 › 协作中指定记忆目录')}</span>{/if}
    {#if data.collab?.path}<span class="path">{data.collab.path}</span>{/if}
  {/if}
{/snippet}

{#snippet reader()}
  <MediaViewer host="memory" />
  {#if dnote}
    {#await loadPage.dimensioMemoryNote() then mod}
      {@const DimensioMemoryNote = mod.default}
      <div class="mm-dn"><DimensioMemoryNote ws={dnote.ws} id={dnote.id} onclose={() => { dnote = null; }} onchanged={() => load(true)} /></div>
    {/await}
  {/if}
{/snippet}

<div class="mmp" class:th-light={theme === 'light'} class:th-dark={theme === 'dark'}>
  <MemoryBoard {graph} {books} memoryDir={dir} host={agent} {dark} name={projName} {loading}
    status={err || data?.off ? statusBody : null} project={menuable ? projectMenu : null} notice={offNote} {recent}
    {searchBody} dir={isDim ? '' : dir} {dirNote} pvOn={pvOpen || !!dnote} {pvId} {reader}
    onopen={openNote} onopenfile={openFile} onrefresh={() => load(!!data)} onkey={boardKey} />
</div>

<style>
  .mmp { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  /* 来源切换：项目浮层里的第一节，两三段 */
  .mmp :global(.src-seg) { display: flex; gap: 2px; margin: 2px 6px 4px; padding: 2px; border-radius: 10px; background: color-mix(in srgb, var(--mb-ink) 6%, transparent); }
  .mmp :global(.src-seg button) { flex: 1; height: 30px; border-radius: 8px; font-size: 13px; color: var(--mb-mute); }
  .mmp :global(.src-seg button.on) { color: var(--mb-ink); background: var(--mb-pop); box-shadow: 0 1px 3px rgba(0, 0, 0, .14), 0 0 0 .5px var(--mb-hair); }
  @media (pointer: coarse) { .mmp :global(.src-seg button) { height: 36px; } }
  .mmp :global(.mm-dn) { position: absolute; inset: 0; z-index: 2; }
</style>
