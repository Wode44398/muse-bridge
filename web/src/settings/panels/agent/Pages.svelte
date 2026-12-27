<script>
  // 手机分页首页的「全部设置」：清单里这一页的子页一行一个。宽屏左栏里已经展开着同一列，不再画；
  // 没登录的人例外：这一页只剩它，不画就是空的
  import { t } from '../../../lib/i18n.js';
  import { Row, Section } from '../../ui.js';
  import { cx, env } from '../../context.svelte.js';
  import { useShell } from '../../shell/ctx.js';
  import { childPages, rowsOf } from '../../shell/rows.svelte.js';
  import { viewCell } from '../../write.svelte.js';
  /** values：{ 页 id: 行尾写哪个键 }。不写在页的 value 上：那样一打开设置就要去取 */
  let { page, values = {} } = $props();
  const { nav } = useShell();
  const rows = $derived.by(() => { const p = env.page(page); return p && (!cx.wide || cx.who?.includes('guest')) ? childPages(p).flatMap(rowsOf) : []; });
  const said = (id) => { const c = values[id] ? viewCell(values[id]) : null; return c?.text ?? ''; };
</script>

{#if rows.length}<Section title={t('全部设置')}>
  {#each rows as r (r.key)}<Row label={r.label} value={r.value || said(r.loc.page)} tag={r.tag} chev="go" onclick={() => nav.push(r.loc)} />{/each}
</Section>{/if}
