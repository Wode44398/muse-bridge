<script>
  // 任务卡上的型号（子 agent / 工作流 agent 共用）。平时就是一个名字；点名的与实际答话的不是同一个型号时画成
  //「点名的 → 实际的」：点名的退到次要色，实际的用提示色——多花的是它的钱，要一眼看得到，触屏上也不用悬停。
  // name / actual 由 lib/claudeProviders.svelte.js 的 agentModelParts 给。
  // wrap：所在的行允许折行（任务行、转录面板）。否则单行：放不下先让点名的右缘渐隐，实际的最后才收。
  // dim：请求没完成、没有实际型号可写，名字只表示「点名的是它」，用次要色。
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { t } from '../../lib/i18n.js';
  let { name, actual = '', wrap = false, dim = false } = $props();
</script>

{#if actual}<span class="mn" class:wrap><span class="sr-only">{t('请求的模型：{a}；实际使用的模型：{b}', { a: name, b: actual })}</span><span class="req" aria-hidden="true" use:fadeOverflow={!wrap}>{name}</span><svg class="to" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 6h8.4M7 3.1 9.9 6 7 8.9" /></svg><span class="act" aria-hidden="true" use:fadeOverflow={!wrap}>{actual}</span></span>{:else}<span class:dim>{name}</span>{/if}

<style>
  .mn { position: relative; display: inline-flex; align-items: center; max-width: 100%; min-width: 0; white-space: nowrap; }
  .req, .act { min-width: 0; overflow: hidden; }
  .req { flex: 0 1000 auto; min-width: 2.5em; color: var(--muted); }
  .act { color: color-mix(in srgb, var(--warn) 62%, var(--text)); }
  .to { flex: none; width: 12px; height: 12px; margin: 0 4px; color: var(--muted); }
  .mn.wrap { display: inline; white-space: normal; }
  .wrap .req, .wrap .act { overflow: visible; }
  .wrap .to { display: inline-block; vertical-align: -1.5px; }
  .dim { color: var(--muted); }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
</style>
