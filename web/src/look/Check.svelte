<script>
  // 勾选：从一批里挑几样。空心圈是没选，实心带勾是选了，一道横是其中选了几样（mixed）。放在行首（Row 的 lead）；
  // 整行可点时行自己已经是一个勾选框，这里给 plain，只画不接点击
  import Ic from './Ic.svelte';
  let { on = false, mixed = false, label = '', disabled = false, plain = false, onchange } = $props();
</script>
{#snippet face()}<i class:on={on || mixed}><Ic n={mixed && !on ? 'minus' : 'check'} s={14} w={2.2} /></i>{/snippet}
{#if plain}<span class="lk-chk" class:off={disabled}>{@render face()}</span>
{:else}<button type="button" class="lk-chk" role="checkbox" aria-checked={on ? 'true' : mixed ? 'mixed' : 'false'} aria-label={label} {disabled} onclick={() => onchange?.(!on)}>{@render face()}</button>{/if}
