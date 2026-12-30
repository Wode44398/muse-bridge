<script>
  // 线路名单：主线路、备用线路、局域网一张表，次序同头图说的是一件事：正在用的在最上面。点开是那一条自己的页。
  import { t, tc, tr } from '../../lib/i18n.js';
  import { markOf } from '../../lib/adminUserChange.js';
  import { fmtLineMs } from '../../lib/lines.js';
  import { loadLines, pl } from '../../lib/publicLines.svelte.js';
  import { findLine } from '../../lib/publicLinesView.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { Act, Empty, Ic, Notice, Rings, Row, Section, Strip, TableRow, circles, useLook, usePage } from '../ui.js';
  import adapter, { rings, routes } from '../adapters/network.svelte.js';
  import { certText, hostOf, stripOf, upText } from '../state/networkView.js';
  import { lit } from '../state/overview.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { nav } = useShell(), lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.tight);

  const list = $derived(routes()), d = $derived(pl.data), load = $derived(adapter.cell('routes')?.load), old = $derived(load === 'stale');
  const known = $derived(!!d || pl.unsupported), at = $derived(circles(rings(), lk.phone)), ids = $derived([...at.keys()]), radii = $derived([...at.values()].map((x) => x.share));
  // 正在添加、还没有结果的
  const pending = $derived(Object.keys(pl.marks).filter((o) => markOf(pl.marks, o) && !findLine(d, o)));
  const full = $derived(!!d && !d.managed.lines && d.available && d.lines.length >= d.max);
  // 通断、设备数、证书三列只有公网线路才有：一条都没有时不留空位，地址写得全；有的时候先保地址，通断条让位
  const lined = $derived(list.some((r) => r.line)), cols = $derived(lined ? '30px minmax(150px,1fr) minmax(80px,176px) 62px 62px 88px' : '30px minmax(0,1fr) 62px');
  const add = () => nav.follow({ sheet: 'LineAdd', title: t('添加线路') });
  /** 字和单位分开，一列里的单位对得齐 */
  const lag = (ms) => { const [n, u] = fmtLineMs(ms).split(' '); return { n, u }; };
  const strip = (r) => t('近 24 小时') + (upText(r.line.history, d.monitor) ? ' · ' + upText(r.line.history, d.monitor) : '');
</script>

