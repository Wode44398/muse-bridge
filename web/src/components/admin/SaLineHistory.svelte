<script>
  // 近 24 小时通断条。没有记录的时段留空（只有底色），不画成断开；时刻以服务器的为准。
  import { t, tc, locale } from '../../lib/i18n.js';
  import { fmtUpRatio, historyBar } from '../../lib/publicLinesView.js';

  let { history, monitor } = $props();
  const bar = $derived(historyBar(history, monitor));
  const hm = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const WORD = { up: tc('线路', '正常'), down: tc('线路', '断开'), mixed: t('时断时续'), unknown: tc('线路', '未知') };
  const word = (s) => `${hm(s.from)}–${hm(Math.min(s.to, monitor.now))} ${WORD[s.kind]}`;
  const ratio = $derived(bar.up == null ? '' : t('正常 {pct}', { pct: fmtUpRatio(bar.up) }));
  // 读屏：只念出过问题的时段
  const aria = $derived([t('近 24 小时'), ratio, ...bar.segments.filter((s) => s.kind === 'down' || s.kind === 'mixed').map(word)].filter(Boolean).join(' · '));
</script>

<div class="h">
  <div class="top"><span>{t('近 24 小时')}</span><span class="v">{ratio || (bar.segments.length ? '' : t('暂无记录'))}</span></div>
  <div class="bar" role="img" aria-label={aria}>
    {#each bar.segments as s (s.from)}
      <i class={s.kind} style="left:{s.left}%;width:{s.width}%" title={word(s)}></i>
    {/each}
  </div>
  <div class="axis"><span>{t('24 小时前')}</span>{#if bar.partial}<span>{t('自 {time} 起记录', { time: hm(bar.partial) })}</span>{/if}<span>{hm(monitor.now)}</span></div>
</div>

<style>
  .top, .axis { display: flex; justify-content: space-between; gap: 12px; }
  .top { font-size: 14px; line-height: 20px; }
  .v { color: var(--sa-tx2); font-variant-numeric: tabular-nums; }
  .bar { position: relative; height: 22px; margin: 6px 0 4px; border-radius: 6px; background: var(--sa-fill); overflow: hidden; }
  .bar i { position: absolute; bottom: 0; height: 100%; }
  .up { background: var(--sa-ok); }
  .down { background: var(--sa-red); }
  .mixed { background: var(--sa-warn); }
  .bar .unknown { height: 40%; background: var(--sa-tx3); }
  .axis { font-size: 11.5px; line-height: 16px; color: var(--sa-tx3); font-variant-numeric: tabular-nums; }
</style>
