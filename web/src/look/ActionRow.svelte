<script>
  // 动作行：当前值加字下带线的动作，最多两个。同一件事有几种做法的只放一个动作，在确认里选
  import Act from './Act.svelte';
  import Row from './Row.svelte';
  /** acts：[{ text, busy, busyText, done, off, onclick }] */
  let { acts = [], state: st = '', disabled = false, ...row } = $props();
</script>
<Row {...row} state={st}>{#snippet trail()}{#each acts as a, i (a.id ?? i)}<Act busy={a.busy} busyText={a.busyText} done={a.done} disabled={disabled || a.off || !!row.stale} onclick={a.onclick}>{a.text}</Act>{/each}{/snippet}</Row>
