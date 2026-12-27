<script>
  // 触屏上推入的选择页：只有这一组选项，对勾是同一枚，滑到新选的那一行；选完留在原地，自己返回
  import { t } from '../../lib/i18n.js';
  import { Empty, Page, PickList, Search } from '../ui.js';
  import { adapterOf } from '../adapters/index.js';
  import { askOf, closeAsk, hostAsk } from '../ask.svelte.js';
  import { cx } from '../context.svelte.js';
  import { text } from '../core/resolve.js';
  import { draftOf, setDraft } from '../draft.svelte.js';
  import { formatLoc, parseLoc } from '../core/loc.js';
  import { listed } from '../core/options.js';
  import { Ask, outcome } from '../ui.js';
  import { act, blocked, keyOf, reset, viewCell, write } from '../write.svelte.js';
  import { useShell } from './ctx.js';
  import Bar from './Bar.svelte';
  let { row, at, active = true, room = 0 } = $props();
  const { nav } = useShell();
  const cell = $derived(viewCell(row.bind, at));
  const form = $derived(row.save === 'form');
  const page = $derived.by(() => { const l = parseLoc(row.loc); return l ? formatLoc({ page: l.page, arg: l.arg }) : ''; });
  const wait = $derived(cell?.state === 'saving' || cell?.state === 'waiting');
  const value = $derived.by(() => { const d = form ? draftOf(page, row.bind, at) : undefined; return d ? d.value : wait ? cell.next : cell?.value; });
  const given = $derived((row.options || cell?.options || []).map((o) => ({ ...o, label: text(o.label, cx, at), desc: text(o.desc, cx, at), off: text(o.off, cx, at) })));
  // 现在的值不在选项里时也列出来，看得见现在是什么
  const all = $derived(/** @type {any[]} */ (value === undefined || value === null ? given : listed(given, value, cell?.text)));
  let q = $state(''), y = $state(0);
  const list = $derived(q.trim() ? all.filter((o) => `${o.label} ${o.desc}`.toLowerCase().includes(q.trim().toLowerCase())) : all);
  const spell = (c) => (!c || c === 'ask' ? c : { on: c.on, title: text(c.title, cx, at), body: text(c.body, cx, at), yes: text(c.yes, cx, at) });
  const how = $derived({ confirm: spell(row.confirm), danger: row.danger, restart: row.restart });
  async function choose(v) {
    if (form) { setDraft(page, row.bind, at, v, how); return; }
    await write(row.bind, v, at, how);
    if (row.preview && viewCell(row.bind, at)?.value === v) act(row.preview, at);
  }
  const host = { live: () => active };
  $effect(() => hostAsk(keyOf(row.bind, at), host));
  const word = $derived(form ? null : outcome(cell?.state === 'failed' ? 'rejected' : cell?.state, cell?.error));
  const onreset = $derived(cell?.changed && !form && cell.state === 'ok' && adapterOf(row.bind)?.reset ? () => reset(row.bind, at, how) : null);
</script>

<Page title={row.label} subs={[word ? { text: word.text, tone: word.tone } : ' ']} class="scroll" pad={cx.wide ? Math.max(40, (room - 800) / 2) : null} shore={!cx.wide} onback={cx.wide ? () => nav.pop() : null} bind:scrolled={y}>
  <div class="lk-flow">
    {#if row.search || all.length > 12}<div class="s"><Search side bind:value={q} label={t('搜索')} /></div>{/if}
    <PickList options={list} {value} label={row.label} state={wait ? cell.state : ''} disabled={!!blocked(row.bind, at)} onchange={choose} {onreset} />
    {#if q.trim() && !list.length}<Empty text={t('无匹配结果')} />{/if}
    <Ask ask={askOf(host)} onclose={closeAsk} />
  </div>
</Page>
{#if !cx.wide}<Bar title={row.label} show={y > 34} />{/if}

<style>
  /* 搜索框底下已经有一道线，第一行不再画 */
  .s { margin: 0 -12px; }
  .s + :global(.lk-pkl > .lk-it:first-child::before) { display: none; }
</style>
