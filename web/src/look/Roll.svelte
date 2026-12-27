<script>
  // 滚动的读数：每一位一根弹簧，只滚变了的那几位，位数增减时宽度跟着让开。和图共用一只表，中途不会出现假的数。
  // places 是一开始备几位，数更大时左边再添，不会把最高位丢掉
  import { untrack } from 'svelte';
  import { Spring, TEXT, clamp } from './motion.svelte.js';
  let { v = 0, places = 4 } = $props();
  const D = Array.from({ length: 10 }, (_, i) => i), O = { ...TEXT, eps: .002 };
  const need = (n) => Math.max(places, String(Math.floor(Math.max(0, n || 0))).length), want = (n, size) => Array.from({ length: size }, (_, i) => { const p = 10 ** (size - 1 - i), on = n >= p || p === 1; return { on: on ? 1 : 0, d: on ? Math.floor(n / p) % 10 : 0 }; }), col = (c) => ({ d: new Spring(c.d, O), w: new Spring(c.on, O) });
  let cols = $state.raw(untrack(() => want(v, need(v)).map(col)));
  $effect(() => { const n = v; untrack(() => { const more = need(n) - cols.length; if (more > 0) cols = [...Array.from({ length: more }, () => col({ d: 0, on: 0 })), ...cols]; const to = want(n, cols.length); cols.forEach((c, i) => { const delay = (cols.length - 1 - i) * 34; c.d.set(to[i].d, { delay }); c.w.set(to[i].on); }); }); });
</script>
<span class="lk-roll" role="img" aria-label={String(v)}>{#each cols as c, i (cols.length - i)}<span class="lk-rc" style:width="{clamp(c.w.v) * .58}em" style:opacity={clamp(c.w.v)}><span class="lk-rs" style:transform="translateY({-c.d.v * 10}%)">{#each D as n}<i>{n}</i>{/each}</span></span>{/each}</span>
