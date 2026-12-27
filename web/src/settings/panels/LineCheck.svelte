<script>
  // 线路检查没全通过时，逐项写出来。全通过的只有上面那一行「通过」
  import { pl } from '../../lib/publicLines.svelte.js';
  import { checkClean, newerCheck } from '../../lib/publicLinesView.js';
  import { routes } from '../adapters/network.svelte.js';
  import CheckResult from './net/CheckResult.svelte';
  let { arg } = $props();
  const line = $derived(routes().find((r) => r.id === arg)?.line), check = $derived(line ? newerCheck(line.check, pl.checks[arg]) : null);
</script>

{#if check && !pl.stage[arg] && !checkClean(check)}<CheckResult {check} origin={arg} />{/if}
