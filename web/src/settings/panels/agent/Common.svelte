<script>
  // 分页首页的「常用」：把别的页里的几行原样再画一遍，读写、确认、写操作的结果都是同一份。最多六行；此刻不出现的（身份、条件）跟着不出
  import { t } from '../../../lib/i18n.js';
  import { env, manifest } from '../../context.svelte.js';
  import { rowIds } from '../../core/target.js';
  import { resolvePage } from '../../core/resolve.js';
  import RowView from '../../shell/RowView.svelte';
  import { Row } from '../../ui.js';
  /** rows：行 id */
  let { rows = [] } = $props();
  const home = $derived(new Map(manifest.pages.filter((p) => !p.arg && !p.legacy).flatMap((p) => p.sections.flatMap((s) => s.rows.flatMap((r) => rowIds(r).map((id) => [id, p.id]))))));
  /** null：还没读到，先占一行，免得读到了把下面推开；undefined：读取失败；false：这个身份没有这一行 */
  const list = $derived.by(() => {
    const pages = new Map([...new Set(rows.map((id) => home.get(id)).filter(Boolean))].map((id) => [id, resolvePage(env, { page: /** @type {string} */ (id) })]));
    return rows.map((id) => { const v = pages.get(/** @type {string} */ (home.get(id))); return (v?.state && v.sections.flatMap((s) => s.rows).find((r) => r.id === id)) || (v && v.state !== false && v.waiting && !v.failed ? null : v?.failed ? undefined : false); });
  });
</script>

{#each list as row, i (rows[i])}{#if row}<RowView {row} owner={row.owner} />{:else if row === null}<Row loading />{/if}{/each}
{#if list.includes(undefined) && !list.some(Boolean)}<Row label={t('读取失败')} />{/if}
