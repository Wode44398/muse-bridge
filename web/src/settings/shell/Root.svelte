<script>
  // 根页：搜索、六组。宽屏时它是左栏，一棵树，进到有子页的那一项就地展开；窄屏是最底一层，「分页」一组画成一把扇。
  // 只列现在看得见的，行尾只写状态；还没搬的页带一个很轻的「旧版」。
  // 跨过 700 宽时这个组件和里面的搜索框都还是同一个（正搜着的手机键盘不会收起），只有列表换画法。
  import { tick, untrack } from 'svelte';
  import { me } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { shownName } from '../../lib/profile.svelte.js';
  import { Fan, Fold, Ic, NavRow, Page, Search, glide } from '../ui.js';
  import { adapter, readFrom } from '../adapters/index.js';
  import { cx, env, manifest } from '../context.svelte.js';
  import { splitRef } from '../core/refs.js';
  import { whoKey } from '../who.js';
  import { onReconnect } from './reconnect.svelte.js';
  import { resolveGroup } from '../core/resolve.js';
  import { pendingItems } from '../restart.svelte.js';
  import { keepArches } from '../state/arches.svelte.js';
  import { bays } from './bays.svelte.js';
  import { useShell } from './ctx.js';
  import { paint, shift } from './flight.svelte.js';
  import { childPages, phonePages, rememberRoot, rowsOf, serverPages, shown, topPages, unlisted } from './rows.svelte.js';
  import RestartRow from './RestartRow.svelte';
  import RowView from './RowView.svelte';
  import SearchResults from './SearchResults.svelte';

  /** search：外壳拿着的搜索词 { q }，返回和 Esc 要先退它；onhome 去首页；onclose 关设置 */
  let { search = $bindable(), onhome, onclose } = $props();
  const { nav, flight } = useShell();
  const wide = $derived(cx.wide);

  // 行尾的值、小点用到哪几个适配层就让它们取数；会拉起后台进程的不取
  // 写成一串：名单读回来会让「看得见哪些页」重算一遍，给集合的话每次都是新的一个，取数和重算就你追我赶停不下来
  const used = $derived([...new Set(manifest.pages.filter((p) => (!p.arg || p.arg.list) && shown(p)).flatMap((p) => [p.value, p.attention, p.arg?.list]).filter(Boolean).map((r) => splitRef(r)[0]))].join(' '));
  const fetchAll = (ids, force) => { for (const id of ids) { const a = adapter(id); if (a && !a.lazy) readFrom(a, force).catch(() => {}); } };
  // 看得见哪些页要等探针、名单一样样答，这一串会变好几回：每回只取新来的，全取一遍的话打开一次同样的接口要问两三遍。换了人从头取
  let had = /** @type {string[]} */ ([]), hadFor = '';
  $effect(() => { const ids = used.split(' '), who = whoKey(); untrack(() => { if (who !== hadFor) { had = []; hadFor = who; } fetchAll(ids.filter((id) => !had.includes(id))); had = ids.filter(adapter); }); });
  onReconnect(() => fetchAll(used.split(' '), true));
  $effect(rememberRoot);

  /** 账户那一行的行尾写名字 */
  const named = (r) => (r.loc.page === 'me/account' ? { ...r, value: shownName() } : r);
  const pending = $derived(pendingItems().length);
  const todo = (r) => (r.count || r.dot || (r.loc.page === 'server/overview' && pending) ? 'warn' : '');
  const groups = $derived(manifest.groups.map((g) => {
    const v = resolveGroup(env, g);
    const pages = v.state === false ? [] : wide ? topPages(g) : phonePages(g);
    return { id: g.id, collapse: g.collapse, title: v.title, head: v.head, foot: v.foot, rows: pages.flatMap((p) => rowsOf(p).map(named)) };
  }).filter((g) => g.rows.length || g.head.length || g.foot.length));

  /* —— 滚到哪 —— */

  // 手机的列表与宽屏的左栏各记各的，换过去再换回来还在原处。搜索结果总从头看起：搜索框常驻，人多半是滚着列表去搜的
  const word = $derived(search.q.trim()), showing = $derived(!!word);
  let side = $state(null), list = $state(null), scrolled = $state(0);
  const spot = { list: 0, side: /** @type {number | null} */ (null) };
  let far = 0, placed = '';   // 滚到几成；此刻摆好的是哪一种内容
  const box = $derived(wide ? side : list), view = $derived(wide ? 'side' : showing ? 'found ' + word : 'list');
  const keep = () => { if (!box || placed !== view || !(view in spot)) return; spot[view] = box.scrollTop; far = box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight); };
  $effect(() => {
    const el = box, v = view;
    if (!el || v === placed) return;
    placed = '';   // 换内容时浏览器会自己夹一次滚动位置，那一下不能记
    let live = true;
    // 正文量到宽度以后才放进来，等一拍
    tick().then(() => {
      if (!live) return;
      if (v === 'side') spot.side ??= far * Math.max(0, el.scrollHeight - el.clientHeight);   // 头一次展开：左栏停在差不多同一段
      el.scrollTop = spot[v] ?? 0; placed = v;
      if (!wide) scrolled = el.scrollTop;
    });
    return () => { live = false; };
  });

  /* —— 左栏的树 —— */

  // 搜着的时候点左栏：收起结果去那一页，点的就是当前这一页也一样
  const go = (loc) => { if (wide) search.q = ''; nav.go(loc); };

  const here = $derived(nav.here);
  /** 人在哪一行：在不列出来的子页里时亮它的上级 */
  const lit = $derived.by(() => {
    if (!wide || !here || search.q.trim()) return '';
    const listed = (id) => { const p = env.page(id); return !!p && !unlisted(p) && (!p.parent || !env.page(p.parent)?.parent); };
    for (const l of [...nav.trail].reverse()) { if (l.arg && env.page(l.page)?.arg?.list && !env.page(l.page)?.parent) return `${l.page}:${l.arg}`; if (!l.arg && listed(l.page)) return l.page; }
    return nav.trail[0]?.page || '';
  });
  const rootOf = $derived.by(() => { let p = env.page(here?.page || ''); while (p?.parent && env.page(p.parent)) p = env.page(p.parent); return p?.id || ''; });
  const kidsOf = (r) => { const p = r.loc.arg ? null : env.page(r.loc.page); return p ? childPages(p).flatMap(rowsOf) : []; };
  // 「服务器」这一行：人在组里就展开。自己点开、收起的，换了页就不再算数；概况还是旧版时点了没有页可进，只管展开收起
  let mine = $state(/** @type {boolean | null} */ (null));
  const serverRows = $derived.by(() => { const g = manifest.groups.find((x) => x.collapse); return g && wide ? serverPages(g).flatMap(rowsOf) : []; });
  const inServer = $derived(serverRows.some((r) => r.loc.page === rootOf));
  const serverOpen = $derived(mine ?? inServer);
  $effect(() => { rootOf; untrack(() => { mine = null; }); });
  const tapServer = (r) => { if (inServer || env.page(r.loc.page)?.legacy) mine = !serverOpen; else nav.go(r.loc); };
  // 左栏跟到当前项。子页在展开，位置要等它停了才准：先滚一次，展开完再对一次，两次接成一段
  function follow() {
    const e = side?.querySelector('.on'); if (!e) return;
    const a = e.getBoundingClientRect(), s = side.getBoundingClientRect(), y = a.top - s.top;
    if (y < 118) glide(side, side.scrollTop + y - 130); else if (y + a.height > s.height - 48) glide(side, side.scrollTop + y + a.height - s.height + 90);
  }
  $effect(() => { if (!lit || !wide) return; tick().then(follow); const id = setTimeout(follow, 300); return () => clearTimeout(id); });
  // 展开之后底下的看不见时跟着滚
  $effect(() => { if (!serverOpen || !side) return; const e = side.querySelector('.srv'); if (e) requestAnimationFrame(() => { const b = e.getBoundingClientRect(), s = side.getBoundingClientRect(), z = b.top + serverRows.length * (cx.touch ? 44 : 31) + 60 - s.bottom; if (z > 0) glide(side, side.scrollTop + z); }); });

  /* —— 手机的分页扇 —— */

  const items = $derived(me.kind === 'none' ? [] : bays());   // 没登录时哪一家都用不了，和宽屏首页一样不画
  $effect(() => { keepArches(items); });
  const YB = 226;
  let holder = $state(), fan = $state(), dock = $state(), line = $state(/** @type {number | null} */ (null));
  // 岸的高度不含系统栏那一截（Shore 自己加），这里量到的含，减掉
  const measure = () => { const e = /** @type {HTMLElement | null} */ (holder?.offsetParent); line = e ? holder.offsetTop + YB - parseFloat(getComputedStyle(e).paddingTop) : null; };
  $effect(() => { if (wide || !holder) { line = null; return; } const o = new ResizeObserver(measure); o.observe(/** @type {Element} */ (holder.parentElement?.parentElement)); measure(); return () => o.disconnect(); });
  // 点进一家：扇子留在原处接着变，别的跟着水面挪、同时淡掉
  $effect(() => (!wide && fan && line !== null ? flight.home({ fan: () => fan, y: () => (line ?? 0) - scrolled }) : undefined));
  const fl = $derived(wide || !holder ? null : flight.layer);
  paint(() => {
    if (!fl || !list || !holder) return null;
    const o = 1 - flight.gone, y = shift(flight.pan), sec = holder.parentElement, parts = [...(sec?.parentElement?.children || [])].flatMap((e) => (e === sec ? [...e.children] : [e]));
    return [[list.querySelector('.lk-hd'), o, y], ...parts.map((e) => (e === holder ? [e, 1, y] : [e, o, y])), [dock, o, shift(flight.gone * 24)]];
  }, () => holder?.parentElement?.parentElement);
  let entered = false;
  $effect(() => { if (fan && items.length && !entered) untrack(() => { entered = true; fan.enter(); }); });
