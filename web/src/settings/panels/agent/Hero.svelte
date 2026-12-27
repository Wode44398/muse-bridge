<script>
  // 分页首页与「账号」页的头：品牌标、名字、总开关、一行状态，下面是额度，要人处理的账号列在额度下面。五家共用。
  // 额度是能用的几个账号合起来的，只在页上的 wet 成立时画（有账号池、至少读到一项用量）；没有账号池的（成员、dimensio、Media Studio）只剩页头。
  import { untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { Head, Quota, Switch, Todo, outcome, usePage } from '../../ui.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { reloadAdapter, splitRef } from '../../adapters/index.js';
  import { cx, env, isWet } from '../../context.svelte.js';
  import { text } from '../../core/resolve.js';
  import { useShell } from '../../shell/ctx.js';
  import { paint, shift } from '../../shell/flight.svelte.js';
  import { clockNow } from '../../state/arches.svelte.js';
  import { gauges } from '../../state/pool.js';
  import { resetNote } from '../../state/serverView.js';
  import { blocked, recheck, retry, viewCell, write } from '../../write.svelte.js';
  import { FAMILY, familyOf } from './families.js';
  /** home：是首页（带品牌标和总开关），不是就是「账号」页；words：没有账号池时这一家自己的状态字 */
  let { page, calm = true, home = false, words = [] } = $props();
  const pg = usePage(), agent = $derived(familyOf(page)), F = $derived(FAMILY[agent]), me = $derived(env.page(page));
  const wet = $derived(isWet(me)), pool = $derived(F.pool ? viewCell(`${F.pool}.accounts`) : null);
  const read = (ref) => (ref ? viewCell(ref) : null), said = (ref) => { const c = read(ref); return c?.text ?? (c?.value == null ? '' : String(c.value)); };

  const on = $derived(`agents.on.${agent}`), sw = $derived(home ? viewCell(on) : null), wait = $derived(sw?.state === 'saving' || sw?.state === 'waiting');
  const out = $derived(outcome(sw?.state === 'failed' ? 'rejected' : sw?.state, sw?.error));
  const need = $derived(viewCell(`agents.need.${agent}`)?.value || '');
  // 「账号」页有列表，读取失败由外壳在页顶说；首页右上角是用量周期，再浮一块提示会叠上去，写在状态行里
  // 关着、没装、跑不了的，接口本来就不答，状态行已经写明，不再说读取失败
  const uses = $derived(home && ['', 'login'].includes(need) ? (me?.sections || []).flatMap((s) => s.rows).flatMap((r) => ('uses' in r && r.uses) || []) : []);
  const lost = $derived(!home ? [] : [...new Set([!need && ['stale', 'failed'].includes(pool?.load) ? F.pool : '', ...uses.filter((r) => ['stale', 'failed'].includes(viewCell(r)?.load) || blocked(r) === 'stale').map((r) => splitRef(r)[0])].filter(Boolean))]);
  // 说得出原因的（没启动、没有权限）写原因，点它重试
  const why = $derived(home ? uses.map((r) => viewCell(r)).find((c) => ['stale', 'failed'].includes(c?.load) && c.error)?.error : '');
  const subs = $derived([
    out ? { text: out.text, tone: out.tone, key: !!out.act, onclick: out.act === 'retry' ? () => retry(on) : out.act === 'recheck' ? () => recheck(on) : undefined } : null,
    home && need ? { text: said(`agents.words.${agent}`), tone: ['login', 'restart'].includes(need) ? 'warn' : '' } : null,
    ...(!F.pool ? [] : home ? (need ? [] : [said(`${F.pool}.busy`)]) : pool?.value ? [said(`${F.pool}.size`), said(`${F.pool}.routing`)] : []),
    home && !need ? said(F.version) : '',
    lost.length ? { text: why || (lost.join() === F.pool ? t('用量读取失败') : t('读取失败')), tone: 'err', key: true, onclick: ui.offline ? undefined : () => { for (const id of lost) reloadAdapter(id); } } : null,
    ...words,
  ].filter((s) => s && (typeof s === 'string' || s.text)));

  /* —— 额度 —— */

  const { nav, flight, page: scope } = useShell();
  const list = $derived(pool?.value || []), old = $derived(pool?.load === 'stale');
  const cols = $derived(gauges(list, Math.max(clockNow(), Date.now())).map((g) => ({ ...g, note: g.note || (g.at ? (g.mixed ? t('最早 {when}', { when: resetNote(g.at) }) : resetNote(g.at)) : ''), word: g.free ? t('不限') : '' })));
  const notes = $derived(list.filter((a) => a.todo).map((a) => ({ id: a.id, name: a.name, tone: a.todo.tone, short: a.todo.short, act: a.todo.act || '' })));
  const act = (id) => { const go = list.find((a) => a.id === id)?.todo?.go; if (go) nav.follow(go, { arg: id }); };
  // 上一页就是这一家的，已经立着同一张图：不再长一遍
  const again = untrack(() => nav.live.some((l) => l.key !== scope?.layer && l.loc.page !== page && familyOf(l.loc.page) === agent));

  /* —— 从分页扇变过来 —— */

  let box = $state(), todo = $state(), spot = $state.raw(null);
  const fl = $derived(home && flight.layer?.key === scope?.layer ? flight : null);
  // 标停在哪：刚开始变的那一刻量一次，那时它还没有被挪开。页名已经滚走的看不见它，不接，由扇子那边自己淡入
  $effect(() => {
    if (!fl) { spot = null; return; }
    if (untrack(() => spot) || !box) return;
    const m = [...box.querySelectorAll('.lk-hd .lk-mk')].find((e) => e.offsetWidth), pg = box.closest('.pg'), into = box.closest('.lk-in');
    if (!m || !pg || !into || untrack(() => box.closest('.lk-scroll')?.scrollTop) > 12) return;
    const a = m.getBoundingClientRect(), b = pg.getBoundingClientRect();
    spot = { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2, w: a.width, top: parseFloat(getComputedStyle(into).paddingTop) || 0 };
  });
  $effect(() => (home && scope ? flight.page({ key: scope.layer, leaves: () => wet && !!pg.W, mark: () => spot }) : undefined));
  paint(() => {
    const hd = fl && box?.querySelector('.lk-hd'); if (!hd) return null;
    const all = (s) => [...hd.querySelectorAll(s)], name = fl.win(.6, .84), rest = fl.win(.68, .92), late = fl.come(0), mark = fl.flown ? fl.mark : '';
    return [...all('.lk-mk').map((e) => [e, fl.flown ? 1 : name, mark]), ...all('.lk-h1 > span:not(.lk-sw)').map((e) => [e, name, name < 1 ? `translateX(${((1 - name) * -6).toFixed(2)}px)` : '']), ...all('.lk-sw, p').map((e) => [e, rest, '']), [todo, late, shift(fl.drift + (1 - late) * 16)]];
  }, () => box);
</script>

{#snippet toggle()}{#if sw}<Switch on={!!(wait ? sw.next : sw.value)} state={sw.state === 'ok' ? '' : sw.state} disabled={!!blocked(on) || !viewCell(`agents.able.${agent}`)?.value} label={t('启用 {name}', { name: text(me?.title, cx) })} onchange={(v) => write(on, v, undefined, { confirm: 'ask' })} />{/if}{/snippet}

<div bind:this={box}>
<Head title={text(me?.title, cx)} mark={home ? F.mark : ''} {subs} trail={home ? toggle : null} />
{#if wet && pg.W}
  <Quota {cols} stale={old} {calm} grow={!again} line={!cx.wide && !fl} fly={fl ? { p: fl.p, y: fl.level + flight.top, bay: fl.bay } : null} />
  {#if notes.length}<div class="todo" bind:this={todo} style:padding-inline="{pg.pad}px"><Todo items={notes} stale={old} onopen={(id) => nav.push({ page: `agents/${agent}/account`, arg: id })} onact={act} onmore={() => nav.push({ page: `agents/${agent}/accounts` })} /></div>{/if}
{:else}<div class="gap" class:nosub={!subs.length} class:phone={!cx.wide}></div>{/if}
</div>

<style>
  /* 没有图时正文从哪里起，和普通页一样（look.css 的 .lk-flow） */
  .todo { padding-bottom: 20px; }
  .gap { height: 112px; }
  .gap.nosub { height: 80px; }
  .gap.phone { height: 158px; }
  .gap.phone.nosub { height: 122px; }
</style>
