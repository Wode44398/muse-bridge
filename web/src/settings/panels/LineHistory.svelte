<script>
  // 一条线路近 24 小时的通断，每 15 分钟一格。没有记录的时段空着；时刻以服务器的为准。
  import { t, tc, locale } from '../../lib/i18n.js';
  import { pl } from '../../lib/publicLines.svelte.js';
  import { historyBar } from '../../lib/publicLinesView.js';
  import { Strip } from '../ui.js';
  import { routes } from '../adapters/network.svelte.js';
  import { outages, quarters, upText } from '../state/networkView.js';
  let { arg } = $props();
  const line = $derived(routes().find((r) => r.id === arg)?.line), mon = $derived(pl.data?.monitor);
  const q = $derived(line ? quarters(line.history, mon) : []), bar = $derived(line ? historyBar(line.history, mon) : null), pct = $derived(line ? upText(line.history, mon) : '');
  const hm = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const WORD = { down: tc('线路', '断开'), mixed: t('时断时续') };
  const bad = $derived(Object.fromEntries(q.flatMap((x, i) => (x === 'up' ? [] : [[i, x === 'down' ? 'err' : x === 'mixed' ? 'warn' : 'none']]))));
  const cuts = $derived((bar?.segments || []).filter((s) => WORD[s.kind])), last = $derived(outages(bar?.segments || []).slice(0, 3).map((s) => `${hm(s.from)}–${hm(Math.min(s.to, mon.now))}`).join(' · ')), said = $derived([t('近 24 小时'), pct, ...cuts.map((s) => `${hm(s.from)}–${hm(Math.min(s.to, mon.now))} ${WORD[s.kind]}`)].filter(Boolean).join(' · '));
</script>

{#if line}
  <div class="h">
    <p class="top"><span>{t('近 24 小时')}</span><span>{pct || t('暂无记录')}</span></p>
    <Strip n={96} {bad} label={said} />
    <p class="ax"><span>{t('24 小时前')}</span>{#if bar?.partial}<span>{t('自 {time} 起记录', { time: hm(bar.partial) })}</span>{/if}<span>{hm(mon.now)}</span></p>
    <!-- 通断条上看不出是几点断的 -->
    {#if last}<p class="ct"><span>{t('最近中断')}</span><span>{last}</span></p>{/if}
  </div>
{/if}

<style>
  .h { border-top: 1px solid var(--lk-line); padding: 11px 0 14px; }
  .h :global(.lk-strip) { height: 18px; margin: 8px 0 4px; display: block; }
  p { display: flex; justify-content: space-between; gap: 12px; }
  :global(.look.phone) .top { font-size: 16px; line-height: 22px; }
  .top span:last-child, .ct { color: var(--lk-ink2); }
  .ct { padding-top: 6px; font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
  .ct span:first-child { flex: none; }
  .ct span:last-child { text-align: right; }
  .ax { font-size: 12px; line-height: 16px; color: var(--lk-ink3); font-variant-numeric: tabular-nums; }
</style>
