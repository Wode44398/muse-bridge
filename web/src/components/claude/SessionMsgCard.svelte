<script>
  // Claude 页对话里的往来卡：适配层（全 agent 协作第二批）。挂载点不变（Thread.svelte 的用户气泡与插话位置、PrMsgCard.svelte），
  // 画法换成四页共用的 components/collab/inpage/RelayCard.svelte——
  //  · message：另一个会话发来的话 / 派来的任务 → 转来（in）。任务说明的「背景」收进「详情」，服务端拼的组头摘掉、只留组号
  //  · event：子会话的汇报与回执（<side-sessions-event>）→ 回报（back），每条带状态；用户在成员会话里直接聊的那一轮标「用户发起」
  //  · peer：官方 Claude Desktop / 终端里的 Claude 会话经 CLI 跨会话通道发来的（<cross-session-message>）→ 转来（in）带来源，不可点
  //  · 「转自原会话」（relation="source"，转成项目时那张）不是往来，照原来的画
  // 段 → 条目在 lib/sessionFamily/relayItems.js（口径同 lib/collab/relayCore.js）。正文走本页的 Markdown（md.js 内部 DOMPurify 清洗）。
  // 本页的会话点了在本页打开，别家的由共用组件跳去那一家的分页；快照访客只看不跳。
  //
  // 另一种用法（成员这一侧的「已回报」）：turns = 对话的消息表、at = 一条助手消息的下标。它是一轮由转来消息开头的回答的末尾、
  // 这一轮的结果已经交回去了（调用台账，relayCore.reportsForTurns）时，回答之后出一行「已回报 · 交给了谁」；否则什么都不画。
  import { openSession } from '../../lib/chat.svelte.js';
  import { sessionTitle, briefSections } from '../../lib/sessionFamily.svelte.js';
  import { itemOfPart, relayTurnsAt } from '../../lib/sessionFamily/relayItems.js';
  import { reportsForTurns, sentItem } from '../../lib/collab/relayCore.js';
  import RelayCard from '../collab/inpage/RelayCard.svelte';
  import { pageSource } from '../collab/inpage/wiring.js';
  import { session, ui } from '../../lib/state.svelte.js';
  import { IS_CSNAP } from '../../lib/csnap.js';
  import { renderMarkdown } from '../../lib/md.js';   // 会话间的话基本是 Claude 写的，常带 markdown；md.js 内部 DOMPurify 清洗
  import { t } from '../../lib/i18n.js';

  let { part = null, turns = null, at = -1 } = $props();

  const dark = $derived(ui.theme !== 'light');
  const sid = $derived(session.id || '');
  const openOwn = (id) => { if (id && !IS_CSNAP) openSession(id); };

  // —— 往来卡 ——
  const item = $derived(part ? itemOfPart(part, { titleOf: sessionTitle }) : null);
  // 「转自原会话」：照原来的画
  const source = $derived(!!part && part.kind === 'message' && part.relation === 'source');
  const fromTitle = $derived(source ? (sessionTitle(part.from, part.title) || part.name || t('另一个会话')) : '');
  const sections = $derived(source && part.brief ? briefSections(part.body) : null);
  const LONG = 600;
  const long = $derived(source && part.body.length > LONG);
  let open = $state(false);

  // —— 已回报 ——
  const rt = $derived(turns && at >= 0 ? relayTurnsAt(turns, at) : null);
  $effect(() => { if (rt && sid) return pageSource.useCalls('claude', sid); });
  const sent = $derived.by(() => {
    if (!rt || !sid) return [];
    const done = reportsForTurns(rt.list, pageSource.callsOf('claude', sid));
    return rt.mine.map((i) => sentItem(done[i])).filter(Boolean);
  });
</script>

