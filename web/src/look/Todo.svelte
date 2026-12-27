<script>
  // 手机：图下面一行一件待处理的事，超过四件列前三件加「其余 N 项」。拿走一行连高度一起收，最后一行走了整节一起收
  import { slide } from 'svelte/transition';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Act from './Act.svelte';
  import Ic from './Ic.svelte';
  import Key from './Key.svelte';
  import { DUR, reduced } from './motion.svelte.js';
  import { toneOf } from './states.js';
  /** items：[{ id, name, sev 或 tone, short, act, busy }]，和 Bridge 的 notes 是同一份，多一个 name */
  let { items = [], stale = false, onopen, onact, onmore } = $props();
  const ms = $derived({ duration: reduced() ? 0 : DUR.base });
</script>
{#if items.length}<ul class="lk-todo" out:slide={ms}>{#each items.slice(0, items.length > 4 ? 3 : 4) as it (it.id)}<li transition:slide={ms}><button type="button" class="lk-nt" onclick={() => onopen?.(it.id)}><Key k={toneOf(it)} /><b use:fadeOverflow>{it.name}</b><span>{it.short}</span></button>{#if it.act && !stale}<Act busy={it.busy} onclick={() => onact?.(it.id)}>{it.act}</Act>{/if}</li>{/each}
  {#if items.length > 4}<li><button type="button" class="lk-nt lk-more" onclick={onmore}><span>{t('其余 {n} 项', { n: items.length - 3 })}</span><span class="lk-cv"><Ic n="chev" s={15} /></span></button></li>{/if}</ul>{/if}
