<script>
  // 设备记录。不带 arg 是全部设备的，kind 是哪一类，配对记录归在「安全」；带 arg 是某一台最近的。读取失败、旧数据由页顶说
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { Empty, Name, Row, TableRow, useLook, usePage } from '../ui.js';
  import { audit, auditOf, deviceName, owner, pairs, readLog } from '../adapters/serverDevices.svelte.js';
  import { AUDIT, auditLine, mergeAudit } from '../state/deviceView.js';
  let { arg = undefined, kind = 'all' } = $props();
  const lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.slim);   // 窄的两档都没有地方分三栏，细节写在第二行
  const src = $derived(arg ? auditOf(arg) : audit);
  $effect(() => { const id = arg; return untrack(() => readLog(id)); });
  const list = $derived((arg ? src.value?.entries || [] : mergeAudit(src.value?.entries, pairs.value?.entries).filter(AUDIT[kind] || AUDIT.all)).slice(0, arg ? 20 : 80).map((e) => auditLine(e, { who: owner, device: (id) => (arg ? '' : deviceName(id)) })));
</script>

{#if src.load === 'failed'}<Row label={t('最近记录')} value="—" stale />
{:else if src.value === undefined}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
{:else}
  {#each list as e, i (i)}
    <TableRow two={tight} cols="112px 176px minmax(0,1fr)" narrow="minmax(0,1fr) auto">
      {#if tight}<span class="tx"><b>{e.what}</b><i class:lk-err={e.bad}>{[e.on, e.text].filter(Boolean).join(' · ')}</i></span><span class="lk-qy tm">{e.at}</span>
      {:else}<span class="lk-qy tm">{e.at}</span><Name name={e.what} /><span class="lk-qy dt" class:lk-err={e.bad} title={e.text} use:fadeOverflow>{[e.on, e.text].filter(Boolean).join(' · ')}</span>{/if}
    </TableRow>
  {:else}<Empty text={t('暂无记录')} />{/each}
{/if}

<style>
  .tm { font-variant-numeric: tabular-nums; }
  .lk-qy.lk-err { color: var(--lk-red); }
  .dt { min-width: 0; overflow: hidden; }
  /* 手机上没有别的办法看全：细节折行，不截断 */
  .tx { padding: 10px 0; min-width: 0; }
  .tx b { font-weight: 400; line-height: 20px; display: block; }
  :global(.look.phone) .tx b { font-size: 16px; line-height: 22px; }
  .tx i { font-style: normal; font-size: 13px; line-height: 18px; color: var(--lk-ink2); overflow-wrap: anywhere; }
  .tx i.lk-err { color: var(--lk-red); }
</style>
