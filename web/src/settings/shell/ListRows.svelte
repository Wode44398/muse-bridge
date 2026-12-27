<script>
  // 列表行：一项一行。每一项可以有标、说明、值、开关、小动作，各记各的写操作状态。
  // 有用量条的排成账号明细那张表，开关和动作都在点开的一行里；动作多于两个的也收进去
  import { t } from '../../lib/i18n.js';
  import { ui } from '../../lib/state.svelte.js';
  import Avatar from '../../components/account/Avatar.svelte';
  import { Act, Empty, Row, Switch, ToggleRow, UsageRow } from '../ui.js';
  import { adapterOf, cellOf, reloadAdapter, splitRef } from '../adapters/index.js';
  import { askOf, closeAsk, hostAsk } from '../ask.svelte.js';
  import { cx } from '../context.svelte.js';
  import { text } from '../core/resolve.js';
  import { unread } from '../core/unread.js';
  import { acting, blocked, broke, keyOf, recheck, retry, viewCell, wholeBusy, write } from '../write.svelte.js';
  import { useShell } from './ctx.js';
  let { row, at } = $props();
  const { nav, page: scope } = useShell();
  const a = $derived(adapterOf(row.items)), key = $derived(splitRef(row.items)[1]);
  const items = $derived(a?.items?.(key, at) || []);
  const load = $derived(cellOf(row.items, at)?.load || 'ready');
  const table = $derived(items.some((it) => it.meters?.length));
  const of = (it) => ({ ...at, item: it.id });
  const spell = (c, it) => (!c || c === 'ask' ? c : { on: c.on, title: text(c.title, cx, of(it)), body: text(c.body, cx, of(it)), yes: text(c.yes, cx, of(it)) });
  const how = (it) => ({ whole: row.whole, danger: row.danger, restart: row.restart, confirm: spell(row.confirm, it) });
  const run = (it, x) => nav.follow({ act: x.act }, of(it), { how: { danger: x.danger, confirm: spell(x.confirm, it), inline: true } });
  const again = () => reloadAdapter(splitRef(row.items)[0]);

  /* —— 确认画在问的那一项下面 —— */
  const hosts = new Map();
  const host = (it) => { let h = hosts.get(it.id); if (!h) hosts.set(it.id, (h = { live: () => scope?.active ?? true })); return h; };
  const asked = $derived(items.flatMap((it) => [it.toggle, ...(it.acts || []).map((x) => x.act)].filter(Boolean).map((r) => [keyOf(r, of(it)), it.id].join('\n'))).join('\r'));
  $effect(() => { const offs = (asked ? asked.split('\r') : []).map((s) => { const [k, id] = s.split('\n'); return hostAsk(k, host({ id })); }); return () => offs.forEach((f) => f()); });

  function said(it, c) {
    const x = (it.acts || []).map((y) => ({ y, why: broke(y.act, of(it)) })).find((y) => y.why);
    if (x) return { state: 'broken', error: x.why, onretry: () => run(it, x.y) };
    if (!c) return {};
    if (unread(c) === 'failed') return { state: 'unread', onretry: again };
    if (c.state === 'failed') return { state: 'rejected', error: c.error, onretry: () => retry(it.toggle, of(it)) };
    if (c.state === 'unverified') return { state: 'unverified', onrecheck: () => recheck(it.toggle, of(it)) };
    return c.state === 'saving' || c.state === 'waiting' ? { state: c.state } : {};
  }
  const TONE = { ok: 'ok', warn: 'warn', bad: 'err' };
  let open = $state(null);
  const many = (it) => (it.acts?.length || 0) > 2;
  const toggle = (it) => (open = open === it.id ? null : it.id);
  const opens = (it) => !!(it.acts?.length || it.toggle || it.go);   // 只给人看的（成员的用量）没有箭头
  const uses = (it) => it.meters.map((m) => ({ id: m.label, label: m.label, p: m.tone === 'off' ? null : m.value, note: m.text || '', hot: m.tone === 'warn' || m.tone === 'bad' }));
  const cols = $derived(items.find((it) => it.meters?.length)?.meters.map((m) => ({ id: m.label, label: m.label })) || []);
</script>

