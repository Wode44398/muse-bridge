<script>
  // 这一轮派出（或接着用）的子智能体：摆在工作记录之后，记录收起后仍看得见。点一行打开它的转录。
  import { getContext } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { openCodexAgents } from '../../../lib/dock.svelte.js';
  import { rosterOf } from '../../../lib/codex/agents/roster.svelte.js';
  import { agentActive, agentsOfTurn } from '../../../lib/codex/agents/view.js';
  import { OPEN_AGENT } from './context.js';
  import AgentLine from './AgentLine.svelte';

  // base = 这份记录是谁的
  let { turn, sid = '', base = '/root' } = $props();

  const MAX = 5;
  const open = getContext(OPEN_AGENT) || openCodexAgents;
  const list = $derived.by(() => {
    const roster = new Map(rosterOf(sid).list.map((a) => [a.id, a]));
    return agentsOfTurn(turn, base).map((a) => roster.get(a.id) || a);
  });
  // 放不下时在进行的先摆，其余收进「查看全部」
  const shown = $derived(list.length <= MAX ? list : [...list.filter(agentActive), ...list.filter((a) => !agentActive(a))].slice(0, MAX - 1));
</script>

{#if list.length}
  <div class="changes sq agents">
    {#each shown as a (a.id)}<AgentLine agent={a} onopen={open} />{/each}
    {#if shown.length < list.length}
      <button type="button" class="all" onclick={() => openCodexAgents()}>{t('查看全部 {n} 个子智能体', { n: list.length })}</button>
    {/if}
  </div>
{/if}

<style>
  .agents { margin-top: 0; }
  .agents > :global(* + *) { border-top: 1px solid var(--line1); }
  .all { width: 100%; min-height: 36px; padding: 7px 14px 7px 38px; color: var(--fg3); font-size: 12.5px; transition: background-color var(--d-2), color var(--d-2); }
  .all:hover { background: var(--fill1); color: var(--fg); }
  @media (pointer: coarse), (max-width: 640px) { .all { min-height: 44px; font-size: 14px; } }
</style>
