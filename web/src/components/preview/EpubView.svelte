<script>
  // EPUB 查看器：整本书按阅读顺序连成一条长页，往下滚着读。
  //   电脑：台面上每章一张纸，左侧目录，右下浮条调字号；触屏：全宽、章间一条细线，捏合改字号。
  //   解包与书目 epub/book.js · 章节清洗 epub/chapter.js · 样式筛选 epub/css.js · 滚动排布 epub/flow.js；这里只管界面。
  //   副标题 = 当前章节 · 读到百分之几；位置按书记住，再打开回到原处；书内链接跳过去后可一键返回。
  //   查找：逐章异步过一遍全书，命中只在挂着的章里画（::highlight，不改 DOM）。
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import ViewerState from './kit/ViewerState.svelte';
  import VIcon from './kit/VIcon.svelte';
  import { tip } from './kit/tooltip.js';
  import { useViewer, isEditable } from './kit/context.js';
  import FindBar from './paged/FindBar.svelte';
  import PdfSidebar from './pdf/PdfSidebar.svelte';
  import { attachGestures } from './pdf/gestures.js';
  import { pointer } from '../../lib/layout.svelte.js';
  import { recoverStaleChunk } from '../../lib/staleGuard.js';
  import { openExternalUrl } from '../../lib/pluginUi.svelte.js';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { openBook } from './epub/book.js';
  import { createBuilder, indexText, queryRe, rangeOf } from './epub/chapter.js';
  import { createFlow } from './epub/flow.js';
  import '../../lib/doctheme.css';

  let { item } = $props();

  const viewer = useViewer();
  const touch = $derived(viewer.inShell ? viewer.touch : !pointer.fine);
  const fine = $derived(!touch);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const pref = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const isDark = () => document.documentElement.dataset.theme !== 'light';

  let phase = $state('loading');        // loading | ready | error
  let err = $state.raw(null);           // { title, detail, icon, status?, retry? }
  let book = $state.raw(null);
  let builder = null, flow = null, ctl = null, gen = 0, dead = false;
  let rootEl = $state(null), scroller = $state(null), column = $state(null);
  let rootW = $state(0);

  // —— 载入 ——
  async function start() {
    const g = ++gen;
    teardown();
    phase = 'loading'; err = null; book = null;
    ctl = new AbortController();
    try {
      let r;
      try { r = await fetch(item.url, { credentials: 'same-origin', signal: ctl.signal }); } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { http: 0 }); }
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { http: r.status });
      let buf;
      try { buf = await r.arrayBuffer(); } catch (e) { throw Object.assign(new Error(String(e?.message || e)), { http: 0 }); }
      const [{ unzipSync }, { default: DOMPurify }] = await Promise.all([import('fflate'), import('dompurify')]);
      if (g !== gen || dead) return;
      const got = openBook(buf, { unzip: unzipSync, parseXml: (s) => new DOMParser().parseFromString(s, 'application/xml') });
      // 单开一份 DOMPurify：全站共用的那份被笔记渲染挂了钩子
      builder = createBuilder(got, DOMPurify(window));
      book = got; phase = 'ready';
      await tick();
      if (g !== gen || dead) return;
      open();
    } catch (e) {
      if (g !== gen || dead || recoverStaleChunk(e)) return;
      const again = { retry: start };
      err = e?.http != null ? { title: t('文件读取失败'), detail: tr(String(e.message || '')), status: e.http, ...again }
        : e?.code === 'drm' ? { title: t('此电子书受版权保护'), detail: t('内容已加密，仅可在购买此书的应用中阅读。'), icon: 'lock' }
          : e?.code === 'empty' ? { title: t('此电子书没有可显示的内容'), detail: '', icon: 'page' }
            : { title: t('无法预览此电子书'), detail: e?.code === 'bad' ? t('文件已损坏，或不是有效的 EPUB 文件。') : String(e?.message || e), icon: 'page', ...(e?.code === 'bad' ? {} : again) };
      phase = 'error';
    }
  }

  let detach = null;
  function open() {
    zoom = clamp(+pref(ZOOM_KEY) || 1, zmin, zmax);
    column.style.zoom = zoom; column.style.setProperty('--z', zoom);
    flow = createFlow({
      book, builder, scroller, host: column, dark: isDark(), minHeight: touch ? 60 : 420,
      onMove: moved, onMount: paintChapter, onUnmount: (i) => { ranges.delete(i); repaint(); },
    });
    detach = attachGestures(scroller, {
      pinchTarget: () => column,
      clampFactor: (f) => clamp(zoom * f, zmin, zmax) / zoom,
      onPinchEnd: ({ factor, x0, y0, cy }) => { if (Math.abs(factor - 1) >= 0.02) zoomTo(zoom * factor, { cx: x0, cy: y0, ty: cy }); },
      onWheelZoom: ({ factor, cx, cy }) => zoomTo(zoom * factor, { cx, cy }),
    });
    const p = fine ? pref(SIDE_KEY) : null;
    sideOpen = fine && book.toc.length > 0 && !sideOverlay && (p ? p === '1' : rootW >= 1000);
    const last = savedPos();
    if (last) {
      flow.goto(last);
      viewer.toast(t('已定位到上次阅读位置'), { ms: 4000, action: { label: t('回到开头'), onClick: () => jump({ i: 0 }) } });
    } else flow.goto({ i: 0 });
  }
  function teardown() {
    ctl?.abort(); ctl = null;            // 关掉或切走时别把整本书下完
    savePos();
    stopFind();
    detach?.(); detach = null;
    flow?.destroy(); flow = null; builder = null;
    pos = null; texts = []; tocHold = -1;
  }

  // —— 阅读位置 ——
  let pos = $state.raw(null);           // { i, f, progress, pinned }
  const POS_KEY = 'bridge.epub.pos', POS_MAX = 80;
  const bookKey = () => `${book.meta.id.slice(0, 100)}|${book.meta.title.slice(0, 100)}|${book.total}`;
  function readAll() { try { const v = JSON.parse(pref(POS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
  function savedPos() {
    const hit = readAll().find((x) => x?.k === bookKey());
    return hit && (hit.i > 0 || hit.f > 0.01) && hit.i < book.chapters.length ? { i: hit.i, f: hit.f } : null;
  }
  let saveT = 0;
  function savePos() {
    clearTimeout(saveT); saveT = 0;
    if (!book || !pos || !flow) return;
    const k = bookKey();
    setPref(POS_KEY, JSON.stringify([{ k, i: pos.i, f: +pos.f.toFixed(4) }, ...readAll().filter((x) => x?.k !== k)].slice(0, POS_MAX)));
  }
  function moved(p) {
    pos = p;
    if (p.pinned) heldTop = scroller.scrollTop;
    else if (Math.abs(scroller.scrollTop - heldTop) > 2) tocHold = -1;
    activeId = activeToc(p);
    if (!saveT) saveT = setTimeout(savePos, 800);
  }

  // —— 目录 ——
  const SIDE_KEY = 'bridge.epub.side';
  let sideOpen = $state(false), sideTab = $state('outline'), activeId = $state(-1);
  // 刚点的那一条：滚不到顶（书末）时也标它，直到读者自己滚动
  let tocHold = -1, heldTop = 0;
  const toc = $derived(book?.toc || []);
  const sideOverlay = $derived(fine && rootW > 0 && rootW < 760);
  function toggleSide() {
    sideOpen = !sideOpen;
    if (fine && !sideOverlay) setPref(SIDE_KEY, sideOpen ? '1' : '0');
  }
  function activeToc({ i }) {
    if (tocHold >= 0) return tocHold;
    let best = -1, bestSpine = -1;
    const line = scroller.getBoundingClientRect().top + Math.min(120, scroller.clientHeight / 3);
    for (const it of toc) {
      if (it.spine < 0 || it.spine > i || it.spine < bestSpine) continue;
      if (it.spine === i && it.frag) { const el = flow?.find(i, it.frag); if (el && el.getBoundingClientRect().top > line) continue; }
      best = it.id; bestSpine = it.spine;
    }
    return best;
  }
  function goToc(it) {
    if (it.spine < 0 || !flow) return;
    jump({ i: it.spine, id: it.frag, gap: 16 }, it.id);
  }
  /** 链接指到的地方正好是目录里的一条：标那一条（书末滚不到顶时按位置算会标成上一章）；说不准就 -1 */
  function tocOf(i, id) {
    const same = toc.filter((x) => x.spine === i);
    return (same.find((x) => (x.frag || '') === (id || '')) || (same.length === 1 ? same[0] : null))?.id ?? -1;
  }
  /** 所有主动跳转走这里：目录标记跟着换（hold = 目录里点的那一条，-1 = 按位置算） */
  function jump(p, hold = -1) { tocHold = hold; flow?.goto(p); }

  // —— 书内链接 ——
  function follow(e) {
    const a = e.composedPath().find((n) => n.nodeType === 1 && n.localName === 'a');
    if (!a) return;
    const to = a.getAttribute('data-ep-to');
    if (to) {
      e.preventDefault();
      const [, i, id] = /^(\d+)#(.*)$/s.exec(to) || [];
      const back = pos && { i: pos.i, f: pos.f };
      jump({ i: +i, id, gap: 16 }, tocOf(+i, id));
      if (back) viewer.toast(t('已跳转'), { ms: 6000, action: { label: t('返回'), onClick: () => jump(back) } });
      return;
    }
    const href = a.getAttribute('href') || a.getAttribute('xlink:href');
    if (href == null) return;
    e.preventDefault();
    if (/^https?:/i.test(href)) openExternalUrl(href);
    else if (/^mailto:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
  }

  // —— 字号 ——
  const ZOOM_KEY = 'bridge.epub.zoom';
  const STEPS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
  const zmin = $derived(touch ? 0.8 : 0.6), zmax = $derived(touch ? 2 : 2.5);
  let zoom = $state(1);
  const pct = $derived(Math.round(zoom * 100));
  function zoomTo(z, anchor) {
    z = clamp(z, zmin, zmax);
    if (!flow || Math.abs(z - zoom) < 0.002) return;
    flow.rescale(() => { zoom = z; column.style.zoom = z; column.style.setProperty('--z', z); }, anchor);
    setPref(ZOOM_KEY, z.toFixed(3));
  }
  const zoomIn = () => zoomTo(STEPS.find((v) => v > zoom + 0.005) ?? zmax);
  const zoomOut = () => zoomTo([...STEPS].reverse().find((v) => v < zoom - 0.005) ?? zmin);
  const zoomItems = () => (touch ? [0.8, 0.9, 1, 1.1, 1.25, 1.5, 2] : [0.8, 0.9, 1, 1.1, 1.25, 1.5, 2, 2.5])
    .map((z) => ({ label: `${Math.round(z * 100)}%`, checked: Math.abs(zoom - z) < 0.005, onSelect: () => zoomTo(z) }));

  // —— 查找 ——
  const HL = typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight !== 'undefined';
  const MAX_HITS = 5000;
  let fOpen = $state(false), fQuery = $state(''), fCase = $state(false), fPending = $state(false);
  let fCur = $state(0), fTotal = $state(0);
  let findBar = $state(null);
  let hits = [];                        // 每章一个数组 [{ start, len }]（没查到的章 = undefined）
  let cur = null;                       // { i, k }
  let ranges = new Map();               // 挂着的章 → Range[]
  let texts = [];                       // 每章的文字（查过一次就留着）
  let findGen = 0, paintQ = 0;

  function stopFind() {
    findGen++;
    hits = []; cur = null; ranges = new Map(); fCur = 0; fTotal = 0; fPending = false;
    cancelAnimationFrame(paintQ); paintQ = 0;
    if (HL) { CSS.highlights.delete('ep-hit'); CSS.highlights.delete('ep-cur'); }
  }
  function matchAll(text, re) {
    const out = [];
    for (const m of text.matchAll(re)) { if (!m[0]) break; out.push({ start: m.index, len: m[0].length }); if (out.length >= MAX_HITS) break; }
    return out;
  }
  async function search(q) {
    stopFind();
    const re = queryRe(q, fCase);
    if (!re || !flow) return;
    const g = findGen, b = book, total = b.chapters.length;
    const from = pos?.i || 0;
    fPending = true;
    let slice = performance.now(), sum = 0;
    for (let s = 0; s < total && sum < MAX_HITS; s++) {
      const i = (from + s) % total;
      if (texts[i] == null) { try { texts[i] = indexText(builder.build(i, { plain: true }).body).text; } catch { texts[i] = ''; } }
      hits[i] = matchAll(texts[i], re);
      sum += hits[i].length;
      if (hits[i].length) {
        fTotal = sum;
        const body = flow.body(i);
        if (body) paintChapter(i, body);
        if (!cur) first(i, i === from && s === 0);
        else count();
      }
      if (performance.now() - slice > 12) {
        await new Promise((r) => setTimeout(r));
        if (g !== findGen || dead) return;
        slice = performance.now();
      }
    }
    fPending = false;
    // 当前这一章里眼前之后没有、后面各章也没有：绕回这一章的第一处
    if (!cur && hits[from]?.length) select({ i: from, k: 0 });
    count();
  }
  /** 定第一处：起始章里从眼前往后找，别的章取第一个 */
  function first(i, here) {
    let k = 0;
    if (here) {
      const top = scroller.getBoundingClientRect().top;
      k = (ranges.get(i) || []).findIndex((r) => r && r.getBoundingClientRect().bottom >= top);
      if (k < 0) return;
    }
    select({ i, k });
  }
  function count() {
    if (!cur) { fCur = 0; return; }
    let c = cur.k + 1;
    for (let i = 0; i < cur.i; i++) c += hits[i]?.length || 0;
    fCur = c;
  }
  function select(next) {
    cur = next;
    count();
    const h = hits[next.i][next.k];
    jump({ i: next.i, gap: Math.round(scroller.clientHeight / 3), lazy: true, target: (body) => ranges.get(next.i)?.[next.k] || rangeOf(indexText(body), h.start, h.len) });
    repaint();
  }
  function onStep(dir) {
    if (!cur) return;
    const n = book.chapters.length;
    let { i, k } = cur;
    k += dir;
    for (let guard = 0; guard <= n && !(hits[i] && k >= 0 && k < hits[i].length); guard++) {
      i = (i + dir + n) % n;
      k = dir > 0 ? 0 : (hits[i]?.length || 0) - 1;
    }
    if (hits[i]?.[k]) select({ i, k });
  }
  function paintChapter(i, body) {
    if (!hits[i]?.length) return;
    const index = indexText(body);
    ranges.set(i, hits[i].map((h) => rangeOf(index, h.start, h.len)));
    repaint();
  }
  function repaint() {
    if (paintQ) return;
    paintQ = requestAnimationFrame(() => {
      paintQ = 0;
      const one = cur && ranges.get(cur.i)?.[cur.k];
      if (HL) {
        CSS.highlights.set('ep-hit', new Highlight(...[...ranges.values()].flat().filter(Boolean)));
        if (one) { const h = new Highlight(one); h.priority = 1; CSS.highlights.set('ep-cur', h); } else CSS.highlights.delete('ep-cur');
      } else if (one) try { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(one); } catch {}
    });
  }
  function onCase(on) { fCase = on; search(fQuery); }
  function openFind() { if (fOpen) findBar?.focus(); else fOpen = true; }
  function closeFind() {
    // 焦点还在查找条里就交回滚动区（查找条一卸载焦点会掉到 body，键盘滚动也断了）
    const a = document.activeElement;
    if (fOpen && scroller && (!a || a === document.body || a.closest?.('.fb'))) try { scroller.focus({ preventScroll: true }); } catch {}
    fOpen = false; fQuery = '';
    stopFind();
  }

  // —— 外框声明 ——
  const chapterName = $derived(activeId >= 0 ? toc[activeId]?.title || '' : '');
  const infoRows = $derived.by(() => {
    const m = book?.meta;
    if (!m) return [];
    return [[t('书名'), m.title], [t('作者'), m.authors.join('、')], [t('出版社'), m.publisher], [t('出版日期'), m.date.slice(0, 10)], [t('语言'), m.language]]
      .filter(([, v]) => v).map(([label, value]) => ({ label, value }));
  });
  $effect(() => {
    if (phase !== 'ready') return;
    const tch = touch;
    return untrack(() => viewer.declare({
      subtitle: () => (pos ? [chapterName, `${Math.floor(pos.progress * 100)}%`].filter(Boolean).join(' · ') : ''),
      tools: () => [
        ...(toc.length ? [{ id: 'side', icon: 'sidebar', label: tc('preview', '目录'), onClick: toggleSide, active: sideOpen }] : []),
        { id: 'find', icon: 'search', label: t('查找'), kbd: 'Ctrl+F', onClick: openFind, active: fOpen },
      ],
      menu: () => [{ label: t('字号'), icon: 'fit', detail: `${pct}%`, submenu: { title: t('字号'), items: zoomItems } }],
      info: () => infoRows,
      keys: onKeys,
      float: tch ? undefined : floatBar,
    }));
  });

  function onKeys(e) {
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (k === 'f' || k === 'F')) { openFind(); return true; }
    if (k === 'F3' || (mod && (k === 'g' || k === 'G'))) { if (fOpen && fQuery) onStep(e.shiftKey ? -1 : 1); else openFind(); return true; }
    if (k === 'Escape') {
      if (fOpen) { closeFind(); return true; }
      if (sideOpen && (sideOverlay || touch)) { sideOpen = false; return true; }   // 触屏是抽屉：先收它（接键盘的平板）
      return false;
    }
    if (mod && !e.altKey && (k === '=' || k === '+')) { zoomIn(); return true; }
    if (mod && !e.altKey && (k === '-' || k === '_')) { zoomOut(); return true; }
    if (mod && !e.altKey && k === '0') { zoomTo(1); return true; }
    if (isEditable(e.target) || mod || e.altKey || !flow || e.target?.closest?.('[role="tree"]')) return false;
    const el = e.composedPath?.()[0];
    if (k === 'Enter' && el?.closest?.('[data-ep-to]')) { follow(e); return true; }
    if (k === ' ' && el?.closest?.('button, a')) return false;
    const page = Math.max(40, scroller.clientHeight - 48);
    const by = { ArrowDown: 48, ArrowUp: -48, PageDown: page, PageUp: -page, ' ': e.shiftKey ? -page : page }[k];
    if (by) { flow.release(); scroller.scrollBy({ top: by }); return true; }
    if (k === 'Home') { jump({ i: 0 }); return true; }
    if (k === 'End') { flow.release(); scroller.scrollTo({ top: scroller.scrollHeight }); return true; }
    return false;
  }

  let ro = null, mo = null;
  onMount(() => {
    rootW = rootEl.clientWidth;
    ro = new ResizeObserver(() => { rootW = rootEl?.clientWidth || 0; });
    ro.observe(rootEl);
    mo = new MutationObserver(() => flow?.setDark(isDark()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    addEventListener('pagehide', savePos);
    start();
  });
  onDestroy(() => {
    dead = true; gen++;
    removeEventListener('pagehide', savePos);
    ro?.disconnect(); mo?.disconnect();
    teardown();
  });
</script>

{#snippet floatBar()}
  <button type="button" class="vw-btn" disabled={zoom <= zmin + 1e-3} onclick={zoomOut} use:tip={{ label: tc('files', '缩小'), kbd: 'Ctrl+-' }}><VIcon name="zoomOut" /></button>
  <button type="button" class="vw-btn vw-txt ep-pct" onclick={(e) => viewer.openMenu({ anchor: e.currentTarget, items: zoomItems, title: t('字号'), place: 'top' })} use:tip={{ label: t('字号'), kbd: 'Ctrl+0' }}>{pct}%</button>
  <button type="button" class="vw-btn" disabled={zoom >= zmax - 1e-3} onclick={zoomIn} use:tip={{ label: tc('files', '放大'), kbd: 'Ctrl+=' }}><VIcon name="zoomIn" /></button>
{/snippet}

{#snippet find()}
  <FindBar bind:this={findBar} open={fOpen} bind:query={fQuery} current={fCur} total={fTotal} pending={fPending} caseSensitive={fCase} {touch}
    onquery={search} onstep={onStep} oncase={onCase} onclose={closeFind} />
{/snippet}

<div class="ep" class:touch class:fine bind:this={rootEl} data-phase={phase} data-zoom={zoom.toFixed(3)} data-hits={fTotal}>
  {#if phase === 'loading'}
    <ViewerState kind="loading" />
  {:else if phase === 'error'}
    <ViewerState kind="error" icon={err.icon || 'error'} title={err.title} detail={err.detail} status={err.status || 0} onRetry={err.retry || null} />
  {:else}
    {#if touch}{@render find()}{/if}
    <div class="ep-body">
      {#if toc.length}
        <PdfSidebar open={sideOpen} {touch} overlay={sideOverlay} title={tc('preview', '目录')} bind:tab={sideTab} only="outline"
          outline={toc} {activeId} ongo={goToc} onclose={() => (sideOpen = false)} />
      {/if}
      <div class="ep-main">
        {#if !touch}{@render find()}{/if}
        <div class="ep-scroll" bind:this={scroller} tabindex="-1">
          <!-- 点击只接书里的链接；键盘回车在 onKeys 里 -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="ep-col" bind:this={column} lang={book.meta.language || null} onclick={follow}></div>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  /* 纸与台面同 WordDoc：亮色近白纸、暗色暖墨纸。--ep-* 由这里给，影子根里的正文继承 */
  .ep { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--md-stage); color: var(--md-fg);
    --ep-paper: var(--md-panel); --ep-img: none; --ep-font: var(--sans); --ep-pad: 72px 84px; --ep-min: 420px; }
  /* 透明底的图是按白纸画的：暗纸上垫一块浅底板 */
  :global(html:not([data-theme="light"])) .ep { --ep-paper: var(--md-bg); --ep-img: #f4f3ee; --ep-ink: #1f1e1c; }
  .ep-body { position: relative; flex: 1; min-height: 0; display: flex; }
  .ep-main { position: relative; flex: 1; min-width: 0; }
  /* 滚动锚定由 flow.js 自己做，关掉浏览器的，免得补两次 */
  .ep-scroll { position: absolute; inset: 0; overflow: auto; overflow-anchor: none; overscroll-behavior: contain; touch-action: pan-x pan-y; outline: none;
    padding: 24px 32px 88px; box-sizing: border-box; }
  .ep.fine .ep-scroll { scrollbar-gutter: stable; }
  .ep-col { width: min(760px, 100%); margin: 0 auto; font-family: var(--ep-font); font-size: 17px; line-height: 1.75; }
  .ep-col :global(.ep-ch) { display: block; box-sizing: border-box; margin: 0 0 18px; background: var(--ep-paper); box-shadow: var(--md-shadow-thumb); }
  :global(html:not([data-theme="light"])) .ep-col :global(.ep-ch) { box-shadow: 0 2px 14px rgba(0, 0, 0, .45), 0 0 0 .5px rgba(255, 255, 255, .06); }
  /* 触屏：没有台面，纸就是整屏；zoom 只放大字，边距按倍数折回去保持 20 */
  .ep.touch { background: var(--ep-paper); --ep-min: 60px; }
  .ep.touch .ep-scroll { padding: 0 0 calc(24px + var(--sab, 0px)); }
  .ep.touch .ep-col { width: 100%; --ep-pad: calc(24px / var(--z, 1)) calc(20px / var(--z, 1)); }
  .ep.touch .ep-col :global(.ep-ch) { margin: 0; box-shadow: none; background: none; }
  .ep.touch .ep-col :global(.ep-ch + .ep-ch) { border-top: 1px solid var(--md-line); }

  .ep-pct { min-width: 56px; justify-content: center; font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
</style>
