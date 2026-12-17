<script>
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { armToggle, foldable } from '../../lib/transitions.js';
  import { activeStep, activitySummary, failureCount } from '../../lib/codex/thread/activity.js';
  import Icon from './Icon.svelte';
  import LogRow from './LogRow.svelte';

  let { rows, turn, sid, fresh } = $props();
  const single = $derived(rows.length === 1);
  let open = $state(false);
  let visited = $state(false);
  function toggle() {
    armToggle();
    open = !open;
    visited = true;
  }

  // 第一条已由用户展开时，后续步骤到达不能把正在看的输出收走。
  function onDetail(expanded) {
    if (single) {
      open = expanded;
      visited = expanded;
    }
  }

  const current = $derived(turn.live ? rows.findLast(r => r.status === 'run') : null);
  // 和 Claude 一样，短调用只更新计数，持续运行的步骤才替换组头。
  let shown = $state.raw(untrack(() => current));
  $effect(() => {
    const next = current;
    if (!next) { shown = null; return; }
    if (next === shown) return;
    const timer = setTimeout(() => { shown = next; }, 650);
    return () => clearTimeout(timer);
  });
  const running = $derived(shown && shown.status === 'run' && turn.live ? activeStep(shown) : null);
  const failures = $derived(failureCount(rows));
  const summary = $derived(activitySummary(rows));
  const count = $derived(rows.reduce((n, r) => n + (r.kind === 'think' ? 0 : r.ids?.length || 1), 0));
</script>

{#if !single}
  <button class="activity" aria-expanded={open} onclick={toggle}>
    <span class="row-ico"><Icon name="plan" /></span>
    {#if running}
      <span class="shimmer">{running[0]}</span>
      <span class="label">{running[1] || ''}</span>
      <span class="count">{t('{n} 步', { n: count })}</span>
    {:else}
      <span class="label" title={summary}>{summary}</span>
    {/if}
    {#if failures}<span class="failed">{t('{n} 次失败', { n: failures })}</span>{/if}
    <Icon name="chev" size={14} class="activity-chevron" />
  </button>
{/if}
<div class:details={!single} use:foldable={single || open}>
  {#if single || visited}
    {#each rows as row (row)}
      <LogRow {row} {turn} {sid} fresh={single && fresh} {onDetail} />
    {/each}
  {/if}
</div>

<style>
  button.activity {
    display: flex; align-items: center; gap: 8px; min-height: 30px; min-width: 0;
    padding: 4px 8px 4px 0; border-radius: 8px; font-size: 13px;
    color: var(--fg2); white-space: nowrap; font-variant-numeric: tabular-nums;
    transition: color var(--d-2);
  }
  .activity:hover { color: var(--fg); }
  .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .count { color: var(--fg3); }
  .failed { color: var(--del); }
  .activity :global(.activity-chevron) { flex: none; color: var(--fg3); transform: rotate(-90deg); transition: transform var(--d-3) var(--ease-out); }
  .activity[aria-expanded=true] :global(.activity-chevron) { transform: none; }
  .details { margin-left: 7px; border-left: 1px solid var(--line3); padding-left: 16px; min-width: 0; }
</style>
