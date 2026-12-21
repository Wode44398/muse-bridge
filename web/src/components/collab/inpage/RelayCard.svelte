<script>
  // 对话里的往来卡，四个分页同一个组件、同一套词（条目由 lib/collab/relayCore.js 从信封换算）：
  //   派出  这条会话派出去的任务：每项一行（同工作组块里的行），状态是活的——谁在运行、谁待批准、谁已回报，卡上直接看得到；
  //         卡头右侧是「已回报 / 派出」。行上不放按钮（卡只看和跳）；长按 / 右键一行交给页面（比如那一家支持停、它又正在运行时出「停止」）。
  //   转来  别的会话交给这条会话的任务或消息：卡头是来源，正文先给任务标题与内容；工作组、规划者、背景、回报方式收在「详情」里。
  //   回报  派出去的会话交回的结果（回执也是它）：卡头是谁、这一轮的结局，正文是结果的开头。
  //   已回报  成员这一侧，一轮回答之后的一行：这一轮的结果交给了谁（不是卡，只有一行）。
  // 卡的底、描边、圆角取所在分页自己的令牌；方向用小图形区分，不用彩色边条。往来卡只认信封，协作空间内外是同一套。
  // 正文只在真的被截断时才给「展开」（量出来的，不按字数猜）。聊天快照的访客、点不开的来源不出「打开 / 打开来源」。
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Row from '../Row.svelte';
  import Mark from '../Mark.svelte';
  import Glyph from './Glyph.svelte';
  import { findRow } from '../../../lib/collab/viewCore.js';
  import { outRow } from '../../../lib/collab/pagesCore.js';
  import { inDetail } from '../../../lib/collab/relayCore.js';
  import { agentName } from '../../../lib/collab/agents.js';
  import { calm } from '../calm.js';
  import { t } from '../../../lib/i18n.js';
  import { canOpenTarget, openTarget, isOpening } from './route.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';

  // item：条目（relayCore 的 relayItems / outItem / sentItem 给的）。
  // agent + sessionId：这条对话所在的会话（本页是哪一家、哪条会话）——认「本页的会话」、查这条会话的调用台账用。
  // md：所在分页的 Markdown 渲染函数 (文字) → 已清洗的 HTML；不给就按纯文本画（保留换行，收起着时不留空行）。
  // onopen(会话 id, { agent, el })：点了本页这一家的会话（接页面原有的打开函数；不给则本页的会话不可点）。别家的由数据来源跳过去。
  // onmenu({ agent, sessionId, mine, st, title }, { x, y, el, via })：长按 / 右键派出卡的一行（每一行都触发，mine = 是不是本页这一家的）。
  let { item, agent = '', sessionId = '', dark = false, md = null, onopen = null, onmenu = null, source = pageSource } = $props();

  const k = $derived(item ? item.k : '');
  // 派出卡的行要活的状态与台账；转来卡的详情要按组号查目标与规划者
  onMount(() => source.use?.());
  $effect(() => {
    if (!sessionId || !(k === 'out' || k === 'in') || typeof source.useCalls !== 'function') return;
    return source.useCalls(agent, sessionId);
  });
  const view = $derived(source.view());
  const calls = $derived(sessionId && typeof source.callsOf === 'function' ? source.callsOf(agent, sessionId) : []);

  const ctx = () => ({ agent, source, onopen });
  const canOpen = (target) => canOpenTarget(target, { agent, source, own: typeof onopen === 'function' });
  const open = (target, el) => { openTarget(target, ctx(), el); };
  const d = (ms) => (calm() ? 1 : ms);

  // —— 派出 ——
  const rows = $derived.by(() => {
    if (k !== 'out') return [];
    return (item.rows || []).map((row, i) => {
      let s = outRow(view, calls, { ...row, key: i });
      // 只知道它在运行、不知道在做什么（数据层没连上，靠页面给的提示）：第二行写中性的「运行中」，不空着
      if (s.src === 'hint' && s.st === 'run' && !s.step) s = { ...s, step: { k: '', t: t('运行中'), mono: false } };
      return { key: i, s };
    });
  });
  const reported = $derived(rows.filter((r) => r.s.st === 'seen').length);
  const menuOf = (s) => (onmenu && s.sessionId
    ? (sid, i) => onmenu({ agent: s.agent, sessionId: s.sessionId, mine: s.agent === agent, st: s.st, title: s.title }, i) : null);

  // —— 转来 ——
  const info = $derived(k === 'in' ? inDetail(view, calls, item, { agent, sessionId }) : { title: '', detail: null });
  const PEER = { desktop: t('Claude Desktop 会话'), terminal: t('终端会话'), peer: t('另一个 Claude 会话') };
  // 来源的标题：视图里有这条会话就用眼下的（规划者那一行的标题就是目标），否则用信封上记的
  const titleOf = (who) => {
    if (!who) return '';
    const row = who.sessionId && who.agent ? findRow(view, { agent: who.agent, sessionId: who.sessionId }) : null;
    return (row && row.title) || who.title || who.name || '';
  };
  let showDetail = $state(false);

  // —— 回报 ——
  const STATUS = {
    done: t('已完成'), failed: t('失败'), stopped: t('已停止'),
    background: t('已回答，后台运行中'), stalled: t('后台长时间无进展'),
  };

  // —— 正文的「展开」：收起状态下量出真的被截断了才给；内容或宽度变了再量 ——
  let more = $state({});     // 哪几段点开了（转来卡是 'in'，回报卡按第几条）
  let over = $state({});     // 哪几段量出来是被截断的
  function fits(node, id) {
    const check = () => { if (node.classList.contains('clamp')) { const v = node.scrollHeight > node.clientHeight + 1; if (over[id] !== v) over[id] = v; } };
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null;
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(check) : null;
    ro?.observe(node);
    mo?.observe(node, { childList: true, characterData: true, subtree: true });
    check();
    return { destroy() { ro?.disconnect(); mo?.disconnect(); } };
  }
  // 纯文本的正文收起着时不留空行：任务说明常是「小标题、空一行、正文」，两行的预览里空行占掉一行就只剩一个标题了。展开后是原文
  const tight = (text) => String(text).replace(/[ \t]*\n(?:[ \t]*\n)+/g, '\n');
