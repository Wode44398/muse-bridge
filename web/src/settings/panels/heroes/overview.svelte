<script>
  // 概况的头图：页名与状态，下面一座三孔桥。三孔是内存、处理器、存储，一样大（大小不表示数据）；石头是容量，水纹是此刻占用，读不到的那一孔没有月亮。
  // 桥面上走着的是进行中的对话，越久越靠右。平台托管时同一座桥，三孔换成平台分给的配额。
  // 关着远程管理又从远程连着时什么都读不到：只写页名，整页在岸上。
  import { untrack } from 'svelte';
  import { ui } from '../../../lib/state.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { Bridge, Head, LADDER, Spring, TEXT, along, clamp, stoneFor, useLook, usePage } from '../../ui.js';
  import adapter, { parts, partsLoad, runs } from '../../adapters/server.svelte.js';
  import { env } from '../../context.svelte.js';
  import { useShell } from '../../shell/ctx.js';
  import { keep } from '../../shell/keep.svelte.js';
  import { shown } from '../../shell/rows.svelte.js';
  import { lit } from '../../state/overview.svelte.js';
  let { calm = true } = $props();
  const pg = usePage(), lk = useLook(), { nav } = useShell();
  const word = (k) => adapter.cell(k)?.text || '';
  const subs = $derived([{ text: word('run'), tone: ui.offline ? 'err' : '' }, word('uptime'), word('version')].filter((s) => (typeof s === 'string' ? s : s.text)));
  const wet = $derived(pg.Y !== undefined);

  const load = $derived(partsLoad()), list = $derived(parts());
  // 一次都没读到：只有水面线和三个名字，出了错由页顶说
  const loading = $derived(!list.length), stale = $derived(load === 'stale' || load === 'failed');
  const UNIT = { mem: 2 ** 20, cpu: 1, sto: 2 ** 30 };
  const stones = (p) => { const n = p.cap / UNIT[p.id]; return n / stoneFor(n, LADDER[p.id]); };
  const items = $derived(loading ? ['mem', 'cpu', 'sto'].map((id) => ({ id, name: { mem: t('内存'), cpu: t('处理器'), sto: t('存储') }[id], st: 'running', w: 1, n: 8, u: null }))
    : list.map((p) => ({ id: p.id, name: p.name, st: 'running', w: 1, u: p.u, foot: stale ? p.text.split(' / ').at(-1) : p.text, ...(p.cap ? { n: stones(p) } : { bare: true, n: 1 }) })));
  // 三孔时半径由宽度定；少一孔（盘读不到）会宽出一截，封住高度改成平拱，不然桥面顶到页名
  const cap = $derived(items.length < 3 ? [133, 60] : null);
  const act = $derived.by(() => { const p = env.page('server/activity'); return !!p && shown(p); });
  keep(() => act);
  // 位置跟着读到的那一刻走，不逐秒挪：桥面上的标一直在滑会分心
  const riders = $derived(loading ? [] : runs().map((r) => ({ id: r.id, agent: r.agent, title: r.title, at: along((Date.now() - r.since) / 1000) })));

  // 宽屏的水面由外面的岸画，还在升降时桥不画，到位了再从岸上码起；手机上一页一条，由图画
  let bridge = $state(), entered = false;
  const show = new Spring(untrack(() => (calm ? 1 : 0)), TEXT);
  $effect(() => { if (calm && bridge && !entered) untrack(() => { entered = true; show.set(1); if (!loading) bridge.enter(); }); });
</script>

<Head title={t('概况')} {subs} />
{#if wet}
  <div style:opacity={clamp(show.v)}><Bridge bind:this={bridge} {items} {riders} names="under" {cap} line={lk.phone} label={t('服务器资源')} {loading} {stale} bind:hotRider={lit.run} onrider={act ? () => nav.push({ page: 'server/activity', tab: 'active' }) : undefined} /></div>
{:else}<div class="dry"></div>{/if}

<style>
  /* 没有图时把页头那一截让出来，和别的纯设置页一样高 */
  .dry { height: 112px; }
  :global(.look.phone) .dry { height: 158px; }
</style>
