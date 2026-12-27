<script>
  // 横条：写在页名下面，一件事、一个动作，当场做，确认在它下面展开。事情办完它自己收起
  import { slide } from 'svelte/transition';
  import Act from './Act.svelte';
  import Ask from './Ask.svelte';
  import Key from './Key.svelte';
  import { DUR, reduced } from './motion.svelte.js';
  let { text = '', tone = 'warn', act = '', busy = false, busyText = '', disabled = false, onact, ask = null, onask = null, askBody = null } = $props();
</script>
<div class="lk-ntw" transition:slide={{ duration: reduced() ? 0 : DUR.base }}><div class="lk-ntc" role="status"><Key k={tone} /><span>{text}</span>{#if act}<Act {busy} {busyText} {disabled} onclick={onact}>{act}</Act>{/if}</div>{#if onask}<Ask {ask} onclose={onask} children={askBody} />{/if}</div>