{#snippet does(it)}{#each it.acts || [] as x (x.id)}<Act busy={acting(x.act, of(it))} busyText={x.busy || t('处理中…')} done={broke(x.act, of(it)) ? '' : x.done || ''} onclick={() => run(it, x)}>{text(x.label, cx, of(it))}</Act>{/each}{/snippet}
{#snippet flip(it)}
  {@const c = viewCell(it.toggle, of(it))}{@const wait = c?.state === 'saving' || c?.state === 'waiting'}
  <ToggleRow label={t('启用')} name="{it.title}，{t('启用')}" on={!!(wait ? c.next : c?.value)} loading={unread(c) === 'loading'} stale={blocked(it.toggle, of(it)) === 'stale'} disabled={!!blocked(it.toggle, of(it)) || (row.whole && wholeBusy(it.toggle, of(it)))} {...said(it, c)} onchange={(v) => write(it.toggle, v, of(it), how(it))} />
{/snippet}

<div data-row={row.id}>
  {#if table && items.length}
    <UsageRow head flat={!items.some(opens)} name={row.label || t('名称')} status={t('状态')} uses={cols} />
    {#each items as it (it.id)}
      <UsageRow id="{row.id}:{it.id}" name={it.title} plan={it.sub || ''} status={[it.value, ...(it.tags || [])].filter(Boolean).join(' · ')} tone={TONE[it.tone] === 'ok' ? '' : TONE[it.tone] || ''} uses={it.meters?.length ? uses(it) : cols.map((c) => ({ ...c, p: null }))} rest
        open={open === it.id} onclick={opens(it) ? () => (it.acts?.length || it.toggle ? toggle(it) : nav.follow(it.go, of(it))) : undefined} detail={it.acts?.length || it.toggle ? detail : null} ask={askOf(host(it))} onask={closeAsk} />
      {#snippet detail()}{#if it.toggle}{@render flip(it)}{/if}{#if it.go}<Act onclick={() => nav.follow(it.go, of(it))}>{t('详情')}</Act>{/if}{@render does(it)}{/snippet}
    {/each}
  {:else}
    {#each items as it (it.id)}
      {@const c = it.toggle ? viewCell(it.toggle, of(it)) : null}{@const wait = c?.state === 'saving' || c?.state === 'waiting'}{@const blank = unread(c)}
      {@const on = !!(wait ? c.next : c?.value)}{@const dead = !!it.toggle && (!!blocked(it.toggle, of(it)) || (row.whole && wholeBusy(it.toggle, of(it))))}
      {@const base = { id: `${row.id}:${it.id}`, label: it.title, sub: it.sub || '', tag: (it.tags || []).join(' · '), icon: it.icon || '', mark: it.mark || '', value: it.value ?? '', loading: blank === 'loading', stale: !!it.toggle && blocked(it.toggle, of(it)) === 'stale', ask: askOf(host(it)), onask: closeAsk, ...said(it, c) }}
      {#if it.toggle && !it.go && !it.acts?.length && !blank}
        <ToggleRow {...base} {on} disabled={dead} onchange={(v) => write(it.toggle, v, of(it), how(it))} />
      {:else}
        {#snippet trail()}
          {#if !many(it)}{@render does(it)}{/if}
          {#if c && !blank}<Switch {on} state={base.state} disabled={dead} label={it.title} onchange={(v) => write(it.toggle, v, of(it), how(it))} />{/if}
        {/snippet}
        {#snippet face()}<Avatar name={it.face.name} src={it.face.src || null} size={24} dark={ui.theme !== 'light'} />{/snippet}
        <Row {...base} lead={it.face ? face : null} tone={TONE[it.tone] || ''} off={it.tone === 'off'} chev={many(it) ? 'open' : it.go && !it.toggle ? 'go' : ''} expanded={many(it) ? open === it.id : undefined}
          onclick={many(it) ? () => toggle(it) : it.go ? () => nav.follow(it.go, of(it)) : null} trail={(it.acts?.length && !many(it)) || (c && !blank) ? trail : null} below={many(it) && open === it.id ? more : null} />
        {#snippet more()}<div class="lk-acts">{#if it.go}<Act onclick={() => nav.follow(it.go, of(it))}>{t('详情')}</Act>{/if}{@render does(it)}</div>{/snippet}
      {/if}
    {/each}
  {/if}
  {#if !items.length}
    {#if load === 'failed'}<Row label={t('读取失败')}>{#snippet trail()}<Act onclick={again}>{t('重试')}</Act>{/snippet}</Row>
    {:else if load === 'ready' || load === 'stale'}<Empty text={row.empty || t('暂无内容')} />
    {:else}<Row loading /><Row loading />{/if}
  {/if}
  {#if row.add}<Row icon="plus" label={t('添加')} onclick={() => nav.follow(row.add, at)} />{/if}
</div>
