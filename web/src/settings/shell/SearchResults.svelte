<script>
  // 搜索结果：就是那一行本身，能直接改；第二行写着它在哪，点它跳过去。动作、列表、面板里的条目和整表保存的行只能跳过去。
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { Empty, Row, Section } from '../ui.js';
  import { adapter, loadExt, readFrom } from '../adapters/index.js';
  import { env, extHere, manifest } from '../context.svelte.js';
  import { parseLoc } from '../core/loc.js';
  import { splitRef } from '../core/refs.js';
  import { entries, find } from '../core/search.js';
  import { useShell } from './ctx.js';
  import { onReconnect } from './reconnect.svelte.js';
  import RowView from './RowView.svelte';
  let { q } = $props();
  const { nav } = useShell();
  const word = $derived(q.trim());
  const all = $derived(entries(env, manifest));
  const hits = $derived(find(all, q));
  const isPage = (e) => !e.row && !parseLoc(e.loc)?.row;
  const pages = $derived(hits.filter(isPage)), rows = $derived(hits.filter((e) => !isPage(e)));
  // 只有写着值的行要取数。动作、列表那几种行的 id 不是「适配层.键」，拿它去找会找出一个不存在的适配层
  const ids = $derived([...new Set(hits.filter((e) => e.row && 'bind' in e.row).map((e) => splitRef(e.row.bind)[0]))].sort().join());
  const fetchAll = (list, force) => { for (const id of list) { const a = adapter(id); if (!a) { if (extHere(id)) loadExt(id); } else if (!a.lazy) readFrom(a, force).catch(() => {}); } };
  // 每敲一个字结果就换一批，只取新出现的：上一批里就有的已经取过
  let had = /** @type {string[]} */ ([]);
  $effect(() => { const list = ids ? ids.split(',') : []; untrack(() => { fetchAll(list.filter((id) => !had.includes(id))); had = list.filter(adapter); }); });
  // 搜索结果不属于哪一页，PageLive 管不到：断线期间没读到的，连上以后在这里重读
  onReconnect(() => fetchAll(ids ? ids.split(',') : [], true));
  const page = (e) => env.page(parseLoc(e.loc)?.page || '');
  const open = (e) => { const loc = parseLoc(e.loc); if (loc) nav.go(loc); };
</script>

{#if pages.length}<Section title={t('页面')}>
  {#each pages as e (e.loc)}<Row id={e.loc} label={e.label} path={e.path.join(' › ')} onpath={() => open(e)} find={word} tag={page(e)?.legacy ? t('旧版') : ''} chev="go" onclick={() => open(e)} />{/each}
</Section>{/if}
{#if rows.length}<Section title={t('设置项')}>
  {#each rows as e (e.loc)}
    {#if e.row && e.here}<RowView row={e.row} path={e.path.join(' › ')} onpath={() => open(e)} find={word} />
    {:else}<Row id={e.row?.id || e.loc} label={e.label} path={e.path.join(' › ')} onpath={() => open(e)} find={word} danger={!!e.row?.danger} chev="go" onclick={() => open(e)} />{/if}
  {/each}
</Section>{/if}
{#if !hits.length}<Empty text={t('没有匹配的设置')} />{/if}
