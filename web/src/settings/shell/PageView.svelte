<script>
  // 一页：页名与状态 → 头图 → 标签 → 横条 → 各节 → 折起的高级；浮起的动作、保存条、本页目录、读取失败的提示。
  import { tick, untrack } from 'svelte';
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Alert, Empty, Fab, Float, Page, Row, SaveBar, Seg, Toc, clamp, glide } from '../ui.js';
  import { adapterOf, cellOf, complain, readAt, reloadAdapter, splitRef } from '../adapters/index.js';
  import { cx, env, isWet, retryProbes } from '../context.svelte.js';
  import { formatLoc, samePage } from '../core/loc.js';
  import { adaptersOf } from '../core/refs.js';
  import { resolvePage, text } from '../core/resolve.js';
  import { unread } from '../core/unread.js';
  import { discardDraft, draftBusy, draftCount, draftError, draftWaiting, saveDraft } from '../draft.svelte.js';
  import { pendingItems } from '../restart.svelte.js';
  import { acting, blocked, viewCell } from '../write.svelte.js';
  import { providePage, useShell } from './ctx.js';
  import { paint, shift } from './flight.svelte.js';
  import { keep } from './keep.svelte.js';
  import { land } from './landing.js';
  import Bar from './Bar.svelte';
  import PageLive from './PageLive.svelte';
  import PanelHost from './PanelHost.svelte';
  import { unlisted } from './rows.svelte.js';
  import RestartNotice from './RestartNotice.svelte';
  import SectionView from './SectionView.svelte';

  /** layer：在轨迹里是哪一层；active：最上面一层，看得见、可操作；room：右栏多宽；calm：宽屏的水面到位了，图等它再开始画；onscroll(滚了多远) 给外面的岸用 */
  let { loc, layer, active = true, room = 0, calm = true, onscroll = undefined } = $props();
  const { nav, flight } = useShell();
  providePage({ get loc() { return loc; }, layer: untrack(() => layer), get active() { return active; } });
  const page = $derived(env.page(loc.page));
  const view = $derived(resolvePage(env, loc));
  const at = $derived(loc.arg ? { arg: loc.arg } : undefined);
  const key = $derived(formatLoc({ page: loc.page, arg: loc.arg }));
  const wet = $derived(isWet(page, at));
  const tab = $derived(view.tabs.some((x) => x.id === loc.tab) ? loc.tab : view.tabs[0]?.id);
  const sections = $derived(view.sections.filter((s) => !s.tab || s.tab === tab));
  $effect(() => { for (const p of view.problems) complain(`${loc.page} › ${p.row}：${p.msg}`); });   // i18n-ignore

  let box = $state(null), scrolled = $state(0);
  $effect(() => { onscroll?.(scrolled); });

  // 从分页扇变过来的那一段：正文跟着水面走，一节一节出来；底色和水面由首页那一层画
  let flow = $state();
  const fl = $derived(flight.layer?.key === layer ? flight : null);
  paint(() => (fl && flow ? [...flow.children].map((e, i) => { const o = fl.come(i); return [e, o, shift(fl.drift + (1 - o) * 16)]; }) : null), () => flow);
  const bar = $derived(fl ? { style: `opacity:${fl.win(.3, .62)};transform:scale(${.8 + .2 * fl.win(.3, .7)})` } : {});

  // 直达、搜索跳过来的那一行。只有在场的这一页管；一次目标只领一回，从子页返回、隔一会儿再进来都不再滚过去
  let target = $state('');
  $effect(() => {
    const h = nav.hit;
    if (!active || !h || !box || !samePage(h.loc, untrack(() => loc)) || !nav.claim(h.n)) return;
    target = h.row;
    let stop = () => {}, dead = false;
    tick().then(() => { if (!dead) stop = land(box, h.row); });
    return () => { dead = true; stop(); };
  });

  const words = (ref) => { const c = viewCell(ref, at); return c?.text ?? (c?.value == null ? '' : String(c.value)); };
  const subs = $derived([...(page?.status || []).map(words), page?.owner === 'device' ? t('仅此设备') : '', page?.admin ? t('仅管理员') : ''].filter(Boolean));
  // 左栏里有的页没有返回；不在左栏里的，圆钮写在页名左边
  const up = $derived(env.page(page?.parent || ''));
  const outside = $derived(cx.wide && !!page?.parent && (unlisted(page) || !!up?.parent));
  // split：右边让出一栏给面板自己画（系统提示词的全文）；放不下两栏时照普通宽页排，页面自己另给入口
  const aside = $derived(cx.wide && page?.width === 'split' && room >= 760 ? Math.round(clamp(room * .48, 384, 640)) : 0);
  const pad = $derived(aside ? 28 : cx.wide ? Math.max(40, (room - 800) / 2) : null);
  keep(() => [up, outside]);

  // 待生效的更改：只在说得清「谁要重启」的几页顶上提，别每页都挂着。概况的「待处理」里本来就有这一条
  const restartHere = $derived(!!page && page.id !== 'server/overview' && (page.group === 'server' || page.id === 'plugins/manage' || (page.group === 'agents' && !page.parent)) && pendingItems().length > 0);

  /* —— 读得怎么样：全页只说一次，动作也只有一个 —— */

  const refs = $derived(sections.flatMap((s) => s.rows).flatMap((r) => (r.own ? [] : r.uses || r.bind || r.items || [])));
  const bad = $derived(refs.filter((r) => { const c = cellOf(r, at); return unread(c) === 'failed' || c?.load === 'stale' || c?.load === 'failed' || blocked(r, at) === 'stale'; }));
  const trouble = $derived(view.failed || bad.length > 0);
  const since = $derived.by(() => {
    const ts = [...new Set(bad.filter((r) => cellOf(r, at)?.value !== undefined).map((r) => splitRef(r)[0]))].map((id) => readAt.get(id)).filter(Boolean);
    if (!ts.length) return '';
    const d = new Date(Math.min(.../** @type {number[]} */ (ts))), pad2 = (n) => String(n).padStart(2, '0');
    return d.toDateString() === new Date().toDateString() ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  });
  let busy = $state(false);
  async function reload(ids) {
    busy = true;
    if (view.failed) retryProbes();
    await Promise.all(ids.map(reloadAdapter));
    busy = false;
  }
  const again = () => reload(view.failed ? adaptersOf(page) : [...new Set(bad.map((r) => splitRef(r)[0]))]);

  /* —— 整表保存 —— */

  const edits = $derived(draftCount(key));
  const saveState = $derived(draftWaiting(key) ? 'waiting' : draftBusy(key) ? 'saving' : draftError(key) ? 'failed' : '');
  async function save() {
    if (await saveDraft(key)) return;
    // 有不合格的一格：滚过去，光标放进去
    await tick();
    const e = /** @type {HTMLElement | null} */ (box?.querySelector('[aria-invalid="true"]'));
    if (!e) return;
    glide(box, box.scrollTop + e.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * .38);
    e.focus({ preventScroll: true });
  }

  /* —— 本页目录 —— */

  const toc = $derived(room >= 790 && !page?.width && !wet ? sections.filter((s) => s.title) : []);
  let here = $state('');
  function spy() {
    if (toc.length < 5) return;
    const top = box.getBoundingClientRect().top; let cur = toc[0].id;
    for (const s of toc) { const e = box.querySelector(`[data-sec="${CSS.escape(s.id)}"]`); if (e && e.getBoundingClientRect().top - top <= 120) cur = s.id; }
    here = box.scrollTop + box.clientHeight > box.scrollHeight - 4 ? toc.at(-1).id : cur;
  }
  const jump = (id) => { const e = box.querySelector(`[data-sec="${CSS.escape(id)}"]`); if (e) { here = id; glide(box, box.scrollTop + e.getBoundingClientRect().top - box.getBoundingClientRect().top - 28); } };

  const how = (r) => ({ danger: r.danger, confirm: r.confirm === 'ask' || !r.confirm ? r.confirm : { on: r.confirm.on, title: text(r.confirm.title, cx), body: text(r.confirm.body, cx), yes: text(r.confirm.yes, cx) } });
