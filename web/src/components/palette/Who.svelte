<script>
  // 一家 agent 的标志 + 状态环：就是协作通览那一枚（collab/Mark.svelte）。
  // 没有动静的会话在面板里占大多数：那一枚对「没有动静」是把标志减淡，这里改成只画标志、不减淡，占位和带环的一样大。
  import Mark from '../collab/Mark.svelte';
  let { agent = '', st = 'idle', size = 30, dark = false } = $props();
</script>

{#if st === 'idle' && agent}
  <span class="who" style:width="{size}px" style:height="{size}px"><Mark {agent} bare size={Math.round(size * 0.62)} {dark} /></span>
{:else}
  <Mark {agent} {st} {size} {dark} />
{/if}

<style>
  .who { flex: none; display: grid; place-items: center; }
</style>
