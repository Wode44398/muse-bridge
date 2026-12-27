<script>
  // 一节：标题、标题旁的小动作、一段提示、折起。读数据的几种情形由每一行自己画（标签照常，值的位置是一截点线），读取失败由页顶统一说。
  import { t } from '../../lib/i18n.js';
  import { Act, Section } from '../ui.js';
  import { cx } from '../context.svelte.js';
  import { text } from '../core/resolve.js';
  import { acting } from '../write.svelte.js';
  import { useShell } from './ctx.js';
  import { keep } from './keep.svelte.js';
  import RowView from './RowView.svelte';
  /** owner：本页的缺省归属；target：直达要落的行，在收着的节里时先展开 */
  let { section, arg = undefined, owner = '', target = '' } = $props();
  const { nav } = useShell();
  const at = $derived(arg ? { arg } : undefined);
  let open = $state(false), shown = '';
  // 只在换了目标时展开一次：这一节随数据重算时，用户自己收起来的不能又弹开
  $effect(() => { if (target && target !== shown && section.fold && section.rows.some((r) => r.id === target || r.find?.some((f) => f.row === target))) { shown = target; open = true; } });
  // 归服务器、又出现在别处的节：标明只有管理员看得到
  const own = $derived(section.owner || owner);
  keep(() => own);
  const tag = $derived(section.admin || (own === 'server' && owner !== 'server') ? t('仅管理员') : '');
  const run = (a) => nav.follow({ act: a.act }, at, { how: { danger: a.danger, confirm: a.confirm && a.confirm !== 'ask' ? { on: a.confirm.on, title: text(a.confirm.title, cx, at), body: text(a.confirm.body, cx, at), yes: text(a.confirm.yes, cx, at) } : a.confirm } });
</script>

{#snippet acts()}{#each section.acts || [] as a (a.id)}<Act busy={acting(a.act, at)} busyText={a.busy || t('处理中…')} done={a.done || ''} onclick={() => run(a)}>{a.label}</Act>{/each}{/snippet}

<Section id={section.id} title={section.title} desc={section.note} note={tag} fold={section.fold} bind:open act={section.acts?.length ? acts : null}>
  {#each section.rows as row (row.id)}<RowView {row} {arg} owner={own} />{/each}
</Section>