</script>

{#snippet alert()}{#if trouble}<Alert at={since} busy={busy} onretry={ui.offline ? null : again} />{/if}{/snippet}
{#snippet dock()}{#each view.dock as r (r.id)}<Fab text={'act' in r && acting(r.act, at) ? r.busy || t('处理中…') : r.label} busy={'act' in r && acting(r.act, at)} icon={r.icon || ''} primary={!r.icon} onclick={() => nav.follow(r.type === 'link' ? r.go : { act: r.act }, at, { how: how(r) })} />{/each}{/snippet}
{#snippet hero(p)}
  <header><h1 class="hid" tabindex="-1">{view.title}</h1><PanelHost kind="hero" name={page.hero} arg={loc.arg} props={{ page: page.id, calm: calm || !cx.wide }} /></header>
{/snippet}

{#if page}
  {#if active}{#key key}<PageLive {page} arg={loc.arg} />{/key}{/if}
  <!-- 类名 scroll 有人在外面按它找滚动容器（ext/Customize） -->
  <Page title={view.title} {subs} mark={page.mark || ''} class="scroll" shore={!cx.wide && !fl} y={wet ? (cx.wide ? 318 : 292) : null} {pad} {aside} head={page.hero ? hero : null} docked={edits > 0 || (!cx.wide && view.dock.length > 0)}
    onback={outside ? () => nav.pop() : null} back={up ? text(up.title, cx) : ''} bind:scroller={box} bind:scrolled onscroll={spy}>
    <div class="lk-flow" bind:this={flow} class:nosub={!subs.length} class:after={!!page.hero} class:wide={!!page.width || wet}>
      {#if view.tabs.length > 1}<div class="tabs"><Seg tabs options={view.tabs.map((x) => ({ value: x.id, label: x.title }))} value={tab} label={view.title} onchange={(id) => nav.tab(id)} /></div>{/if}
      {#if restartHere}<RestartNotice />{/if}
      {#if view.state === undefined && !view.failed}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
      {:else}
        {#each sections as s (s.id)}<SectionView section={s} arg={loc.arg} owner={page.owner} {target} />{/each}
        {#if !sections.length && !view.failed}{#if view.waiting}{#each { length: 4 } as _, i (i)}<Row loading />{/each}{:else if page.hero !== 'agent'}<Empty text={t('暂无内容')} />{/if}{/if}
      {/if}
    </div>
  </Page>
  {#if toc.length >= 5}<div class="toc" style:left="{(pad ?? 40) + 674}px"><Toc items={toc.map((s) => ({ id: s.id, label: s.title }))} value={here || toc[0].id} onpick={jump} /></div>{/if}
  {#if cx.wide}
    <Float at="tr" style="right:{(pad ?? 40) + aside}px">{@render alert()}{#if page.group === 'server' && !trouble}<Fab icon="refresh" label={t('刷新')} {busy} onclick={() => reload(adaptersOf(page))} />{/if}{@render dock()}</Float>
  {:else}
    <!-- 右边写着读取失败时返回钮不长开，两个会叠在一起 -->
    <Bar title={view.title} show={scrolled > 34 && !trouble} {...bar} />
    {#if trouble}<div class="lk-float alw">{@render alert()}</div>{:else if page.group === 'server'}<Float at="tr"><Fab icon="refresh" label={t('刷新')} {busy} onclick={() => reload(adaptersOf(page))} /></Float>{/if}
    {#if view.dock.length && !edits}<Float at="dock">{@render dock()}</Float>{/if}
  {/if}
  <Float at="save"><SaveBar n={edits} state={edits ? saveState : ''} error={draftError(key)} onsave={save} onrevert={() => discardDraft(key)} /></Float>
{/if}

<style>
  /* 头图自己写着名字；标题留给读屏，焦点也落在它上面 */
  .hid { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .tabs { padding-bottom: 14px; }
  .toc { position: absolute; right: 10px; top: calc(104px + var(--lk-top)); z-index: 2; }
  /* 手机上读取失败的提示占满返回钮右边 */
  .alw { left: 70px; right: 14px; top: calc(14px + var(--lk-top)); }
  .alw :global(.alert) { flex: 1; min-width: 0; }
  .alw :global(.alert > span) { flex: 1; min-width: 0; overflow: hidden; }
</style>
