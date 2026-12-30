<script>
  // 子智能体的状态记号：run 转圈 / wait 停住的球 / ok 勾 / err 叉 / stop 方块（同工作记录收起那一行的记号）；'' 只占位。
  import { stateText } from '../../../lib/codex/agents/view.js';
  let { state } = $props();
</script>

<span class="mk" role={state ? 'img' : undefined} aria-label={stateText(state) || undefined} title={stateText(state) || undefined}>
  {#if state === 'run'}<svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg>
  {:else if state === 'wait'}<i></i>
  {:else if state}
    <svg viewBox="0 0 14 14" class:bad={state === 'err'}>
      <path d={state === 'ok' ? 'M3 7.4l2.6 2.5L11 4.4' : state === 'err' ? 'M4 4l6 6M10 4l-6 6' : 'M4.6 4.6h4.8v4.8H4.6z'} />
    </svg>
  {/if}
</span>

<style>
  .mk { width: 14px; height: 14px; flex: none; display: grid; place-items: center; }
  .mk svg { width: 14px; height: 14px; }
  .mk path { fill: none; stroke: var(--fg3); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .mk .bad path { stroke: var(--del); }
  .mk i { width: 8px; height: 8px; border-radius: 50%; background: var(--fg); }
</style>
