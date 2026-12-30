<script>
  // 一个子智能体占的一行：状态 · 名字 · 昵称 · 正在做的那一步 … 右边时间，整行点开看它的转录。
  // 对话里的卡和工作区的列表共用；agent = 名册里的那一项，还没读到名册时只有 { id, path }。
  import { t } from '../../../lib/i18n.js';
  import { agentName, clock, fmtUntil } from '../../../lib/codex/thread/words.js';
  import { agentAlias, agentState, stateText, stepText } from '../../../lib/codex/agents/view.js';
  import { watchElapsed } from '../../../lib/codex/thread/elapsed.js';
  import { findModel, effortLabel } from '../../../lib/codex/store.svelte.js';
  import StateMark from './StateMark.svelte';

  // detail = 列表里多写一行型号与强度
  let { agent, depth = 0, detail = false, onopen } = $props();

  const st = $derived(agentState(agent));
  const step = $derived(st === 'run' ? stepText(agent.step) : null);
  const model = $derived(detail && agent.model ? [findModel(agent.model)?.name || agent.model, agent.effort ? effortLabel(agent.effort) : ''].filter(Boolean).join(' ') : '');

  let now = $state(Date.now());
  $effect(() => { if (st === 'run' && agent.startedAt) return watchElapsed(agent.startedAt, (v) => { now = v; }); });
  // 在跑写已用时，停下来的写最后活动的钟点
  const time = $derived(st === 'run' ? (agent.startedAt ? clock(now - agent.startedAt) : '') : fmtUntil(agent.updatedAt || ''));
</script>

<button type="button" class="ag" class:detail style:--depth={Math.min(depth, 4)} onclick={() => onopen(agent.id)}
  aria-label={t('查看 {name} 的过程', { name: agentName(agent) })}>
  <StateMark state={st} />
  <span class="ag-main">
    <span class="ag-top">
      <b>{agentName(agent)}</b>
      {#if agentAlias(agent)}<span class="ag-nick">{agentAlias(agent)}</span>{/if}
      {#if step && !detail}<span class="ag-step"><span class="shimmer">{step[0]}</span> {step[1] || ''}</span>
      {:else if st && st !== 'run'}<span class="ag-st" class:bad={st === 'err'}>{stateText(st)}</span>{/if}
    </span>
    {#if detail && (step || model)}
      <span class="ag-sub">{#if step}<span class="shimmer">{step[0]}</span> {step[1] || ''}{:else}{model}{/if}</span>
    {/if}
  </span>
  {#if time}<span class="ag-time">{time}</span>{/if}
  <svg class="ag-go" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.7 4.6l5.4 5.4-5.4 5.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
</button>

<style>
  .ag {
    width: 100%; min-width: 0; min-height: 38px; display: flex; align-items: center; gap: 10px;
    padding: 7px 14px 7px calc(14px + var(--depth) * 18px); font-size: 13px; line-height: 1.45;
    transition: background-color var(--d-2);
  }
  .ag:hover { background: var(--fill1); }
  .ag-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ag-top { min-width: 0; display: flex; align-items: baseline; gap: 7px; white-space: nowrap; overflow: hidden; }
  .ag-top b { flex: 0 1 auto; min-width: 3em; font-weight: 500; color: var(--fg); overflow: hidden; text-overflow: ellipsis; }
  .ag-nick { flex: none; color: var(--fg3); font-size: 12px; }
  .ag-step { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--fg3); font-size: 12.5px; }
  .ag-st { flex: none; color: var(--fg3); font-size: 12px; }
  .ag-st.bad { color: var(--del); }
  .ag-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg3); font-size: 12px; }
  .ag-time { flex: none; color: var(--fg3); font-size: 12px; font-variant-numeric: tabular-nums; }
  .ag-go { width: 14px; height: 14px; color: var(--fg4); transition: color var(--d-2), transform var(--d-2) var(--ease-out); }
  .ag:hover .ag-go { color: var(--fg2); transform: translateX(1px); }
  /* 触屏：字号与行高跟这一页的步骤行走 */
  @media (pointer: coarse), (max-width: 640px) {
    .ag { min-height: 48px; font-size: 15px; }
    .ag :is(.ag-nick, .ag-st, .ag-step, .ag-sub, .ag-time) { font-size: 13px; }
  }
</style>
