<script>
  // 更新日志：手机 / 网页在 设置 › 关于 › 更新日志（iOS 外壳的推入子页），电脑在 设置 › 连接与更新 › 更新日志（就地子页）。
  // 几套外壳共用这一份，skin 换皮：ios 读设置页的 --i-* 令牌，desk 读桌面设置的 --dsk-*，look 是新设置外壳（--lk-*，没有卡片，一行一道细线）。
  // 新的在最上面、按天分组；每版一行标题 + 说明头两行 + 版本号，点开全文（①②③ 拆条）。顶上搜索（服务端搜标题 / 说明 / 版本号前缀），
  // 滚到底接着取下一页。进页就记成看过（lib/changelog/seen），这一趟在上次看到的位置画「上次看到这里」。
  // installed：安卓 App 装着的那一版（标「当前」，比它新的标「未安装」）；别的地方传 0 不标。电脑上右边一列按月份跳。
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { api } from '../../lib/api.js';
  import { t, tr } from '../../lib/i18n.js';
  import { enterChangelog, leaveChangelog, sawLatest } from '../../lib/changelog/seen.svelte.js';
  import { bodyOf, dayLabel, fullDate, marks, monthLabel, paragraphs, summaryOf } from '../../lib/changelog/text.js';

  let { skin = 'ios', installed = 0 } = $props();
  const desk = $derived(skin === 'desk'), look = $derived(skin === 'look');
  const PAGE = 60;

  let q = $state('');            // 输入框里的字
  let query = $state('');        // 防抖后真去搜的
  let items = $state([]), total = $state(0), months = $state([]), days = $state({}), oldest = $state(null);
  let loading = $state(false), loaded = $state(false), err = $state('');
  const open = new SvelteSet();
  const since = enterChangelog();
  onDestroy(leaveChangelog);

  let rootEl = $state(), sentinel = $state(), scroller = null, seq = 0;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrollerOf = (el) => {
    for (let n = el?.parentElement; n; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if (oy === 'auto' || oy === 'scroll') return n;
    }
    return document.scrollingElement;
  };
  const errText = (e) => (e?.status === 401 ? t('登录后可查看更新日志') : t('无法获取更新日志：{e}', { e: tr(e?.body?.error || e?.message || String(e)) }));
  // 列表底离视口底不到 900px 就接着取下一页。每取完一页按当下的几何重新量：观察器的回调是异步的，刚画完那一刻它还没更新，
  // 照它上一次的结论会一口气连取好几页
  const NEAR = 900;
  const isNear = () => {
    if (!sentinel || !scroller) return false;
    const bottom = scroller === document.scrollingElement ? innerHeight : scroller.getBoundingClientRect().bottom;
    return sentinel.getBoundingClientRect().top < bottom + NEAR;
  };
  /** 列表顶上要让出多高：旧手机外壳的顶栏高 70；新外壳宽窄不同、还有系统栏，写在样式里（scroll-margin-top），从那里读 */
  const headroom = () => (desk ? 0 : look ? parseFloat(getComputedStyle(rootEl).scrollMarginTop) || 0 : 70);
  const page = (offset) => {
    const p = new URLSearchParams({ offset: String(offset), limit: String(PAGE) });
    if (query) p.set('q', query);
    return api.get('/api/app/changelog?' + p);
  };

  async function reload() {
    const my = ++seq;
    loading = true; err = '';
    try {
      const r = await page(0);
      if (my !== seq) return;
      items = r.items || []; total = r.total || 0; months = r.months || []; days = r.days || {}; oldest = r.oldest || null;
      if (!query && r.latest) sawLatest(r.latest.code);
      open.clear(); loaded = true;
      // 换了一批结果：已经滚过了列表顶就退回去（搜索框留在眼前）
      if (scroller && rootEl) {
        const top = rootEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - headroom();
        if (scroller.scrollTop > top) scroller.scrollTop = Math.max(0, top);
      }
    } catch (e) {
      if (my === seq) err = errText(e);
    } finally {
      if (my === seq) loading = false;
    }
    await tick();
    if (isNear()) more();
  }
  async function more() {
    if (loading || !loaded || items.length >= total) return;
    const my = seq;
    loading = true;
    try {
      const r = await page(items.length);
      if (my !== seq) return;
      items = [...items, ...(r.items || [])];
    } catch (e) {
      if (my === seq) err = errText(e);
    } finally {
      if (my === seq) loading = false;
    }
    await tick();
    if (my === seq && !err && isNear()) more();
  }

  // 边打边搜（160ms 防抖）；第一次进页也走这里取第一页
  $effect(() => {
    const v = q.trim();
    const h = setTimeout(() => { query = v; }, v === query ? 0 : 160);
    return () => clearTimeout(h);
  });
  $effect(() => { query; untrack(reload); });

  onMount(() => {
    scroller = scrollerOf(rootEl);
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) more(); },
      { root: scroller === document.scrollingElement ? null : scroller, rootMargin: `0px 0px ${NEAR}px 0px` });
    io.observe(sentinel);
    const onScroll = () => { cancelAnimationFrame(spyRaf); spyRaf = requestAnimationFrame(spy); };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => { io.disconnect(); scroller.removeEventListener('scroll', onScroll); cancelAnimationFrame(spyRaf); };
  });

  // 按天分组；「上次看到这里」落在第一版不比上次看过的新的那一版前面（第一版就是 = 一版新的也没有，不画；搜索时不画）
  const sections = $derived.by(() => {
    const out = [];
    const cut = !query && since ? items.findIndex((e) => e.code <= since) : -1;
    let cur = null;
    items.forEach((e, i) => {
      const newDay = !cur || cur.date !== e.date;
      const seen = i === cut && i > 0;
      if (newDay || seen) { cur = { key: e.code, date: e.date, month: e.date.slice(0, 7), head: newDay, seen, items: [] }; out.push(cur); }
      cur.items.push(e);
    });
    return out;
  });
  const pillOf = (e) => (!installed ? '' : e.code === installed ? t('当前') : e.code > installed ? t('未安装') : '');

  // 展开：高度跟着内容走、展开的字从淡到实；收起时先把全文收到两行高再换回摘要（摘要末尾的省略号这时才出现）
  async function toggle(code, row) {
    if (String(globalThis.getSelection?.() || '').trim()) return;   // 在选字就别收起
    const b = row.querySelector('.cl-b');
    b.getAnimations().forEach((a) => a.cancel());
    const h0 = b.getBoundingClientRect().height;
    const ease = 'cubic-bezier(.2, 0, 0, 1)';
    if (!open.has(code)) {
      open.add(code);
      await tick();
      const h1 = b.getBoundingClientRect().height;
      if (reduce || h1 - h0 < 1) return;
      b.style.overflow = 'hidden';
      const a = b.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: Math.min(480, 240 + (h1 - h0) * 0.5), easing: ease });
      b.firstElementChild?.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300 });
      a.onfinish = a.oncancel = () => { b.style.overflow = ''; };
      return;
    }
    const lh = parseFloat(getComputedStyle(b).lineHeight) || 20;
    const h1 = Math.min(h0, lh * 2);
    if (reduce || h0 - h1 < 1) { open.delete(code); return; }
    b.style.overflow = 'hidden';
    const a = b.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 260, easing: ease, fill: 'forwards' });
    a.onfinish = () => { open.delete(code); tick().then(() => { a.cancel(); b.style.overflow = ''; }); };
  }
  const onKey = (ev, code) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(code, ev.currentTarget); } };

  // 「上次看到这里」滚进来时两根发丝从字两边往外画开
  function drawIn(node) {
    if (reduce) { node.classList.add('drawn'); return; }
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { node.classList.add('drawn'); io.disconnect(); } },
      { root: scroller === document.scrollingElement ? null : scroller, threshold: 1 });
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }

  // 电脑：右边按月跳；滚动时亮到眼下这一月
  let curMonth = $state(''), spyRaf = 0;
  /** 跳过去、数到哪一月时，上面被挡住多高：desk 是吸顶的搜索框，look 不吸顶，是顶上化开的那一截 */
  const stuck = () => (look ? headroom() : rootEl.querySelector('.cl-top')?.offsetHeight || 0);
  function spy() {
    if (!(desk || look) || !scroller || !rootEl) return;
    const lim = scroller.getBoundingClientRect().top + stuck() + 24;
    let m = '';
    for (const s of rootEl.querySelectorAll('.cl-day')) { if (s.getBoundingClientRect().top <= lim || !m) m = s.dataset.month; else break; }
    curMonth = m;
  }
  $effect(() => { sections; untrack(() => tick().then(spy)); });
  async function goMonth(m) {
    while (items.length <= m.first && items.length < total && !err) {
      const n = items.length;
      if (loading) await new Promise((r) => setTimeout(r, 60)); else await more();
      if (items.length === n && !loading) break;
    }
    await tick();
    const sec = rootEl?.querySelector(`.cl-day[data-month="${m.k}"]`);
    if (!sec || !scroller) return;
    const y = sec.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - stuck() - 4;
    scroller.scrollTo({ top: y, behavior: reduce ? 'auto' : 'smooth' });
  }
