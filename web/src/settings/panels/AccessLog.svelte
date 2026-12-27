<script>
  // 调用记录：最近 100 次，新的在前。不带 arg 是全部的，带 arg 是某一条授权的。读取失败、旧数据由页顶说
  import { untrack } from 'svelte';
  import { t, tr } from '../../lib/i18n.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { RESULT_LABEL } from '../../lib/connector.svelte.js';
  import { Empty, Row, TableRow, useLook, usePage } from '../ui.js';
  import { logOf, watchLog } from '../state/access.svelte.js';
  import { whenText } from '../state/serverView.js';
  let { arg = '' } = $props();
  const lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.slim), src = $derived(logOf(arg)), WORD = RESULT_LABEL();
  $effect(() => { const id = arg; return untrack(() => watchLog(id)); });
  const word = (c) => WORD[c.result] || WORD.error, tone = (c) => (c.result === 'ok' || c.result === 'cancelled' ? '' : c.result === 'denied' || c.result === 'expired' ? 'warn' : 'err');
  const took = (c) => (c.ms == null ? undefined : t('用时 {ms} 毫秒', { ms: c.ms }));
</script>

{#if src?.load === 'failed'}<Row label={t('最近调用')} value="—" stale />
{:else if src?.value === undefined}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
{:else}
  {#each src?.value?.calls || [] as c, i (i)}
    <TableRow two cols="112px minmax(0,1fr) 72px" narrow="minmax(0,1fr) auto">
      {#if !tight}<span class="lk-qy tm">{whenText(c.at)}</span>{/if}
      <span class="tx"><b use:fadeOverflow>{c.tool}{#if !arg && c.client}<em>{c.client}</em>{/if}</b>{#if c.summary}<i title={tr(c.summary)} use:fadeOverflow>{tr(c.summary)}</i>{/if}</span>
      <span class="rs"><span class={tone(c)} title={took(c)}>{word(c)}</span>{#if tight}<i>{whenText(c.at)}</i>{/if}</span>
    </TableRow>
  {:else}<Empty text={t('暂无调用记录')} />{/each}
{/if}

<style>
  .tm { font-variant-numeric: tabular-nums; }
  .tx { display: grid; min-width: 0; padding: 8px 0; }
  .tx b { font-weight: 400; line-height: 20px; min-width: 0; overflow: hidden; white-space: nowrap; }
  .tx em { font-style: normal; font-size: 13px; color: var(--lk-ink2); margin-left: 8px; }
  .tx i { font: 400 12px/18px var(--lk-mono); color: var(--lk-ink2); min-width: 0; overflow: hidden; white-space: nowrap; }
  .rs { display: grid; justify-items: end; font-size: 13px; line-height: 18px; color: var(--lk-ink2); }
  .rs i { font-style: normal; color: var(--lk-ink3); font-variant-numeric: tabular-nums; }
  .rs .warn { color: var(--lk-warn); }
  .rs .err { color: var(--lk-red); }
  :global(.look.phone) .tx b { font-size: 16px; line-height: 22px; }
</style>
