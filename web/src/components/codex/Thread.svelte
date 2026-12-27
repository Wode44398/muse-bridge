<script>
  // 对话这一栏（.cx-scroll 里面）：正在看的线程的一轮轮。宿主不用传东西，线程从 store 的 current() 读。
  //
  // 滚动（照 demo 的 nearBottom / toBottom）：你在底部附近时跟着往下走（吐字、记录长出来、输入栏变高都算）；
  // 你往上翻了就不拽你。翻到顶上自动接着读更早的轮，读进来后画面停在原处不跳。
  // 长线程：每一轮是自己的组件，只读自己那份 turn——放字时只有在跑的那一轮在动。
  // 打开时只画末尾几轮，更早的空闲时一轮轮补上、往上翻到附近时当场补（lib/codex/thread/window.js）；补在上面的，画面停在原处。
  import { flushSync, tick, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import Turn from './Turn.svelte';
  import { t } from '../../lib/i18n.js';
  import { codex, current, loadOlder, loadThread } from '../../lib/codex/store.svelte.js';
  import { ui } from '../../lib/state.svelte.js';
  import { startIndex, STEP } from '../../lib/codex/thread/window.js';

  let { scrollEl = $bindable(null) } = $props();

  const thread = $derived(current());
  const turns = $derived(thread.turns);
  const lastT = $derived(turns.length ? turns[turns.length - 1] : null);
  const live = $derived(!!lastT?.live);
  const hasTurns = $derived(turns.length > 0);

  // 从哪一轮开始画。在 DOM 更新之前定好，整条线程不会先全建一遍
  let from = $state.raw({ id: '', key: '', tid: '', count: 0 });
  const start = $derived(startIndex(turns, from, thread.id));
  const shown = $derived(start ? turns.slice(start) : turns);
  function markFrom(i) { from = { id: thread.id, key: turns[i]?.key || '', tid: turns[i]?.id || '', count: turns.length - i }; }
  $effect.pre(() => { turns.length; thread.id; untrack(() => markFrom(start)); });

  let section = $state(null);
  let col = $state(null);

  const NEAR = 140;
  let follow = true;
  let autoUntil = 0;        // 自己发起的平滑滚动期间，滚动事件不算你在翻
  let settleUntil = 0;      // 刚打开线程的一小会儿（图片、图表撑高）也贴着底
  let loadingOlder = false;
  let lastScroll = 0;       // 手还在翻的时候不在空闲里补

  const el = () => scrollEl || section?.closest('.cx-scroll') || null;
  const nearBottom = (s) => s.scrollHeight - s.scrollTop - s.clientHeight < NEAR;

  function toBottom(smooth = false) {
    const s = el();
    if (!s) return;
    const top = s.scrollHeight - s.clientHeight;
    if (smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      autoUntil = performance.now() + 700;
      s.scrollTo({ top, behavior: 'smooth' });
    } else s.scrollTop = top;
  }

  /** 往上多画 n 轮，画面停在原处。量、画、滚在同一拍里做完：中间让出去的话，跳转刚滚好的位置会被这里盖回去。 */
  function reveal(n) {
    const s = el();
    if (!s?.clientHeight || !start) return;     // 看不见时（停在时间线、收件箱）量不出高度，不补
    const fromBottom = s.scrollHeight - s.scrollTop;
    const was = start;
    flushSync(() => markFrom(Math.max(0, start - n)));
    s.scrollTop = s.scrollHeight - fromBottom;
    [...(section?.querySelectorAll('.cx-col > .turn') || [])].slice(0, was - start).forEach(holdAbove);
  }

  // 补在上面的轮里，图片、图表的高度晚到：长了多少就跟着滚多少，正在看的那一段不动
  const heights = new WeakMap();
  let aboveRo = null;
  function holdAbove(node) {
    if (typeof ResizeObserver === 'undefined' || heights.has(node)) return;
    aboveRo ||= new ResizeObserver((entries) => {
      const s = el();
      if (!s?.clientHeight) return;
      const top = s.getBoundingClientRect().top;
      let more = 0, grown = 0;     // grown = 这一批里排在上面的已经长了多少（它们把下面的也推下去了，判断位置要扣掉）
      const list = [];
      for (const { target } of entries) {
        if (!target.isConnected) { aboveRo.unobserve(target); heights.delete(target); continue; }     // 换线程、重读历史后撤掉的轮
        list.push([target, target.getBoundingClientRect()]);
      }
      list.sort((a, b) => a[1].top - b[1].top);
      for (const [target, r] of list) {
        const d = r.height - (heights.get(target) ?? r.height);
        heights.set(target, r.height);
        grown += d;
        if (d && r.bottom - grown <= top + 1) more += d;     // 变高之前整轮都在视口上面
      }
      if (more) s.scrollTop += more;
    });
    heights.set(node, node.getBoundingClientRect().height);
    aboveRo.observe(node);
  }
  $effect(() => () => aboveRo?.disconnect());

  /** 画着的不满一屏半：当场补到够（还没上屏，看不到一截截长）。正要跳去某一轮时不补，由跳转自己定起点。 */
  function fill() {
    const s = el();
    while (s?.clientHeight && start && !codex.jump && s.scrollHeight <= s.clientHeight * 1.5) reveal(2);
  }

  async function older() {
    const s = el();
    const th = thread;
    if (start) return reveal(STEP);
    if (!s || !th.id || !th.cursor || th.loading || loadingOlder) return;
    loadingOlder = true;
    const fromBottom = s.scrollHeight - s.scrollTop;
    try {
      await loadOlder(th.id);
      await tick();
      if (current() === th) { s.scrollTop = s.scrollHeight - fromBottom; reveal(STEP); }
    } finally { loadingOlder = false; }
  }

  // 找到滚动容器、听滚动；容器或这一栏变高时，跟着底部走
  $effect(() => {
    if (!section) return;
    const s = el();
    if (!s) return;
    if (!scrollEl) scrollEl = s;
    const onScroll = () => {
      if (performance.now() < autoUntil) return;
      follow = nearBottom(s);
      if (!follow) lastScroll = performance.now();     // 跟着吐字贴底的滚动不算你在翻
      if (codex.jump) return;
      if (untrack(() => start)) { if (s.scrollTop < s.clientHeight) reveal(STEP); }
      else if (s.scrollTop < 240 && untrack(() => thread.cursor)) older();
    };
    // 你主动往上拨（滚轮、拖）：立刻松开跟随，不等滚动事件算距离
    const onWheel = (e) => { if (e.deltaY < 0) { follow = false; autoUntil = 0; } };
    s.addEventListener('scroll', onScroll, { passive: true });
    s.addEventListener('wheel', onWheel, { passive: true });
    const ro = new ResizeObserver((entries) => {
      if (entries.some((e) => e.target === s)) requestAnimationFrame(fill);     // 折叠屏展开、窗口拉高后不满一屏：没有滚动事件可等，这里补
      if (!follow) return;
      if (untrack(() => live) || performance.now() < settleUntil) s.scrollTop = s.scrollHeight;
    });
    ro.observe(s);
    if (col) ro.observe(col);
    return () => {
      s.removeEventListener('scroll', onScroll);
      s.removeEventListener('wheel', onWheel);
      ro.disconnect();
    };
  });

  // 换线程 / 线程读进来：直接到底，贴住一会儿；内容不满一屏又还有更早的，就先接着读
  $effect(() => {
    thread.id;
    if (!hasTurns) return;
    untrack(async () => {
      follow = true;
      settleUntil = performance.now() + 900;
      await tick();
      toBottom(false);
      const s = el();
      fill();
      if (s && !start && thread.cursor && s.scrollHeight <= s.clientHeight + 40) older();
    });
  });

  // 先挂上在跑的那一轮、历史后到：上面那段早跑过了，这里再补一次满屏
  $effect(() => {
    turns.length;
    if (section) untrack(() => { tick().then(fill); });
  });

  // 剩下的趁空闲补：在这一页上、没在转场、手没在翻、也没在吐字的时候，一次一轮
  $effect(() => {
    if (!start || !section || live || codex.view !== 'threads' || ui.screen !== 'chatgpt' || ui.morphing) return;
    let off = false, id = 0;
    const ric = typeof requestIdleCallback === 'function';
    const next = () => { id = ric ? requestIdleCallback(run, { timeout: 4000 }) : setTimeout(run, 200); };
    const run = () => {
      if (off) return;
      if (codex.jump || performance.now() < autoUntil || performance.now() - lastScroll < 400) { wait = setTimeout(next, 400); return; }
      reveal(STEP);     // start 变了，这个 effect 自己重来，接着补下一轮
    };
    let wait = setTimeout(next, 300);
    return () => { off = true; clearTimeout(wait); ric ? cancelIdleCallback(id) : clearTimeout(id); };
  });

  // 跳到旧轮时，先补齐对应的分页，再让折叠的工具记录展开。
  $effect(() => {
    const jump = codex.jump;
    if (!jump || jump.sid !== thread.id || thread.loading || !section || !turns.length) return;
    const i = jump.turnId ? turns.findIndex(x => x.id === jump.turnId)
      : jump.index != null ? turns.findIndex(x => x.sideIndex === jump.index) : turns.length - 1;
    const idx = i >= 0 ? i : !thread.cursor && jump.index != null && jump.total === turns.length && (!jump.turnId || !turns[jump.index]?.id) ? jump.index : -1;
    const cursor = thread.cursor;
    untrack(async () => {
      if (idx < 0 && cursor && jump.cursor !== cursor) {
        jump.cursor = cursor;
        await loadOlder(jump.sid);
        return;
      }
      if (idx < 0 || !turns[idx]) { codex.jump = null; if (codex.returnView) codex.returnView.missing = true; return; }
      const turn = turns[idx];
      const match = jump.item && turn.rows.find(r => r.id === jump.item || r.id === 'say:' + jump.item || r.ids?.includes(jump.item));
      const focus = match?.id || jump.item || '';
      turn.focusItem = focus;
      follow = false; settleUntil = 0;
      if (start && idx <= start) markFrom(Math.max(0, idx - 1));     // 上面多画一轮：不然它就在最顶上，滚不到离顶 72 的位置
      await tick();
      requestAnimationFrame(() => {
        if (codex.jump !== jump || !section) return;
        const box = section.querySelectorAll('.cx-col > .turn')[turns.findIndex((x) => x.key === turn.key) - start];
        const item = focus && [...(box?.querySelectorAll('[data-item]') || [])].find(x => x.dataset.item === focus);
        const node = item || (jump.kind === 'report' ? box?.querySelector('.relay-cards') : jump.kind === 'ask' ? box?.lastElementChild : jump.kind === 'user' ? box?.querySelector('.msg-user') : box?.querySelector('.answer')) || box;
        const sc = el();
        if (sc && node) {
          sc.scrollTop += node.getBoundingClientRect().top - sc.getBoundingClientRect().top - 72;
          node.animate?.([{backgroundColor:'var(--fill4)'},{backgroundColor:'transparent'}], {duration:1200});
        }
        for (const x of section.querySelectorAll('.cx-col > .turn')) { if (x === box) break; holdAbove(x); }
        codex.jump = null;
        fill();
      });
    });
  });

  // 你刚发出的那一轮：滚到底，之后跟着它走
  let lastKey = untrack(() => lastT?.key || '');
  let lastId = untrack(() => thread.id);
  $effect(() => {
    const k = lastT?.key || '';
    const id = thread.id;
    const prevKey = lastKey, prevId = lastId;
    lastKey = k;
    lastId = id;
    if (!k || k === prevKey) return;
    // 新线程第一轮拿到真 id 时 thread 换了对象，但还是同一轮：不算换线程
    if (id !== prevId && prevKey && prevId) return;
    if (lastT?.live) {
      follow = true;
      tick().then(() => toBottom(true));
    }
  });

  // 跑着时你刚插了一句话：自动滚到底让你看到自己的气泡和后续进展
  let lastSteerId = '';
  $effect(() => {
    const rows = lastT?.live ? (lastT.rows || []) : [];
    let sid = '';
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].kind === 'steer' && !rows[i].relay && rows[i].pending) { sid = rows[i].id || ''; break; }
    }
    if (sid && sid !== lastSteerId) {
      lastSteerId = sid;
      follow = true;
      tick().then(() => toBottom(true));
    }
  });