</script>

{#snippet hl(text)}{#each marks(text, query) as p, i (i)}{#if p.m}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}{/snippet}

<div class="cl" class:ios={!desk && !look} class:desk class:look-skin={look} bind:this={rootEl}>
 <div class="cl-in">
  <div class="cl-main">
    <div class="cl-top">
      <label class="cl-srch">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
        <input type="search" bind:value={q} placeholder={t('搜索更新内容')} aria-label={t('搜索更新内容')} enterkeyhint="search" autocomplete="off"
          onkeydown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); q = ''; } }} />
        {#if q}
          <button type="button" class="cl-x" aria-label={t('清除')} onclick={() => { q = ''; }}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.5" fill="currentColor" /><path d="m7 7 6 6m0-6-6 6" stroke="var(--cl-x-ink)" stroke-width="1.7" stroke-linecap="round" /></svg>
          </button>
        {/if}
      </label>
    </div>

    {#if err && !items.length}
      <p class="cl-note err">{err}<button type="button" class="cl-retry" onclick={reload}>{t('重试')}</button></p>
    {:else if !loaded}
      {#if loading}<p class="cl-note">{t('正在读取…')}</p>{/if}
    {:else if query && !items.length}
      <p class="cl-note">{t('未找到「{q}」', { q: query })}</p>
    {:else}
      {#if query}<h3 class="cl-head cl-count">{t('找到 {n} 个版本', { n: total })}</h3>{/if}
      {#each sections as s (s.key)}
        {#if s.seen}<div class="cl-seen" use:drawIn><i></i><span>{t('上次查看位置')}</span><i></i></div>{/if}
        <section class="cl-day" data-month={s.month}>
          {#if s.head}<h3 class="cl-head"><span>{dayLabel(s.date)}</span><span class="cl-dn">{t('{n} 个版本', { n: days[s.date] || s.items.length })}</span></h3>{/if}
          <div class="cl-card">
            {#each s.items as e (e.code)}
              {@const title = tr(e.title)}
              {@const body = bodyOf(title, tr(e.notes))}
              {@const pill = pillOf(e)}
              <div class="cl-r" role="button" tabindex="0" aria-expanded={open.has(e.code)}
                onclick={(ev) => toggle(e.code, ev.currentTarget)} onkeydown={(ev) => onKey(ev, e.code)}>
                <div class="cl-tx">
                  <div class="cl-t">{@render hl(title)}</div>
                  <div class="cl-b">
                    {#if open.has(e.code)}
                      <div class="cl-full">
                        {#each paragraphs(body) as p, i (i)}<p class:li={!!p.n}>{#if p.n}<span class="li-n">{p.n}</span>{/if}<span>{@render hl(p.text)}</span></p>{/each}
                      </div>
                    {:else}
                      <div class="cl-sum">{@render hl(summaryOf(body, query, title))}</div>
                    {/if}
                  </div>
                </div>
                <div class="cl-v">{e.name}{#if pill}<span class="cl-pill">{pill}</span>{/if}</div>
              </div>
            {/each}
          </div>
        </section>
      {/each}
      {#if err}<p class="cl-note err">{err}<button type="button" class="cl-retry" onclick={more}>{t('重试')}</button></p>{/if}
      {#if !query && items.length >= total && oldest}<p class="cl-end">{t('最早版本：{name} · {date}', { name: oldest.name, date: fullDate(oldest.date) })}</p>{/if}
    {/if}
    <div class="cl-sent" bind:this={sentinel}></div>
  </div>

  {#if (desk || look) && months.length > 1}
    <nav class="cl-rail" aria-label={t('按月份跳转')}>
      {#each months as m (m.k)}
        <button type="button" class:on={curMonth === m.k} onclick={() => goMonth(m)}><span>{monthLabel(m.k)}</span><small>{m.n}</small></button>
      {/each}
    </nav>
  {/if}
 </div>
</div>

<style>
  .cl { --cl-ease: cubic-bezier(.2, 0, 0, 1); }
  .cl-main { min-width: 0; }
  .cl-srch { display: flex; align-items: center; gap: 7px; cursor: text; }
  .cl-srch svg { flex: none; }
  .cl-srch input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: none; font: inherit; color: inherit; -webkit-appearance: none; appearance: none; }
  .cl-srch input::-webkit-search-cancel-button { display: none; }
  .cl-x { flex: none; display: grid; place-items: center; padding: 0; border: 0; background: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .cl-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin: 0; }
  .cl-dn { font-weight: 400; font-variant-numeric: tabular-nums; }
  .cl-card { position: relative; overflow: hidden; }
  .cl-r { position: relative; display: flex; align-items: flex-start; gap: 12px; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .cl-r + .cl-r::before { content: ''; position: absolute; top: 0; height: 1px; }
  .cl-r:focus-visible { outline: none; }
  .cl-tx { flex: 1; min-width: 0; }
  .cl-b { overflow-wrap: anywhere; }
  .cl-sum { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .cl-full p { margin: 0; }
  .cl-full p + p { margin-top: 7px; }
  .cl-full p.li { display: flex; gap: 5px; }
  .cl-full p.li > span:last-child { min-width: 0; }
  .li-n { flex: none; }
  .cl-v { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; font-variant-numeric: tabular-nums; transition: color .2s; }
  .cl-pill { padding: 0 6px; border-radius: 5px; font-size: 11px; line-height: 17px; font-weight: 600; letter-spacing: .3px; font-variant-numeric: normal; white-space: nowrap; }
  mark { color: inherit; border-radius: 3px; padding: 0 1px; }
  .cl-seen { display: flex; align-items: center; gap: 10px; font-weight: 500; }
  .cl-seen i { flex: 1; height: 1px; transform: scaleX(0); transition: transform .7s cubic-bezier(.05, .7, .1, 1); }
  .cl-seen i:first-child { transform-origin: right center; }
  .cl-seen i:last-child { transform-origin: left center; }
  .cl-seen span { flex: none; opacity: 0; transform: translateY(2px); transition: opacity .36s linear .12s, transform .5s cubic-bezier(.05, .7, .1, 1) .12s; }
  .cl-seen:global(.drawn) i { transform: none; }
  .cl-seen:global(.drawn) span { opacity: 1; transform: none; }
  .cl-note { margin: 0; padding: 40px 16px; text-align: center; }
  .cl-retry { margin-left: 10px; padding: 0; border: 0; background: none; font: inherit; font-weight: 600; color: inherit; text-decoration: underline; cursor: pointer; }
  .cl-end { margin: 0; text-align: center; }
  .cl-sent { height: 1px; }
  @media (prefers-reduced-motion: reduce) { .cl-seen i, .cl-seen span { transition: none; } }

  /* ── 手机 / 网页：设置页 iOS 外壳（--i-* 令牌）── */
  .ios { --cl-x-ink: var(--i-bg); }
  .ios .cl-srch { height: 38px; margin: 0 0 20px; padding: 0 8px 0 11px; border-radius: 12px; background: var(--i-field); color: var(--i-label2); font-size: 16px; }
  .ios .cl-srch svg { width: 17px; height: 17px; }
  .ios .cl-srch input { color: var(--i-label); }
  .ios .cl-srch input::placeholder { color: var(--i-label2); }
  .ios .cl-x { width: 24px; height: 24px; color: var(--i-label3); }
  .ios .cl-x svg { width: 17px; height: 17px; }
  .ios .cl-head { padding: 0 16px 8px; font-size: 13px; line-height: 18px; font-weight: 500; letter-spacing: .2px; color: var(--i-label2); }
  .ios .cl-dn { color: var(--i-label3); }
  .ios .cl-card { margin-bottom: 22px; border-radius: 18px; background: var(--i-card); box-shadow: inset 0 0 0 .5px var(--i-label4); }
  .ios .cl-r { padding: 12px 16px 13px; transition: background-color 260ms var(--ea-fade, ease); }
  .ios .cl-r:active { background: var(--i-press); transition-duration: 60ms; }
  .ios .cl-r:focus-visible { box-shadow: inset 0 0 0 2px var(--i-label3); }
  .ios .cl-r + .cl-r::before { left: 16px; right: 16px; background: var(--i-sep); }
  .ios .cl-t { font-size: 16px; line-height: 22px; font-weight: 500; letter-spacing: -.1px; color: var(--i-label); }
  .ios .cl-b { margin-top: 3px; font-size: 14px; line-height: 20px; color: var(--i-label2); }
  .ios .li-n { color: var(--i-label3); }
  .ios .cl-v { padding-top: 1px; font-size: 13px; line-height: 21px; color: var(--i-label3); }
  .ios .cl-r[aria-expanded='true'] .cl-v { color: var(--i-label2); }
  .ios .cl-pill { color: var(--i-label2); box-shadow: inset 0 0 0 1px var(--i-label4); }
  .ios mark { background: color-mix(in srgb, var(--i-label) 12%, transparent); }
  .ios .cl-seen { margin: -8px 16px 18px; font-size: 12.5px; line-height: 18px; color: var(--i-label2); }
  .ios .cl-seen i { background: var(--i-label3); }
  .ios .cl-note { font-size: 15px; line-height: 22px; color: var(--i-label2); }
  .ios .cl-note.err { color: var(--i-red); }
  .ios .cl-end { padding: 0 16px 24px; font-size: 12.5px; line-height: 18px; color: var(--i-label3); }

  /* ── 电脑：桌面设置（--dsk-* 令牌）。内容列 600、右边 84 宽的月份列，窄到放不下就收掉月份列 ── */
  .desk { --cl-x-ink: var(--dsk-bg); container-type: inline-size; }
  .desk .cl-in { display: grid; grid-template-columns: minmax(0, 600px) 84px; gap: 24px; justify-content: start; align-items: start; }
    /* 吸顶要贴着滚动区的上沿：设置正文的滚动区有 16px 上内边距（--dsk-s4），吸顶位置会被它往下挤、上面漏一条缝，所以往上提回去再用内边距补上 */
  .desk .cl-top { position: sticky; top: calc(-1 * var(--dsk-s4, 16px)); z-index: 2; margin: calc(-1 * var(--dsk-s4, 16px)) -8px 0; padding: var(--dsk-s4, 16px) 8px 14px; background: var(--dsk-bg); }
  .desk .cl-srch { height: 32px; padding: 0 6px 0 10px; border-radius: 8px; background: var(--dsk-panel); box-shadow: inset 0 0 0 1px var(--dsk-line-strong); color: var(--dsk-ink-3); font-size: 13px; transition: box-shadow .15s; }
  .desk .cl-srch:focus-within { box-shadow: inset 0 0 0 1px var(--dsk-line-strong), var(--dsk-focus); }
  .desk .cl-srch svg { width: 14px; height: 14px; }
  .desk .cl-srch input { color: var(--dsk-ink); }
  .desk .cl-srch input::placeholder { color: var(--dsk-ink-3); }
  .desk .cl-x { width: 22px; height: 22px; color: var(--dsk-ink-3); }
  .desk .cl-x svg { width: 15px; height: 15px; }
  .desk .cl-head { padding: 0 14px 8px; font-size: 12px; line-height: 16px; font-weight: 500; color: var(--dsk-ink-3); }
  .desk .cl-card { margin-bottom: 22px; border-radius: 12px; background: var(--dsk-panel); box-shadow: inset 0 0 0 1px var(--dsk-line); }
  .desk .cl-r { gap: 14px; padding: 11px 14px 12px; transition: background .12s; }
  .desk .cl-r:hover { background: var(--dsk-hover); }
  .desk .cl-r:active { background: var(--dsk-active); }
  .desk .cl-r:focus-visible { box-shadow: inset var(--dsk-focus); }
  .desk .cl-r + .cl-r::before { left: 14px; right: 14px; background: var(--dsk-line); }
  .desk .cl-t { font-size: 13.5px; line-height: 20px; font-weight: 600; color: var(--dsk-ink); }
  .desk .cl-b { margin-top: 2px; font-size: 13px; line-height: 20px; color: var(--dsk-ink-2); }
  .desk .li-n { color: var(--dsk-ink-3); }
  .desk .cl-v { font-size: 12px; line-height: 20px; color: var(--dsk-ink-3); }
  .desk .cl-r[aria-expanded='true'] .cl-v { color: var(--dsk-ink-2); }
  .desk mark { background: color-mix(in srgb, var(--dsk-ink) 12%, transparent); }
  .desk .cl-seen { margin: -8px 14px 18px; font-size: 12px; line-height: 18px; color: var(--dsk-ink-2); }
  .desk .cl-seen i { background: var(--dsk-line-strong); }
  .desk .cl-note { font-size: 13px; color: var(--dsk-ink-2); }
  .desk .cl-note.err { color: var(--dsk-crit); }
  .desk .cl-end { padding-bottom: 8px; font-size: 12px; color: var(--dsk-ink-3); }
  .cl-rail { position: sticky; top: 46px; display: flex; flex-direction: column; gap: 1px; }
  .cl-rail button { display: flex; align-items: center; justify-content: space-between; gap: 6px; height: 26px; padding: 0 8px; border: 0; border-radius: 6px; background: none;
    font: inherit; font-size: 12.5px; color: var(--dsk-ink-3); cursor: pointer; transition: background .12s, color .12s; }
  .cl-rail button:hover { background: var(--dsk-hover); color: var(--dsk-ink-2); }
  .cl-rail button.on { background: var(--dsk-sel); color: var(--dsk-ink); font-weight: 600; }
  .cl-rail button:focus-visible { outline: none; box-shadow: var(--dsk-focus); }
  .cl-rail small { font-size: 11px; font-weight: 400; color: var(--dsk-ink-3); font-variant-numeric: tabular-nums; }
  @container (max-width: 700px) {
    .desk .cl-in { grid-template-columns: minmax(0, 1fr); }
    .cl-rail { display: none; }
  }

  /* ── 新设置外壳：行与节的画法照 look（规格 4.1）。月份列看容器多宽，不看是不是电脑 ── */
  .look-skin { --cl-x-ink: var(--lk-sky); container-type: inline-size; scroll-margin-top: calc(88px + var(--lk-top)); }
  .look-skin .cl-in { display: grid; grid-template-columns: minmax(0, 1fr) 92px; gap: 44px; align-items: start; }
  .look-skin .cl-srch { height: 40px; margin-bottom: 16px; padding: 0; border-bottom: 1px solid var(--lk-line); color: var(--lk-ink2); font-size: 14px; transition: border-color 140ms; }
  .look-skin .cl-srch:focus-within { border-color: var(--lk-ink); }
  .look-skin .cl-srch svg { width: 17px; height: 17px; }
  .look-skin .cl-srch input { color: var(--lk-ink); }
  .look-skin .cl-srch input::placeholder { color: var(--lk-ink3); opacity: 1; }
  .look-skin .cl-x { width: 28px; height: 28px; color: var(--lk-ink3); }
  .look-skin .cl-day + .cl-day, .look-skin .cl-seen + .cl-day { margin-top: 28px; }
  .look-skin .cl-head { align-items: center; height: 44px; font: 600 17px/24px var(--lk-serif); color: var(--lk-ink); }
  .look-skin .cl-count { font: 400 13px/18px var(--lk-sans); color: var(--lk-ink2); }
  .look-skin .cl-dn { font: 400 13px/18px var(--lk-sans); color: var(--lk-ink3); }
  .look-skin .cl-card { overflow: visible; }
  .look-skin .cl-r { margin: 0 -12px; padding: 11px 12px 12px; border-radius: var(--lk-r-row); }
  .look-skin .cl-r::before, .look-skin .cl-r + .cl-r::before { content: ''; position: absolute; left: 12px; right: 12px; top: 0; height: 1px; background: var(--lk-line); }
  .look-skin .cl-r::after { content: ''; position: absolute; inset: 1px 0 0; border-radius: inherit; background: var(--lk-fill); opacity: 0; transition: opacity 140ms; pointer-events: none; }
  .look-skin .cl-r:active::after { opacity: 1; }
  @media (hover: hover) { .look-skin .cl-r:hover::after { opacity: 1; } }
  .look-skin .cl-r:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: -2px; }
  .look-skin .cl-t { font-size: 14px; line-height: 20px; color: var(--lk-ink); }
  .look-skin .cl-b { margin-top: 2px; font-size: 13px; line-height: 19px; color: var(--lk-ink3); }
  .look-skin .cl-r[aria-expanded='true'] .cl-b { color: var(--lk-ink2); }
  .look-skin .li-n { color: var(--lk-ink3); }
  .look-skin .cl-v { font-size: 13px; line-height: 20px; color: var(--lk-ink3); }
  .look-skin .cl-r[aria-expanded='true'] .cl-v { color: var(--lk-ink2); }
  .look-skin .cl-pill { padding: 0; color: var(--lk-ink2); font-size: 12px; font-weight: 400; letter-spacing: 0; }
  .look-skin mark { background: var(--lk-press); }
  .look-skin .cl-seen { margin: 20px 0; font-size: 13px; font-weight: 400; line-height: 18px; color: var(--lk-ink2); }
  .look-skin .cl-seen i { background: var(--lk-ink3); }
  .look-skin .cl-note { padding: 14px 0; font-size: 14px; line-height: 20px; text-align: left; color: var(--lk-ink3); }
  .look-skin .cl-note.err { color: var(--lk-red); }
  .look-skin .cl-end { padding: 24px 0 8px; font-size: 13px; line-height: 18px; color: var(--lk-ink3); }
  .look-skin .cl-rail { top: calc(88px + var(--lk-top)); gap: 0; padding-top: 56px; }
  .look-skin .cl-rail button { height: 28px; padding: 0 0 0 12px; border-radius: 0; box-shadow: inset 1px 0 0 var(--lk-line); font-size: 13px; color: var(--lk-ink3); }
  .look-skin .cl-rail button:hover { background: none; color: var(--lk-ink); }
  .look-skin .cl-rail button.on { background: none; box-shadow: inset 1.5px 0 0 var(--lk-ink); color: var(--lk-ink); font-weight: 400; }
  .look-skin .cl-rail button:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; }
  .look-skin .cl-rail small { font-size: 12px; color: var(--lk-ink3); }
  @container (max-width: 700px) {
    .look-skin .cl-in { grid-template-columns: minmax(0, 1fr); }
    .look-skin .cl-srch { height: 48px; font-size: 16px; }
    .look-skin .cl-rail { display: none; }
    .look-skin .cl-r { padding: 13px 12px 14px; }
    .look-skin .cl-t { font-size: 16px; line-height: 22px; }
    .look-skin .cl-b { font-size: 14px; line-height: 21px; }
    .look-skin .cl-v { line-height: 22px; }
  }
</style>
