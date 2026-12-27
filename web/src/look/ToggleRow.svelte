<script>
  // 开关行：整行可拨
  import Row from './Row.svelte';
  import Switch from './Switch.svelte';
  let { on = false, state: st = '', disabled = false, onchange, ...row } = $props();
</script>
<Row {...row} state={st} disabled={disabled || !!row.stale} onclick={() => onchange?.(!on)} role="switch" checked={on}>{#snippet trail()}<Switch {on} state={st} />{/snippet}</Row>
