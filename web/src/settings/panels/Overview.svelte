<script>
  // 概况的正文：待处理、进行中、在线、程序。没有设置项；待处理里能当场办的（重新启动）就地确认，其余跳到能处理的那一页。
  import { me } from '../../lib/state.svelte.js';
  import { t, tc } from '../../lib/i18n.js';
  import { Empty, Fold, Key, Row, Section } from '../ui.js';
  import adapter, { diagnostics, place, runs, todoList } from '../adapters/server.svelte.js';
  import fleet from '../adapters/fleet.svelte.js';
  import { cx, env } from '../context.svelte.js';
  import { pendingItems } from '../restart.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import RestartRow from '../shell/RestartRow.svelte';
  import { childPages, rowsOf, shown } from '../shell/rows.svelte.js';
  import { lit } from '../state/overview.svelte.js';
  import { serverUpdate } from '../state/server-update.svelte.js';
  import { clockText } from '../state/serverView.js';
  const { nav } = useShell();
  const hosted = $derived(!!me.features?.fleet);
  const can = (id) => { const p = env.page(id); return !!p && shown(p); };
  /** 去得了才可点 @param {import('../manifest/types').Loc | undefined} loc */
  const to = (loc) => (loc && can(loc.page) ? { chev: 'go', onclick: () => nav.push(loc) } : {});

  const cell = (k) => adapter.cell(k);
  const first = $derived(cell('parts')?.value === undefined && cell('runs')?.value === undefined);
  const old = $derived(['stale', 'failed'].includes(cell('runs')?.load || ''));
  const list = $derived(todoList()), waits = $derived(pendingItems().length);
  const live = $derived(runs()), known = $derived(cell('runs')?.value !== undefined);

  // 时长在这里往下数；窗口在后台时不数
  let now = $state(Date.now());
  $effect(() => { if (!live.length || old) return; now = Date.now(); const id = setInterval(() => { if (!document.hidden) now = Date.now(); }, 1000); return () => clearInterval(id); });

  const build = $derived(cell('version')), version = $derived([build?.text, serverUpdate.value?.newer ? t('可更新至 {v}', { v: serverUpdate.value.latest }) : ''].filter(Boolean).join(' · '));
  /** 整机的数一次都没读到，又不是还在读 */
  const dead = $derived(cell('parts')?.value === undefined && cell('parts')?.load === 'failed'), where = $derived(place());
  const facts = $derived(diagnostics());
  let diag = $state(false);
  // 手机上没有左栏，概况就是服务器这一组的目录
  const rest = $derived(cx.wide ? [] : childPages(env.page('server/overview')).flatMap(rowsOf));
</script>

{#snippet key(tone)}<Key s={13} k={tone} />{/snippet}
{#snippet value(id, label, k, loc)}{@const c = cell(k)}{#if c}{@const lost = c.value === undefined && c.load === 'failed'}<Row {id} {label} value={lost ? '—' : c.text || ''} loading={c.value === undefined && !lost} stale={lost || c.load === 'stale'} {...to(loc)} />{/if}{/snippet}
{#snippet quota(id, label, k)}{@const c = fleet.cell(k)}{@const lost = c?.value === undefined && c?.load === 'failed'}<Row {id} {label} value={lost ? '—' : c?.text || ''} loading={c?.value === undefined && !lost} stale={lost || c?.load === 'stale'} {...to({ page: 'server/data', row: `data.${k}` })} />{/snippet}
{#snippet diagnosis()}
  {#if facts.length}<Row id="overview.diag" label={t('诊断信息')} chev="open" expanded={diag} onclick={() => (diag = !diag)} />{:else}<Row id="overview.diag" label={t('诊断信息')} value={dead ? '—' : ''} loading={!dead} stale={dead} />{/if}
  <Fold open={diag && facts.length > 0}>{#each facts as d (d.id)}<Row label={d.label} value={d.value.length > 26 ? '' : d.value} sub={d.value.length > 26 ? d.value : ''} />{/each}</Fold>
{/snippet}

<div class="lk-duo">
  {#if first && cell('parts')?.load !== 'failed'}
    {#each [tc('server', '待处理'), t('进行中')] as title (title)}<Section {title}>{#each { length: 3 } as _, i (i)}<Row loading />{/each}</Section>{/each}
  {:else}
    {#if list.length || waits}
      <Section id="todo" title={tc('server', '待处理')}>
        {#each list as x (x.id)}<Row label={x.text} {...to(x.go)}>{#snippet lead()}{@render key(x.tone)}{/snippet}</Row>{/each}
        <RestartRow />
      </Section>
    {/if}
    <!-- 没有待处理时独占一行：下面「在线」「程序」仍然左右并排，不剩一节孤零零的 -->
    <div class:full={!hosted && !list.length && !waits}><Section id="live" title={t('进行中')} note={old || !live.length ? '' : tc('server', '{n} 项', { n: live.length })}>
      {#each live as r (r.id)}<Row mark={r.agent} label={r.title} who={hosted || !me.features?.multiUser ? '' : r.who} value={old ? '' : clockText((now - r.since) / 1000)} stale={old} hov={lit.run === r.id} onhover={(on) => { lit.run = on ? r.id : null; }}
        onclick={can('server/activity') ? () => nav.push({ page: 'server/activity', tab: 'active' }) : null} />{/each}
      {#if !live.length}{#if known}<Empty text={t('暂无进行中的对话')} />{:else}<Row label={t('进行中的对话')} value="—" stale />{/if}{/if}
    </Section></div>
    {#if hosted}
      <Section id="mine" title={t('实例')}>
        {@render quota('overview.expires', t('有效期至'), 'expires')}
        {@render quota('overview.backup', t('上次备份'), 'backupAt')}
        {@render diagnosis()}
      </Section>
    {:else}
      <Section id="online" title={t('在线')}>
        {@render value('overview.members', t('成员'), 'members', { page: 'server/members' })}
        {@render value('overview.devices', tc('server', '设备'), 'devices', { page: 'server/devices' })}
        {@render value('overview.routines', t('运行中的定时任务'), 'routines', { page: 'server/activity', tab: 'routines' })}
      </Section>
      <Section id="program" title={t('程序')}>
        <Row id="overview.version" label={tc('server', '版本')} value={version || (build?.load === 'failed' ? '—' : '')} loading={!!build && !version && build.load !== 'failed'} stale={build?.load === 'failed'} {...to({ page: 'server/dist' })} />
        <Row id="overview.place" label={t('部署方式')} value={where || (dead ? '—' : '')} loading={!where && !dead} stale={dead && !where} />
        {@render diagnosis()}
      </Section>
    {/if}
  {/if}
</div>
{#if rest.length}
  <div class="all"><Section title={t('全部设置')}>
    {#each rest as r (r.key)}<Row icon={r.icon} label={r.label} value={r.value} tag={r.tag} chev="go" onclick={() => nav.push(r.loc)} />{/each}
  </Section></div>
{/if}

<style>
  .all { margin-top: 28px; }
  .full { grid-column: 1 / -1; }
</style>
