<script>
  // 某个账号的头：名字、套餐、状态，下面每个周期一条尺寸线，画还剩多少，和页头的额度、账号明细同一个口径。没有数的那条写「—」和原因，不画成空的
  import { t } from '../../../lib/i18n.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { Head, Meter, leftPct, usePage } from '../../ui.js';
  import { reloadAdapter } from '../../adapters/index.js';
  import { cx, env } from '../../context.svelte.js';
  import { text } from '../../core/resolve.js';
  import { useShell } from '../../shell/ctx.js';
  import { viewCell } from '../../write.svelte.js';
  import { usesAt } from '../../state/pool.js';
  import { FAMILY, familyOf } from './families.js';
  let { page, arg } = $props();
  const { nav } = useShell(), pg = usePage();
  const pool = $derived(viewCell(`${FAMILY[familyOf(page)].pool}.accounts`)), a = $derived((pool?.value || []).find((x) => x.id === arg));
  const up = $derived(env.page(env.page(page)?.parent || ''));
  const TONE = { warn: 'warn', bad: 'err' }, uses = $derived(a ? usesAt(a, 'detail') : []);
  // 宽屏至少按三列排，几家的头对得齐；手机、右栏只剩手机那么宽时四项排成两行
  const cols = $derived(!pg.tight ? Math.max(3, Math.min(4, uses.length)) : uses.length > 3 ? 2 : Math.max(2, uses.length));
  const id = $derived(FAMILY[familyOf(page)].pool), stale = $derived(pool?.load === 'stale');
</script>

<Head title={a?.name || t('账号')} subs={a ? [a.plan, { text: a.status, tone: TONE[a.tone] || '' }, stale ? { text: t('用量读取失败'), tone: 'err', key: true, onclick: ui.offline ? undefined : () => reloadAdapter(id) } : null] : [' ']} onback={() => nav.pop()} back={up ? text(up.title, cx) : ''} />
<div class="use" class:phone={!cx.wide} class:stale role="group" aria-label={t('剩余额度')} style:--n={cols}>
  {#each uses as u (u.id)}
    <div><span>{u.label}</span>{#if u.p === null}<Meter p={0} on /><b>—</b>{:else}<Meter p={1 - u.p} hot={u.hot} on /><b class:lk-warn={u.hot}>{t('剩余 {n}%', { n: leftPct(1 - u.p) })}</b>{/if}<em>{u.note || '\u00a0'}</em></div>
  {/each}
</div>

<style>
  .use { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 22px 30px; max-width: calc(640px + var(--lk-pad) * 2); padding: 118px var(--lk-pad) 30px; }
  .use.phone { gap: 20px 16px; padding: 164px 20px 30px; }
  .use > div { display: grid; align-content: start; min-width: 0; }
  .use span { font-size: 13px; line-height: 18px; color: var(--lk-ink2); padding-bottom: 7px; }
  .use b { font-size: 14px; line-height: 20px; padding-top: 7px; font-variant-numeric: tabular-nums; }
  .use em { font-size: 12px; line-height: 16px; color: var(--lk-ink3); white-space: nowrap; overflow: hidden; }
  .stale { color: var(--lk-ink3); }
</style>