</script>

{#snippet body(text, folded)}{#if md}{@html md(text)}{:else}{folded ? tight(text) : text}{/if}{/snippet}

{#snippet who(target, label)}
  <span class="who">
    {#if target.agent}<Mark agent={target.agent} size={15} {dark} bare /><span class="nm">{label || agentName(target.agent)}</span>{/if}
    <span class="ti">{label ? target.title : titleOf(target)}</span>
  </span>
{/snippet}

{#if k === 'sent' && item.to && item.to.agent}
  <p class="rs co-page" class:dark>
    <Glyph k="back" /><span class="rs-k">{t('已回报')}</span>
    <Mark agent={item.to.agent} size={14} {dark} bare /><span class="rs-t">{agentName(item.to.agent)}{#if titleOf(item.to)}<span class="rs-ti">{titleOf(item.to)}</span>{/if}</span>
  </p>
{:else if (k === 'out' && rows.length) || k === 'in' || (k === 'back' && item.notes && item.notes.length)}
  <div class="rc co-page" class:dark class:still={calm()} data-k={k}>
    {#if k === 'out'}
      <div class="hd">
        <span class="kd"><Glyph k="out" /><b>{t('派出')}</b>{#if rows.length > 1}<span class="n">{t('{n} 项', { n: rows.length })}</span>{/if}</span>
        {#if rows.length > 1}<span class="pg" role="img" aria-label={t('已回报 {done} 项，共 {total} 项', { done: reported, total: rows.length })}>{reported}/{rows.length}</span>{/if}
      </div>
      <div class="rows">
        {#each rows as r (r.key)}
          <div in:slide={{ duration: d(300), easing: cubicOut }}>
            <Row s={r.s} dense now={source.now} {dark} readonly={!canOpen(r.s)} pending={isOpening(r.s, source)} onopen={open} onmenu={menuOf(r.s)} />
          </div>
        {/each}
      </div>
    {:else if k === 'in'}
      <div class="hd">
        <span class="kd"><Glyph k="in" /><b>{t('转来')}</b></span>
        {@render who(item.from, item.source ? PEER[item.source] || PEER.peer : '')}
        {#if !item.source && item.from.open && canOpen(item.from)}
          <button type="button" class="lk" onclick={(e) => open(item.from, e.currentTarget)}>{t('打开来源')}</button>
        {/if}
      </div>
      <div class="bd">
        {#if info.title}<p class="h">{info.title}</p>{/if}
        {#if item.text}<div class="tx" class:md={!!md} class:clamp={!more.in} use:fits={'in'}>{@render body(item.text, !more.in)}</div>{/if}
        {#if over.in || more.in || info.detail}
          <div class="ft">
            {#if over.in || more.in}<button type="button" class="tgl" aria-expanded={!!more.in} onclick={() => (more.in = !more.in)}>{more.in ? t('收起') : t('展开')}</button>{/if}
            {#if info.detail}
              <button type="button" class="tgl" aria-expanded={showDetail} onclick={() => (showDetail = !showDetail)}>{t('详情')}<span class="cv" class:up={showDetail}><Glyph k="chev" size={11} /></span></button>
            {/if}
          </div>
        {/if}
        {#if showDetail && info.detail}
          {@const dt = info.detail}
          <dl transition:slide={{ duration: d(260), easing: cubicOut }}>
            {#if dt.goal}<dt>{t('工作组')}</dt><dd>{dt.goal}</dd>{/if}
            {#if dt.planner}<dt>{t('规划者')}</dt><dd class="pl"><Mark agent={dt.planner.agent} size={14} {dark} bare />{agentName(dt.planner.agent)}</dd>{/if}
            {#if dt.background}<dt>{t('背景')}</dt><dd class:md={!!md} class:plain={!md}>{@render body(dt.background, false)}</dd>{/if}
            {#if dt.files.length}<dt>{t('附带文件')}</dt><dd class="fl">{#each dt.files as f (f.path || f.name)}<span title={f.path || undefined}>{f.name}</span>{/each}</dd>{/if}
            {#if dt.report}<dt>{t('回报')}</dt><dd>{dt.report === 'planner' ? t('本轮结束后，结果将自动返回规划者') : t('本轮结束后，结果将自动返回来源会话')}</dd>{/if}
          </dl>
        {/if}
      </div>
    {:else}
      {#each item.notes as n, i (i)}
        {@const phase = n.status === 'background' || n.status === 'stalled'}
        <div class="hd" class:phase>
          <span class="kd"><Glyph k="back" /><b>{phase ? t('进展') : t('回报')}</b></span>
          {@render who(n, '')}
          {#if Object.hasOwn(STATUS, n.status)}<span class="st" data-st={n.status}>{STATUS[n.status]}</span>{/if}
          {#if n.user}<span class="st">{t('用户发起')}</span>{/if}
          {#if n.open && canOpen(n)}<button type="button" class="lk" onclick={(e) => open(n, e.currentTarget)}>{t('打开')}</button>{/if}
        </div>
        {#if n.text}
          <div class="bd">
            <div class="tx" class:md={!!md} class:clamp={!more[i]} use:fits={i}>{@render body(n.text, !more[i])}</div>
            {#if over[i] || more[i]}
              <div class="ft"><button type="button" class="tgl" aria-expanded={!!more[i]} onclick={() => (more[i] = !more[i])}>{more[i] ? t('收起') : t('展开')}</button></div>
            {/if}
          </div>
        {/if}
      {/each}
    {/if}
  </div>
{/if}

<style>
  .rc { box-sizing: border-box; min-width: 0; padding: 4px; border-radius: var(--co-card-r, 12px); background: var(--co-card, transparent); color: var(--co-fg, inherit);
        box-shadow: inset 0 0 0 1px var(--co-line, rgba(128, 128, 128, .25)); text-align: left;
        animation: rc-in .26s cubic-bezier(.33, 1, .68, 1) both; }
  /* 进场：由下往上浮进来一点。不演动效时（系统减少动态效果、用户关了转场）直接到位 */
  @keyframes rc-in { from { opacity: 0; transform: translateY(10px); } }
  .rc.still { animation: none; }
  @media (prefers-reduced-motion: reduce) { .rc { animation: none; } }
  .hd { display: flex; align-items: center; gap: 10px; min-height: 30px; padding: 2px 8px 0; min-width: 0; font-size: 12.5px; line-height: 18px; color: var(--co-fg3, inherit); }
  .kd { flex: none; display: inline-flex; align-items: center; gap: 5px; color: var(--co-fg2, inherit); }
  .kd b { font-weight: 600; }
  .kd .n { color: var(--co-fg3, inherit); font-variant-numeric: tabular-nums; }
  .pg { margin-left: auto; font-variant-numeric: tabular-nums; }
  /* 来源：名称整个留着，地方不够先收标题；名称自己就放不下时才收它（上限是这一格减去标志与间隔）。
     不能靠两个不同的收缩系数来分先后——系数再悬殊名称也会被分走零点几个像素，一出省略号就少掉一两个字 */
  .who { flex: 1; min-width: 0; display: inline-flex; align-items: center; gap: 6px; }
  .nm { flex: none; max-width: calc(100% - 21px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--co-fg2, inherit); }
  .ti { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .st { flex: none; white-space: nowrap; }
  .st[data-st='failed'] { color: var(--c-err-ink); }
  .st[data-st='stalled'] { color: var(--c-need-ink); }
  /* 阶段状态比结局长，窄卡优先保留来源，状态与打开按钮可以换行。 */
  .hd.phase { flex-wrap: wrap; row-gap: 2px; }
  .phase .who { min-width: 80px; }
  .phase .lk { margin-left: auto; }
  .lk, .tgl { flex: none; border: 0; padding: 3px 6px; margin: -3px -4px -3px 0; border-radius: 7px; background: none; color: var(--co-fg2, inherit); font: inherit; font-size: 12.5px;
              line-height: 18px; cursor: pointer; white-space: nowrap; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
  .tgl { display: inline-flex; align-items: center; gap: 2px; margin: 0 6px 0 -6px; color: var(--co-fg3, inherit); }
  @media (hover: hover) and (pointer: fine) { .lk:hover, .tgl:hover { background: var(--co-hover, transparent); color: var(--co-fg, inherit); } }
  .lk:active, .tgl:active { background: var(--co-hover, transparent); color: var(--co-fg, inherit); }
  .lk:focus-visible, .tgl:focus-visible { outline: 2px solid var(--co-fg2, currentColor); outline-offset: 1px; }
  .cv { display: grid; transform: rotate(90deg); transition: transform .28s cubic-bezier(.3, 1.3, .5, 1); }
  .cv.up { transform: rotate(-90deg); }

  /* 派出卡里的行：圆角跟着卡走（卡的圆角减去内边） */
  .rows { padding: 2px 0 0; --co-row-r: calc(var(--co-card-r, 12px) - 4px); }
  .bd { padding: 2px 8px 6px; }
  .h { margin: 2px 0; font-size: 14px; line-height: 20px; font-weight: 600; overflow-wrap: anywhere; }
  .tx { margin: 0; font-size: 13.5px; line-height: 21px; color: var(--co-fg2, inherit); text-wrap: pretty; overflow-wrap: anywhere; }
  .tx:not(.md), .plain { white-space: pre-wrap; }
  .tx.clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  [data-k='back'] .tx.clamp { -webkit-line-clamp: 3; line-clamp: 3; }
  .ft { display: flex; align-items: center; min-height: 0; padding-top: 2px; }
  dl { margin: 6px 0 2px; padding: 8px 0 0; border-top: 1px solid var(--co-line, rgba(128, 128, 128, .25)); display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 14px;
       font-size: 12.5px; line-height: 19px; }
  dt { color: var(--co-fg3, inherit); white-space: nowrap; }
  dd { margin: 0; min-width: 0; color: var(--co-fg2, inherit); text-wrap: pretty; overflow-wrap: anywhere; }
  dd.pl { display: inline-flex; align-items: center; gap: 6px; }
  dd.fl { display: flex; flex-wrap: wrap; gap: 2px 10px; font-family: var(--co-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 11.5px; }
  /* 一张回报卡里有几条：条与条之间一根细线 */
  [data-k='back'] .bd + .hd, [data-k='back'] .hd + .hd { border-top: 1px solid var(--co-line, rgba(128, 128, 128, .25)); margin-top: 2px; padding-top: 4px; }

  /* 正文走所在分页的 Markdown 渲染时：收紧段距、标题不放大，别把一张小卡撑成一篇文章 */
  .md :global(p), .md :global(ul), .md :global(ol), .md :global(pre), .md :global(blockquote), .md :global(table) { margin: 0 0 6px; }
  .md :global(:last-child) { margin-bottom: 0; }
  .md :global(h1), .md :global(h2), .md :global(h3), .md :global(h4), .md :global(h5), .md :global(h6) { margin: 0 0 4px; font-size: 1em; line-height: inherit; font-weight: 600; }
  .md :global(ul), .md :global(ol) { padding-left: 1.3em; }
  .md :global(pre) { padding: 8px 10px; border-radius: 8px; overflow-x: auto; font-size: 12.5px; line-height: 19px; background: color-mix(in srgb, var(--co-fg, currentColor) 6%, transparent); }
  .md :global(code) { font-family: var(--co-mono, ui-monospace, Menlo, Consolas, monospace); font-size: .92em; }
  .md :global(a) { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
  .md :global(img) { max-width: 100%; }

  /* 成员这一侧的「已回报」：不是卡，回答之后的一行 */
  .rs { margin: 0; display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12.5px; line-height: 18px; color: var(--co-fg3, inherit); text-align: left; }
  .rs-k { flex: none; }
  .rs-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rs-ti::before { content: ' · '; }
</style>
