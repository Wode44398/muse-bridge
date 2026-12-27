<script>
  // 展开的一行里填一个值：字左对齐占满，动作在右端；不合格写在它下面。要选的（选项、开关）由 children 放在输入前面，手机上单独一行、排在上面
  import { slide } from 'svelte/transition';
  import Btn from './Btn.svelte';
  import { DUR, reduced } from './motion.svelte.js';
  /** check(值) 回一句原因就不提交 */
  let { value = $bindable(''), label = '', placeholder = '', mode = undefined, yes = '', busy = false, busyText = '', check = null, onsubmit, children } = $props();
  let why = $state('');
  const go = (e) => { e.preventDefault(); const s = String(value ?? '').trim(); if (!s || busy) return; why = check?.(s) ?? ''; if (!why) onsubmit?.(s); };
</script>
<form class="lk-pf" onsubmit={go}>{#if children}<div class="lk-pfc">{@render children()}</div>{/if}<input bind:value class:bad={why} aria-invalid={!!why} aria-label={label} {placeholder} inputmode={mode} autocomplete="off" autocapitalize="none" spellcheck="false" oninput={() => (why = '')} /><Btn type="submit" kind="main" {busy} {busyText} disabled={!String(value ?? '').trim()}>{yes}</Btn></form>
{#if why}<span class="lk-why" role="alert" transition:slide={{ duration: reduced() ? 0 : DUR.quick }}>{why}</span>{/if}
