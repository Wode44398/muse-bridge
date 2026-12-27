<script>
  // 数值行：几十档以内用步进；范围大、要边看边调的给 slider
  import Row from './Row.svelte';
  import Slider from './Slider.svelte';
  import Stepper from './Stepper.svelte';
  let { value, min, max, step = 1, next = undefined, show = undefined, unit = '', empty = '', slider = false, state: st = '', disabled = false, onchange, onlive, onstart, onend, ...row } = $props();
</script>
<Row {...row} kind={slider ? 'k-slide' : ''} state={st}>{#snippet trail()}{#if slider}<Slider {value} {min} {max} {step} {unit} {empty} label={row.label} disabled={disabled || !!row.stale} {onchange} {onlive} {onstart} {onend} />{:else}<Stepper {value} {min} {max} {step} {next} {show} {unit} {empty} label={row.label} disabled={disabled || !!row.stale} {onchange} />{/if}{/snippet}</Row>
