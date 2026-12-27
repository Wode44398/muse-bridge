<script>
  // 一个人的定时任务，只读。点开看提示词；没允许看内容的只有名称、时间与状态
  import { untrack } from 'svelte';
  import { schedText } from '../../lib/routineText.js';
  import { t, tc } from '../../lib/i18n.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { Empty, Name, Row, Section, TableRow, useLook, usePage } from '../ui.js';
  import { of, person, show } from '../adapters/activity.svelte.js';
  import { whenText } from '../state/serverView.js';
  const lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.slim);
  const src = $derived(of('routines', person())), list = $derived(src.value?.routines || []);
  let open = $state('');
  $effect(() => { const s = src; open = ''; return untrack(() => show(s)); });
  const STATE = { running: [t('运行中'), ''], ok: [t('成功'), ''], error: [t('失败'), 'err'], stopped: [t('已停止'), ''], skipped: [t('已跳过'), ''] };
  const wordOf = (r) => (r.enabled === false ? [tc('开关', '停用'), ''] : STATE[r.lastStatus] || [t('未运行'), '']);
  const times = (r) => [r.nextRun ? t('下次 {time}', { time: whenText(r.nextRun) }) : '', r.lastRun ? t('上次 {time}', { time: whenText(r.lastRun) }) : ''];
  const id = (r) => r.id || r.name;
  const COLS = 'minmax(0,1fr) minmax(0,.9fr) 104px 104px 64px';
</script>

<Section title={t('定时任务')}>
  {#if src.load === 'failed'}<Row label={t('定时任务')} value="—" stale />
  {:else if src.value === undefined}{#each { length: 3 } as _, i (i)}<Row loading />{/each}
  {:else if !list.length}<Empty text={t('暂无定时任务')} />
  {:else}
    {#if !tight}<TableRow head cols={COLS}><span>{t('名称')}</span><span>{t('频率')}</span><span>{t('下次运行')}</span><span>{t('上次运行')}</span><span>{t('状态')}</span></TableRow>{/if}
    {#each list as r (id(r))}{@const [word, tone] = wordOf(r)}
      <TableRow two={tight} off={r.enabled === false} cols={COLS} slim="minmax(0,1fr) auto" narrow="minmax(0,1fr) auto" open={open === id(r)} onclick={() => (open = open === id(r) ? '' : id(r))} {detail}>
        {#if tight}<span class="tx"><b>{r.name || t('未命名')}</b><i>{[schedText(r.schedule), ...times(r)].filter(Boolean).map((s) => s.replaceAll(' ', '\u00a0')).join(' · ')}</i></span>
        {:else}<Name name={r.name || t('未命名')} /><span class="lk-qy cut" title={schedText(r.schedule)} use:fadeOverflow>{schedText(r.schedule)}</span><span class="lk-qy num">{whenText(r.nextRun) || '—'}</span><span class="lk-qy num">{whenText(r.lastRun) || '—'}</span>{/if}
        <span class="lk-qy" class:lk-err={tone === 'err'}>{word}</span>
      </TableRow>
      {#snippet detail()}<p class="tx full">{r.hidden ? t('内容未授权查看') : r.prompt || t('无提示词')}</p>{/snippet}
    {/each}
  {/if}
</Section>

<style>
  .cut { min-width: 0; overflow: hidden; }
  .num { font-variant-numeric: tabular-nums; }
  .lk-qy.lk-err { color: var(--lk-red); }
  .tx { min-width: 0; padding: 10px 0; }
  .tx b { display: block; font-weight: 400; line-height: 20px; overflow-wrap: anywhere; }
  :global(.look.phone) .tx b { font-size: 16px; line-height: 22px; }
  .tx i { font-style: normal; font-size: 13px; line-height: 18px; color: var(--lk-ink3); word-break: keep-all; overflow-wrap: anywhere; }
  .full { padding: 0 !important; font-size: 13px; line-height: 20px; color: var(--lk-ink2); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; max-height: 240px; overflow: auto; }
</style>
