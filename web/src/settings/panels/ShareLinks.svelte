<script>
  // 分享链接名单：文件的直链与分享空间。all 是整台服务器的（只给管理员），不写只列自己的。点开一行是复制与撤销。
  import { t, tr } from '../../lib/i18n.js';
  import { me } from '../../lib/state.svelte.js';
  import { fmtSize } from '../../lib/files/common.js';
  import { copyText } from '../../lib/clipboard.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { sa } from '../../lib/serverAdmin.svelte.js';
  import { Act, Empty, Ic, Row, TableRow, useLook, usePage } from '../ui.js';
  import adapter, { shareLinks } from '../adapters/shares.svelte.js';
  import { act, acting, broke } from '../write.svelte.js';
  import { ownerName } from '../state/deviceView.js';
  import { shareState } from '../state/networkView.js';
  import { whenText } from '../state/serverView.js';
  let { all = false } = $props();
  const lk = useLook(), pg = usePage(), tight = $derived(lk.phone || pg.tight), c = $derived(adapter.cell(all ? 'all' : 'mine')), list = $derived(shareLinks(all)), old = $derived(c?.load === 'stale');
  let open = $state(''), ask = $state.raw(/** @type {any} */ (null));
  const size = (n) => (n == null ? '' : fmtSize(n));
  const who = (x) => (all && me.features?.multiUser ? ownerName(x.owner, sa.users) : '');
  const sort = (x) => (x.kind === 'space' ? t('分享空间') : '');
  const count = (x) => (x.kind === 'space' ? t('{n} 个文件', { n: x.count || 0 }) : x.maxDownloads ? t('{n} / {max} 次', { n: x.downloads || 0, max: x.maxDownloads }) : t('打开 {n} 次', { n: x.hits || 0 }));
  const STATE = { expired: t('已过期'), spent: t('次数已用尽') };
  const until = (x) => STATE[shareState(x)] || (x.expiresAt ? t('{time} 到期', { time: whenText(x.expiresAt) }) : t('长期有效'));
  const sub = (x) => [tight ? who(x) : '', sort(x), size(x.size ?? x.bytes), x.locked ? t('有密码') : '', tight ? count(x) : ''].filter(Boolean).map((s) => s.replaceAll(' ', '\u00a0')).join(' · ');
  async function copy(x) { const ok = await copyText(x.url || location.origin + x.path); showToast(ok ? t('已复制链接') : t('复制失败'), ok ? 'ok' : 'err'); }
  const drop = (x) => { ask = { id: x.token, q: t('撤销「{name}」的分享链接？', { name: x.name }), t: x.kind === 'space' ? t('链接将立即失效，分享空间中的文件一并删除。') : t('链接将立即失效，文件本身不受影响。'), yes: t('撤销'), red: true, fn: () => act('shares.revoke', { item: x.token }, { inline: true }) }; };
</script>

{#if c?.value === undefined}{#if c?.load === 'failed'}<Row label={t('分享链接')} value="—" stale />{:else}{#each { length: 2 } as _, i (i)}<Row loading />{/each}{/if}
{:else if !list.length}<Empty text={t('暂无分享链接')} />
{:else}
  {#each list as x (x.token)}
    {@const dead = !!shareState(x)}{@const why = broke('shares.revoke', { item: x.token })}
    <TableRow two off={old || dead} cols="24px minmax(0,1fr) {who(x) ? '92px ' : ''}104px 132px" slim="24px minmax(0,1fr) 132px" narrow="24px minmax(0,1fr) auto" open={open === x.token} onclick={() => { open = open === x.token ? '' : x.token; ask = null; }} {detail} ask={ask?.id === x.token ? ask : null} onask={() => (ask = null)}>
      <span class="ic"><Ic n={x.kind === 'space' ? 'folder' : 'log'} s={20} /></span>
      <span class="lk-nmc stack nm"><b use:fadeOverflow>{x.name || t('未命名')}</b><i class:lk-err={!!why} use:fadeOverflow>{why ? tr(why) : sub(x)}</i></span>
      {#if who(x)}<span class="lk-qy lk-wide wh" use:fadeOverflow>{who(x)}</span>{/if}
      <span class="lk-qy lk-wide r">{count(x)}</span>
      <span class="lk-qy r">{until(x)}</span>
    </TableRow>
    {#snippet detail()}{#if !dead}<Act onclick={() => copy(x)}>{t('复制链接')}</Act>{/if}<Act busy={acting('shares.revoke', { item: x.token })} busyText={t('正在撤销…')} disabled={old} onclick={() => (ask?.id === x.token ? (ask = null) : drop(x))}>{t('撤销')}</Act>{/snippet}
  {/each}
{/if}

<style>
  .ic { display: grid; place-items: center; color: var(--lk-ink2); }
  /* 图标到字和别处的行一样宽 */
  .nm { margin-left: -6px; }
  :global(.look.phone) .nm { margin-left: -4px; }
  /* 手机上主人、次数都在第二行，折行写全 */
  :global(.look .lk-page.tight) .nm { padding: 10px 0; }
  :global(.look .lk-page.tight) .nm i { white-space: normal; word-break: keep-all; }
  .wh { min-width: 0; overflow: hidden; }
  .r { text-align: right; font-variant-numeric: tabular-nums; }
</style>
