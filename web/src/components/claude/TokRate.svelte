<script>
  // 输出速度读数「86 tok/s」（口径见 lib/tokRate.js）。状态行、子 agent 行、工作流卡与详情共用。
  //   · 数字等宽、换值时 0.42s 滚过去（不是跳字）；第一次出现直接落在值上，不从 0 数起；
  //   · tone：live = 此刻正在出字（数字提亮），idle = 停着（工具在跑 / 等请求，整段退淡），plain = 跟随所在行；
  //   · unit=false 只出数字（表格里单位写在表头）。
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { fmtTps } from '../../lib/tokRate.js';

  let { value = 0, tone = 'plain', unit = true, title = undefined } = $props();

  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tw = new Tween(0, { duration: 420, easing: cubicOut });
  let seen = false;
  $effect(() => {
    const v = Number(value) > 0 ? Number(value) : 0;
    if (!v) return;
    tw.set(v, !seen || still ? { duration: 0 } : undefined);
    seen = true;
  });
  // 小于 10 的读数留一位小数：滚动途中也按目标值的位数写，免得 9.8 → 12 时冒出「10.6」这种中间态
  const text = $derived(Number(value) > 0 ? fmtTps(Number(value) < 9.95 ? tw.current : Math.round(tw.current)) : '');
</script>

{#if text}<span class="tkr" class:live={tone === 'live'} class:idle={tone === 'idle'} {title}><span class="n">{text}</span>{#if unit}<span class="u">&nbsp;tok/s</span>{/if}</span>{/if}

<style>
  .tkr { display: inline-flex; align-items: baseline; white-space: nowrap; font-variant-numeric: tabular-nums;
    transition: opacity .45s var(--ea-std, ease); }
  .n { transition: color .45s var(--ea-std, ease); }
  /* 正在出字：数字提到次主色（单位不跟着亮，亮的只是那个在变的数） */
  .tkr.live .n { color: var(--tkr-hi, var(--serif)); }
  /* 停着：整段退淡，读数还在、一眼看得出「这是上一条的速度」 */
  .tkr.idle { opacity: .62; }
  @media (prefers-reduced-motion: reduce) { .tkr, .n { transition: none; } }
</style>