</script>

{#snippet foot(g)}{#each g.foot as r (r.id)}
  {#if r.type === 'link'}<NavRow side={wide} label={r.label} icon="plus" tag={'page' in r.go && env.page(r.go.page)?.legacy ? t('旧版') : ''} onclick={() => nav.follow(r.go, undefined, { push: false })} />{:else}<RowView row={r} />{/if}
{/each}{/snippet}

<div class:lk-side={wide} role={wide ? 'navigation' : null} aria-label={wide ? t('设置') : null}>
  {#if wide}
    <div class="lk-scroll" bind:this={side} onscroll={keep}>
      {#each groups as g (g.id)}
        <section aria-label={g.title || undefined}>
          {#if g.title && !g.collapse}<h2 class="lk-h2">{g.title}</h2>{/if}
          {#each g.head as r (r.id)}<div class="hd"><RowView row={r} /></div>{/each}
          {#if g.collapse}
            {#each g.rows as r (r.key)}
              {@const open = serverOpen}
              <div class="srv"><NavRow side label={t('服务器')} icon={r.icon} tone={open ? '' : todo(r)} parent={open} expanded={open} onclick={() => tapServer(r)} />
                <Fold {open}>{#each serverRows as k (k.key)}<NavRow sub label={k.label} tag={k.tag} tone={todo(k)} on={k.key === lit} onclick={() => go(k.loc)} />{/each}</Fold></div>
            {/each}
          {:else}
            {#each g.rows as r (r.key)}
              {@const kids = kidsOf(r)}{@const open = kids.length > 0 && rootOf === r.loc.page}
              <NavRow side label={r.label} icon={r.icon} mark={r.mark} tag={r.tag} tone={todo(r)} on={r.key === lit} parent={open && r.key !== lit} expanded={kids.length && !env.page(r.loc.page)?.legacy ? open : undefined} onclick={() => go(r.loc)} />
              {#if kids.length && !env.page(r.loc.page)?.legacy}<Fold {open}>{#each kids as k (k.key)}<NavRow sub label={k.label} tag={k.tag} tone={todo(k)} on={k.key === lit} onclick={() => go(k.loc)} />{/each}</Fold>{/if}
            {/each}
          {/if}
          {@render foot(g)}
        </section>
      {/each}
    </div>
  {:else}
    <Page title={t('设置')} hd={40} class="scroll nav" docked y={showing || line === null ? null : line + (fl ? flight.pan : 0)} bind:scrolled bind:scroller={list} onscroll={keep}>
      {#if showing}<div class="lk-flow res"><SearchResults q={search.q} /></div>
      {:else}
        <div class="grps">
          {#each groups as g (g.id)}
            <section class:has={!!g.title} class:tail={!g.title}>
              {#if g.title}<h2>{g.title}</h2>{/if}
              {#if g.id === 'server'}<div class="in"><RestartRow /></div>{/if}
              {#each g.head as r (r.id)}<div class="in"><RowView row={r} /></div>{/each}
              {#if g.id === 'agents' && items.length}<div class="br" bind:this={holder}><Fan bind:this={fan} {items} pad={16} Y={YB} sel={fl ? flight.id : ''} p={flight.p} hold={flight.dip} away={flight.away} flown={flight.flown} onopen={(id) => flight.open(items.find((x) => x.id === id))} /></div>
              {:else}{#each g.rows as r (r.key)}<NavRow label={r.label} value={r.value} tag={r.tag} icon={r.icon} mark={r.mark} tone={todo(r)} onclick={() => go(r.loc)} />{/each}{/if}
              {@render foot(g)}
            </section>
          {/each}
        </div>
      {/if}
    </Page>
  {/if}
  <div class={wide ? 'lk-sh' : 'lk-float dock'} bind:this={dock}>
    {#if wide}<div class="top"><button type="button" class="lk-shome" onclick={onhome}>{t('设置')}</button>
      <span class="btns">
          {#if cx.on === 'desktop'}<button type="button" aria-label={t('后退')} title={t('后退')} disabled={!nav.canBack} onclick={() => nav.travel(-1)}><Ic n="back" s={17} w={1.8} /></button><button type="button" class="fw" aria-label={t('前进')} title={t('前进')} disabled={!nav.canForward} onclick={() => nav.travel(1)}><Ic n="back" s={17} w={1.8} /></button>{/if}
          <button type="button" class="off" aria-label={t('关闭设置')} title={t('关闭设置')} onclick={onclose}><Ic n="x" s={17} w={1.7} /></button>
        </span></div>{/if}
    <Search side={wide} bind:value={search.q} placeholder={wide ? '' : t('搜索设置')} label={t('搜索设置')} />
  </div>
</div>

<style>
  .top { display: flex; align-items: flex-start; }
  .btns { margin-left: auto; display: flex; margin-top: -3px; }
  .btns button { position: relative; width: 32px; height: 34px; display: grid; place-items: center; border-radius: 10px; color: var(--lk-ink2); }
  .btns button:hover:not(:disabled) { background: var(--lk-fill); color: var(--lk-ink); }
  .btns button:disabled { opacity: .3; }
  .btns .fw :global(svg) { transform: scaleX(-1); }
  .hd { padding: 0 12px; }
  /* 手机根页：组名 13 号，一行 52；没有卡片，行与行之间一道细线 */
  .grps { padding: 110px 0 calc(116px + var(--lk-bottom)); }
  .grps section + section { margin-top: 28px; }
  .grps h2 { font: 400 13px/18px var(--lk-sans); color: var(--lk-ink2); padding: 0 20px 6px; }
  .in { padding: 0 20px; }
  /* 和入口行排在一起时线也一样：组名底下没有，行与行之间才有 */
  .grps h2 + .in > :global(.lk-it:first-child)::before { display: none; }
  .in:has(> :global(.lk-it)) + :global(.lk-nr)::before { content: ''; position: absolute; left: 20px; right: 20px; top: 0; height: 1px; background: var(--lk-line); }
  .br + :global(.lk-nr) { margin-top: 8px; }
  .res { padding-top: 104px !important; }
</style>