</script>

<section class="thread" bind:this={section}>
  <div class="cx-col" bind:this={col}>
    {#if turns.length && thread.cursor && !start}
      <div class="older">
        {#if thread.loading}
          <svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg><span>{t('正在加载更早的记录…')}</span>
        {:else}
          <button class="lnk" onclick={older}>{t('加载更早的记录')}</button>
        {/if}
      </div>
    {/if}

    {#if !turns.length}
      {#if thread.loading}
        <div class="state"><svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg><span>{t('正在打开线程…')}</span></div>
      {:else if thread.error && thread.id}
        <div class="note sq">
          <span class="n-ico"><Icon name="warn" /></span>
          <div class="n-txt sel-text"><b>{t('无法打开此线程')}</b><div class="n-sub">{thread.error}</div></div>
          <div class="n-act"><button class="tbtn" onclick={() => loadThread(thread.id)}>{t('重试')}</button></div>
        </div>
      {:else if thread.loaded}
        <div class="state">{t('此线程暂无内容')}</div>
      {/if}
    {:else}
      {#each shown as turn, i (turn.key)}
        <Turn {turn} sid={thread.id} last={i === shown.length - 1} running={thread.running} ask={i === shown.length - 1 ? thread.ask : null} />
      {/each}
      {#if thread.error}
        <div class="note sq tail">
          <span class="n-ico"><Icon name="warn" /></span>
          <div class="n-txt sel-text">{thread.error}</div>
          {#if !thread.loaded && thread.id}<div class="n-act"><button class="tbtn" onclick={() => loadThread(thread.id)}>{t('重试')}</button></div>{/if}
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
  .older { display: flex; align-items: center; justify-content: center; gap: 8px; height: 32px; margin-bottom: 12px; color: var(--fg3); font-size: 12px; }
  .state { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 120px; color: var(--fg3); font-size: 13px; }
  .tail { margin-bottom: 20px; }
</style>
