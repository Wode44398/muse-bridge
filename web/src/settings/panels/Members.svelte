<script>
  // 成员名单。大家共用一台服务器，额度只是各自的上限，加起来不等于总量，所以没有桥，就是一张表。读取失败、旧数据由页顶说
  import { sa } from '../../lib/serverAdmin.svelte.js';
  import { me } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Empty, Mark, Name, Row, TableRow, useLook, usePage } from '../ui.js';
  import adapter, { closed } from '../adapters/members.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { effective, hot, shutBy, shutName, tagOf, tierName, turns, uid } from '../state/membersView.js';
  import { acting, viewCell } from '../write.svelte.js';
  const { nav } = useShell(), lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.tight);
  const multi = $derived(!!me.features?.multiUser), c = $derived(adapter.cell('list')), old = $derived(c?.load === 'stale');
  const FLAGS = ['enabled', 'tier', 'service', 'name'];
  /** 这个人身上还没落定的改动，最该说的一种 */
  function doing(u) {
    const at = { arg: uid(u) };
    if (acting('members.archive', at) || acting('members.purge', at)) return { text: t('正在删除…'), tone: '' };
    const s = [...FLAGS.map((k) => viewCell('members.u.' + k, at)), ...sa.agentStatus.map((a) => viewCell('members.u.page', { ...at, item: a.id }))].map((x) => x?.state);
    return s.includes('unverified') ? { text: t('尚未核实'), tone: 'warn' } : s.includes('waiting') ? { text: t('仍在处理'), tone: 'warn' } : null;
  }
  const NONE = $derived(!multi ? t('暂无服务账号') : closed() ? t('暂无成员。可新建账号，或开放注册后生成邀请码。') : t('暂无成员。可生成邀请码供对方注册，或新建账号。'));
</script>

{#snippet used(n, max, name, dim)}<span class="n" class:warn={hot(n, max)} class:dim>{#if name}<u>{name}</u>{/if}<b>{n}</b>{max ? ` / ${max}` : ''}</span>{/snippet}
{#snippet pages(u, dim)}<span class="pg" class:dim>{#each effective(u, sa.agentStatus) as id (id)}<Mark {id} s={16} mono />{:else}—{/each}</span>{/snippet}

{#if c?.value === undefined}{#if c?.load === 'failed'}<Row label={t('名单')} value="—" stale />{:else}{#each { length: 4 } as _, i (i)}<Row loading />{/each}{/if}
{:else if !sa.users.length}<Empty text={NONE} />
{:else}
  <div class="tb">
    {#if !tight}<TableRow head cols="minmax(0,1fr) 84px 92px 76px 100px" slim="minmax(0,1fr) 84px 92px 76px"><span>{multi ? t('成员') : t('服务账号')}</span><span>{t('今日轮次')}</span><span>{t('近 7 日')}</span><span>{t('权限')}</span><span class="lk-wide">{t('可用分页')}</span></TableRow>{/if}
    {#each sa.users as u (uid(u))}
      {@const n = turns(u)}{@const shut = shutName(shutBy(u, multi))}{@const tag = doing(u) || tagOf(u)}{@const dim = old || !!shut}
      <TableRow id="members.list:{uid(u)}" two={tight} off={dim} cols="minmax(0,1fr) 84px 92px 76px 100px" slim="minmax(0,1fr) 84px 92px 76px" narrow="minmax(0,1fr) auto" onclick={() => nav.push({ page: 'server/member', arg: uid(u) })}>
        {#if tight}
          <span class="two"><Name name={u.name} sub={tag.text} tone={tag.tone} />{#if n}{@render used(n.day, n.dayMax, t('今日'), dim)}{/if}</span>
          <span class="two end"><span class="lk-qy">{shut || tierName(u)}</span>{@render pages(u, dim)}</span>
        {:else}
          <Name name={u.name} sub={tag.text} tone={tag.tone} />
          {#if n}{@render used(n.day, n.dayMax, '', dim)}{@render used(n.week, n.weekMax, '', dim)}{:else}<span class="n">—</span><span class="n">—</span>{/if}
          <span class="lk-qy">{shut || tierName(u)}</span><span class="lk-wide">{@render pages(u, dim)}</span>
        {/if}
      </TableRow>
    {/each}
  </div>
{/if}

<style>
  .tb :global(.lk-rw) { column-gap: 14px; }
  /* 名字让着后面那句：要处理的事不能被切掉 */
  .tb :global(.lk-nmc i) { flex: none; }
  .n { font-size: 13px; line-height: 18px; color: var(--lk-ink3); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .n b { font-size: 14px; color: var(--lk-ink); }
  .n u { margin-right: 6px; }
  .n.warn, .n.warn b { color: var(--lk-warn); }
  .n.dim b { color: var(--lk-ink3); }
  .pg { display: flex; align-items: center; gap: 5px; height: 18px; color: var(--lk-ink2); }
  .pg.dim { opacity: .55; }
  .two { display: grid; gap: 4px; min-width: 0; padding: 10px 0; }
  .two.end { justify-items: end; }
  .two :global(.lk-qy) { font-size: 14px; line-height: 20px; }
</style>