{#snippet linkIc()}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="18" r="2.4"/><path d="M6 8.4v3.1a3 3 0 0 0 3 3h6.6"/><path d="M13.6 12l2.4 2.5-2.4 2.5"/></svg>{/snippet}

{#if source}
  <div class="smc" data-stage="card.report" data-stage-key={part.from}>
    <div class="smc-head">
      <span class="smc-ic">{@render linkIc()}</span>
      <span class="smc-kind">{t('转自原会话')}</span>
      <button class="smc-from" disabled={IS_CSNAP || !part.from} title={t('打开这个会话')} onclick={() => openOwn(part.from)}>{fromTitle}</button>
    </div>
    <div class="smc-body sel-text" class:clamp={long && !open}>
      {#if sections}
        {#each sections as s}
          {#if s.label}<div class="smc-label">{t(s.label)}</div>{/if}
          <div class="smc-md">{@html renderMarkdown(s.text)}</div>
        {/each}
      {:else}
        <div class="smc-md">{@html renderMarkdown(part.body)}</div>
      {/if}
    </div>
    {#if long}<button class="smc-more" onclick={() => (open = !open)}>{open ? t('收起') : t('展开全部')}</button>{/if}
  </div>
{:else if item}
  <div class="rlc sel-text" data-stage="card.report" data-stage-key={item.from?.sessionId}><RelayCard {item} agent="claude" sessionId={sid} {dark} md={renderMarkdown} onopen={openOwn} /></div>
{:else if sent.length}
  {#each sent as it, i (i)}<div class="rlc sent" data-stage="card.report" data-stage-key={it.to.sessionId}><RelayCard item={it} agent="claude" sessionId={sid} {dark} /></div>{/each}
{/if}

<style>
  /* 往来卡：宽度同原来的会话消息卡；令牌是 Claude 页根上的 --co-*（app.css 的 .cc-tone） */
  .rlc { width: min(560px, 100%); min-width: 0; text-align: left; }
  .rlc.sent { margin-top: 6px; }
  /* 本页 Markdown 套的壳（lib/md.js：代码块的 .md-codewrap、宽表格的 .md-tablewrap，全局样式下边距 12）：卡里段距收成 6，
     末尾一块不留——壳里的 <pre> / <table> 自己是壳的最后一个孩子，卡里「末尾不留边距」那条管不到壳 */
  .rlc :global(.md-codewrap), .rlc :global(.md-tablewrap) { margin: 0 0 6px; }
  .rlc :global(.md-codewrap:last-child), .rlc :global(.md-tablewrap:last-child) { margin-bottom: 0; }
  /* 「转自原会话」（转成项目时那张）：原来的画法 */
  .smc { width: min(560px, 100%); box-sizing: border-box; background: var(--card); border: 1px solid var(--divider); border-radius: 14px; padding: 10px 13px 11px; text-align: left; animation: smcIn .28s cubic-bezier(.22,1,.36,1); }
  @keyframes smcIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .smc { animation: none; } }
  .smc-head { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 12.5px; color: var(--muted); }
  .smc-ic { width: 16px; height: 16px; flex: none; color: var(--serif); }
  .smc-ic svg { width: 100%; height: 100%; display: block; }
  .smc-kind { flex: none; }
  .smc-from { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: inherit; font-weight: 500; color: var(--text); background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
  .smc-from:disabled { cursor: default; }
  @media (hover: hover) { .smc-from:not(:disabled):hover { text-decoration: underline; text-underline-offset: 3px; } }
  .smc-body { margin-top: 7px; font-size: 14.5px; line-height: 1.55; color: var(--text); word-break: break-word; }
  .smc-body.clamp { max-height: 9.3em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
  .smc-label { font-size: 11.5px; color: var(--muted); margin: 6px 0 2px; letter-spacing: .02em; }
  .smc-label:first-child { margin-top: 0; }
  /* markdown 正文：卡片里收紧段距、标题降一级字号，别把一张小卡撑成一篇文章 */
  .smc-md { word-break: break-word; }
  .smc-md :global(p), .smc-md :global(ul), .smc-md :global(ol), .smc-md :global(pre), .smc-md :global(blockquote) { margin: 0 0 6px; }
  .smc-md :global(:last-child) { margin-bottom: 0; }
  .smc-md :global(h1), .smc-md :global(h2), .smc-md :global(h3), .smc-md :global(h4) { font-size: 1em; font-weight: 600; margin: 0 0 4px; }
  .smc-md :global(ul), .smc-md :global(ol) { padding-left: 1.3em; }
  .smc-md :global(pre) { background: var(--userbubble); border-radius: 8px; padding: 8px 10px; overflow-x: auto; font-size: 12.5px; }
  .smc-md :global(code) { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: .92em; }
  .smc-md :global(a) { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
  .smc-more { margin-top: 4px; font: inherit; font-size: 12.5px; color: var(--muted); background: none; border: 0; padding: 0; cursor: pointer; }
</style>
