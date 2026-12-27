<script>
  // 空：一行淡字。整页是空的给 title，下面一颗主按钮
  import Btn from './Btn.svelte';
  let { text = '', title = '', act = '', icon = 'plus', onact, children } = $props();
</script>
{#if title}<div class="lk-empty"><h2>{title}</h2>{#if text}<p>{text}</p>{/if}{@render children?.()}{#if act}<Btn kind="main" {icon} onclick={onact}>{act}</Btn>{/if}</div>
{:else}<div class="lk-it"><span class="lk-lb lk-none">{text}</span></div>{/if}