{#snippet lagging(r)}<span class="lk-qt one lag">{#if r.ms === null}—{:else}{@const x = lag(r.ms)}<b>{x.n}</b>{x.u}{/if}</span>{/snippet}

<div class="nl">
<Section title={t('线路')} note={list.some((r) => r.line?.enabled) ? t('近 24 小时') : ''}>
  {#if pl.notice}<div class="nt"><Notice text={tr(pl.notice)} act={t('关闭')} onact={() => { pl.notice = ''; }} /></div>{/if}
  {#if !known}{#if load !== 'failed'}{#each { length: 3 } as _, i (i)}<Row loading />{/each}{:else}<Row label={t('公网线路')} value="—" stale />{/if}
  {:else}
    {#each list as r (r.id)}
      {@const c = certText(r.line?.cert)}{@const k = ids.indexOf(r.id)}
      <TableRow two kind="net" off={old || r.off} {cols} slim={lined ? '30px minmax(0,1fr) 120px 62px' : cols} narrow="32px minmax(0,1fr) auto" hov={lit.line === r.id} onhover={(on) => { lit.line = on ? r.id : null; }} onclick={() => nav.push({ page: 'server/line', arg: r.id })}>
        <span class="ic">{#if k >= 0}<Rings {radii} at={k} on={r.active && !r.down} down={r.down} s={tight ? 32 : 30} />{:else}<Ic n={r.lan ? 'server' : 'connect'} s={20} />{/if}</span>
        <span class="lk-nmc stack nm"><b use:fadeOverflow>{r.name}</b><i use:fadeOverflow>{#each r.flags as x (x)}<em class={x === tc('线路', '断开') ? 'lk-err' : r.off ? '' : 'lk-warn'}>{x}</em>{/each}{#each r.tags as x (x)}<em class:on={x === t('当前线路')}>{x}</em>{/each}</i></span>
        {#if lined}<span class="st">{#if r.line?.enabled}<Strip bad={stripOf(r.gaps, r.blank)} label={strip(r)} />{/if}</span>{/if}
        {@render lagging(r)}
        {#if lined}<span class="lk-qy lk-wide dv">{r.line?.enabled && r.line.devices ? t('{n} 台', { n: r.line.devices }) : ''}</span>
        <span class="lk-qy lk-wide ct {c.tone}">{c.text}</span>{/if}
        {#if tight && (c.text || r.line?.devices)}<span class="lk-qy ft" class:up={!r.line?.enabled}><span>{r.line?.enabled && r.line.devices ? t('{n} 台设备', { n: r.line.devices }) : ''}</span><span class={r.off ? '' : c.tone}>{c.text}</span></span>{/if}
      </TableRow>
    {/each}
    {#each pending as o (o)}{@const m = markOf(pl.marks, o)}<Row label={hostOf(o)} state={m === 'saving' ? 'saving' : m} value={t('正在添加…')} onrecheck={() => loadLines()} />{/each}
    {#if !list.length && !pending.length}<Empty text={t('暂无线路')} />{/if}
    {#if pl.unsupported}<p class="lk-hint foot">{t('当前服务器版本不支持线路管理，请更新服务器。')}</p>{/if}
    {#if d?.canAdd}<div class="add"><Row id="network.add" icon="plus" label={t('添加线路')} onclick={add} disabled={old} /></div>{/if}
    {#if d?.share?.mode === 'custom'}<Row label={t('分享链接地址')} value={hostOf(d.share.value || d.share.origin)} tone={d.share.valid === false ? 'err' : ''} sub={d.share.valid === false ? t('地址无效') : ''} />{/if}
    {#each [d?.managed?.lines, d?.managed?.share].filter(Boolean) as x (x.env)}<p class="lk-hint foot">{tr(x.text)}</p>{/each}
    {#if full}<p class="lk-hint foot">{t('备用线路最多 {n} 条。', { n: d.max })}</p>{/if}
  {/if}
</Section>
</div>

<style>
  .nt { padding: 0 0 8px; }
  .ic { display: grid; place-items: center; color: var(--lk-ink3); }
  .ic :global(.lk-gl) { color: var(--lk-ink); }
  .nm em { margin-right: 10px; }
  .nm em.on { color: var(--lk-ink); }
  .st { min-width: 0; display: grid; }
  .dv, .ct { text-align: right; }
  .warn { color: var(--lk-warn); }
  .err { color: var(--lk-red); }
  .foot { padding-top: 12px; }
  .foot + .foot { padding-top: 0; }
  .add :global(.lk-ld) { width: 30px; margin-right: 4px; }
  /* 「近 24 小时」写在通断条那一列上头 */
  :global(.look:not(.phone) .lk-page:not(.slim)) .nl :global(.lk-h2) { display: grid; grid-template-columns: minmax(198px, 1fr) minmax(80px, 176px) 62px 62px 88px 15px; column-gap: 18px; }
  :global(.look:not(.phone) .lk-page:not(.slim)) .nl :global(.lk-hx) { margin: 0; justify-self: start; }
  /* 手机：名字与延迟一行，下面是通断条，再下面是设备数与证书；箭头在正中 */
  :global(.look .lk-page.tight .lk-rw.net) { min-height: 66px; padding-top: 12px !important; padding-bottom: 13px !important; row-gap: 9px; column-gap: 14px; }
  :global(.look .lk-page.tight .lk-rw.net) > * { min-width: 0; }
  :global(.look .lk-page.tight) .ic { grid-area: 1 / 1; }
  :global(.look .lk-page.tight) .nm { grid-area: 1 / 2; }
  :global(.look .lk-page.tight) .lag { grid-area: 1 / 3; align-self: start; }
  :global(.look .lk-page.tight) .st { grid-area: 2 / 2 / 3 / 4; }
  :global(.look .lk-page.tight) .st:empty { display: none; }
  :global(.look .lk-page.tight) .ft { grid-area: 3 / 2 / 4 / 4; display: flex; justify-content: space-between; }
  :global(.look .lk-page.tight) .ft.up { grid-row: 2; }
  :global(.look .lk-page.tight .lk-rw.net > .lk-cv) { position: absolute; right: 12px; top: calc(50% - 7.5px); }
  :global(.look .lk-page.tight) .add :global(.lk-ld) { width: 32px; margin-right: 0; }
</style>
