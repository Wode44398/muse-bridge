// 整本书的滚动排布：每章一个 <section>（各自影子根，书的样式互不串、也漏不到界面上），只挂视口附近的章。
//   · 没挂的章用估计高度占位（按章的字节数和已量过的章推），挂上后按真实高度；
//   · 高度一变（挂上、回收、图片载入、改字号、改窗宽）就按锚点元素补回滚动位置，眼前那一行不动；
//   · 跳转 / 恢复位置走 pin：图片陆续载入期间反复对准目标，用户一动手就放开。
// 命令式实现、不依赖 Svelte；字号由外面在 host 上设 CSS zoom。

const KEEP = 24;                 // 最多同时挂多少章，再多就从最远的收起
const AHEAD = 2, BEHIND = 1.5;   // 视口下方 / 上方预备几屏
const PIN_MS = 4000;             // 对准目标最多持续多久
const SMALL = 3000;              // 小于这个字节数的章多半只有图或标题，单独估高
const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/;
const BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml' };

// 书的样式之前：缺省版式。之后：守住边界的几条
const BASE = `
:host { display: block; user-select: text; -webkit-user-select: text; -webkit-touch-callout: default; }
body { display: block; line-height: 1.75; overflow-wrap: anywhere; }
p { margin: .6em 0; }
h1, h2, h3, h4, h5, h6 { line-height: 1.35; }
a { color: var(--md-link); text-underline-offset: 2px; }
a[data-ep-to]:focus-visible, a[href]:focus-visible { outline: 2px solid var(--md-accent); outline-offset: 2px; border-radius: 2px; }
* { border-color: var(--md-line-2); }
hr { border: 0; border-top: 1px solid var(--md-line-2); margin: 1.6em 0; }
table { border-collapse: collapse; }
pre, code, kbd, samp { font-family: var(--md-mono); font-size: .9em; }
pre { white-space: pre-wrap; }
blockquote { margin: 1em 0; padding-left: 1.2em; }
img[width][height] { height: auto; }
rt { user-select: none; -webkit-user-select: none; }
::highlight(ep-hit) { background-color: rgba(235, 196, 98, .45); color: inherit; }
::highlight(ep-cur) { background-color: rgba(217, 119, 87, .55); color: inherit; }
`;
const EDGE = `body { display: block !important; box-sizing: border-box !important; width: auto !important; min-width: 0 !important; max-width: none !important; height: auto !important;
  max-height: none !important; min-height: var(--ep-min) !important; margin: 0 !important; padding: var(--ep-pad) !important; float: none !important; border: 0 !important; opacity: 1 !important; }`;
// 放进 @layer 的那份管书里写了 !important 的：同是 !important，分层的压过不分层的，不论选择器多具体
const GUARD = `${EDGE} @layer edge { ${EDGE} }
body { overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }
img, svg { max-width: 100% !important; object-fit: contain; }
svg[viewBox] { height: auto !important; }
img, svg { background: var(--ep-img); }
svg { color: var(--ep-ink, inherit); }
a[data-ep-to], a[href] { cursor: pointer; }
`;

const idle = typeof requestIdleCallback === 'function' ? (fn) => requestIdleCallback(fn, { timeout: 250 }) : (fn) => setTimeout(fn, 40);
const unidle = typeof cancelIdleCallback === 'function' ? (id) => cancelIdleCallback(id) : clearTimeout;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const base64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };

/**
 * @param {{
 *   book: ReturnType<import('./book.js').openBook>,
 *   builder: { build(i: number): { body: HTMLElement, layout: CSSStyleSheet[], color: CSSStyleSheet[] } },
 *   scroller: HTMLElement, host: HTMLElement, dark: boolean, minHeight?: number,
 *   onMove?: (p: { i: number, f: number, progress: number, pinned: boolean }) => void,
 *   onMount?: (i: number, body: HTMLElement) => void, onUnmount?: (i: number) => void,
 * }} o
 */
export function createFlow({ book, builder, scroller, host, dark, minHeight = 120, onMove, onMount, onUnmount }) {
  const base = new CSSStyleSheet(); base.replaceSync(BASE);
  const guard = new CSSStyleSheet(); guard.replaceSync(GUARD);
  const n = book.chapters.length;
  const before = [];             // 每章之前累计的字节数（算进度）
  book.chapters.reduce((sum, c, i) => { before[i] = sum; return sum + c.size; }, 0);

  const secs = [];
  const area = new Array(n).fill(0);   // 量过的章：高 × 宽（换宽度后按面积折算）
  const live = new Map();              // i → { body, sheets, imgs: Set<path>, wait: number }
  let anchor = null, pin = null, raf = 0, task = 0, dead = false;
  let width = 0, zoom = 1, reT = 0;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const s = document.createElement('section');
    s.className = 'ep-ch'; s.dataset.i = i;
    secs.push(s); frag.append(s);
  }
  host.append(frag);

  // —— 估高 ——
  function readScale() {
    width = secs[0].getBoundingClientRect().width || 1;
    zoom = parseFloat(getComputedStyle(host).zoom) || 1;
  }
  const localW = () => width / zoom;
  function measure(i) {
    const h = secs[i].getBoundingClientRect().height / zoom;
    if (h > 0) area[i] = h * localW();
  }
  function estimate() {
    let a = 0, b = 0;
    const small = [];
    for (let i = 0; i < n; i++) {
      if (!area[i]) continue;
      if (book.chapters[i].size < SMALL) small.push(area[i]); else { a += area[i]; b += book.chapters[i].size; }
    }
    small.sort((x, y) => x - y);
    const rate = b ? a / b : 180, mid = small.length ? small[small.length >> 1] : 0;
    const w = localW();
    for (let i = 0; i < n; i++) {
      if (live.has(i)) continue;
      const size = book.chapters[i].size;
      const guess = area[i] || (size < SMALL && mid ? mid : size * rate);
      const h = Math.round(Math.max(minHeight, guess / w)) + 'px';
      if (secs[i].style.height !== h) secs[i].style.height = h;
    }
  }

  // —— 定位 ——
  const top0 = () => scroller.getBoundingClientRect().top;
  /** 视口里纵坐标 y 处（或其上方最近）的那一章 */
  function at(y) {
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (secs[m].getBoundingClientRect().top <= y) lo = m; else hi = m - 1; }
    return lo;
  }
  /** (x, y) 处最贴身的块：当滚动锚点用；没有就给整章 */
  function blockAt(x, y) {
    const i = at(y), rec = live.get(i);
    if (!rec) return secs[i];
    const limit = scroller.clientHeight * 0.6;
    let el = secs[i].shadowRoot.elementFromPoint(x, y);
    if (!el || el === rec.body || !rec.body.contains(el)) {
      // 点在段落之间的空白上：往下找第一个还没滚过去的块
      el = rec.body;
      for (let deep = 0; deep < 12; deep++) {
        const next = [...el.children].find((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > y; });
        if (!next) break;
        el = next;
        if (el.getBoundingClientRect().height <= limit) break;
      }
      return el === rec.body ? secs[i] : el;
    }
    while (el.parentElement && el.parentElement !== rec.body && getComputedStyle(el).display === 'inline') el = el.parentElement;
    return el;
  }
  function capture() {
    if (pin) return;
    const r = scroller.getBoundingClientRect();
    const el = blockAt(r.left + r.width / 2, r.top + 4);
    anchor = { el, dy: el.getBoundingClientRect().top - r.top };
  }
  function hold() {
    if (pin) { applyPin(); return; }
    if (!anchor || !anchor.el.isConnected || scroller.scrollTop <= 0) return;
    const d = anchor.el.getBoundingClientRect().top - top0() - anchor.dy;
    if (Math.abs(d) >= 1) scroller.scrollTop += d;
  }

  function find(body, id) {
    if (!id) return null;
    const q = CSS.escape(id);
    let el = body.querySelector(`#${q}`) || body.querySelector(`[name="${q}"]`);
    // 锚点落在不显示的元素上时没有位置可言：用它的上级
    while (el && el !== body && !el.getClientRects().length) el = el.parentElement;
    return el === body ? null : el;
  }
  function applyPin() {
    const { i, f = 0, id, target, gap = 0, lazy } = pin;
    const rec = live.get(i);
    const view = scroller.getBoundingClientRect();
    let r = null;
    if (rec && target) r = target(rec.body)?.getBoundingClientRect() || null;
    else if (rec && id) r = find(rec.body, id)?.getBoundingClientRect() || null;
    const s = secs[i].getBoundingClientRect();
    if (r && lazy && r.top >= view.top + 64 && r.bottom <= view.bottom - 40) return;
    const y = r ? r.top - gap : s.top + f * s.height;
    const d = y - view.top;
    if (Math.abs(d) >= 1) scroller.scrollTop += d;
  }
  const release = () => { if (pin) { pin = null; capture(); report(); } };

  function report() {
    if (dead || !onMove) return;
    const view = scroller.getBoundingClientRect();
    const i = at(view.top + 8);
    const s = secs[i].getBoundingClientRect();
    const f = clamp(s.height ? (view.top - s.top) / s.height : 0, 0, 1);
    const end = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    onMove({ i, f, progress: end ? 1 : (before[i] + f * book.chapters[i].size) / book.total, pinned: !!pin });
  }

  // —— 挂上 / 收起 ——
  const urls = new Map();              // 包内路径 → { url, n }
  function mount(i) {
    if (live.has(i)) return;
    const sec = secs[i];
    const root = sec.shadowRoot || sec.attachShadow({ mode: 'open' });
    let got;
    try { got = builder.build(i); } catch (e) { console.warn('[epub] chapter', i, e); got = { body: document.createElement('body'), layout: [], color: [] }; }
    const rec = { body: got.body, layout: got.layout, color: got.color, imgs: new Set(), queue: [...got.body.querySelectorAll('[data-ep-src]')] };
    live.set(i, rec);
    dress(rec, root);
    root.replaceChildren(rec.body);
    sec.style.height = '';
    onMount?.(i, rec.body);
    if (rec.queue.length) schedule();
  }
  function dress(rec, root) { root.adoptedStyleSheets = [base, ...rec.layout, ...(dark ? [] : rec.color), guard]; }
  function unmount(i) {
    const rec = live.get(i);
    if (!rec) return;
    measure(i);
    secs[i].style.height = `${Math.max(1, Math.round(area[i] / localW()))}px`;
    live.delete(i);
    onUnmount?.(i);
    secs[i].shadowRoot.replaceChildren();
    for (const p of rec.imgs) { const u = urls.get(p); if (u && !--u.n) { if (u.url.startsWith('blob:')) URL.revokeObjectURL(u.url); urls.delete(p); } }
  }

  // 图片：一次解几张，挂在图上；同一张图多处引用只占一份
  function loadImages(rec) {
    const batch = rec.queue.splice(0, 6);
    const need = [...new Set(batch.map((el) => el.dataset.epSrc))].filter((p) => !urls.has(p));
    const bytes = book.read(need);
    for (const p of need) {
      const u8 = bytes.get(p);
      const type = [book.typeOf(p), BY_EXT[/\.(\w+)$/.exec(p)?.[1]?.toLowerCase()]].find((x) => IMAGE_TYPE.test(x || ''));
      if (!u8 || !type) continue;
      // SVG 用 data: 而不是 blob:——blob 地址和本站同源，被单独打开时里面的脚本就能在本站身份下跑
      urls.set(p, { url: type === 'image/svg+xml' ? `data:${type};base64,${base64(u8)}` : URL.createObjectURL(new Blob([u8], { type })), n: 0 });
    }
    for (const el of batch) {
      const p = el.dataset.epSrc, u = urls.get(p);
      if (!u) continue;
      if (!rec.imgs.has(p)) { rec.imgs.add(p); u.n++; }
      el.setAttribute(el.localName === 'img' ? 'src' : 'href', u.url);
    }
  }

  // —— 调度 ——
  // 视口里的章当场挂上（不留白）；前后预备的和图片放到空闲时，一次一件
  function plan() {
    const view = scroller.getBoundingClientRect(), H = view.height;
    const out = { now: [], soon: [], lo: 0, hi: 0 };
    out.lo = at(view.top - H * BEHIND);
    for (let i = out.lo; i < n; i++) {
      const r = secs[i].getBoundingClientRect();
      if (r.top > view.bottom + H * AHEAD) break;
      out.hi = i;
      if (live.has(i)) continue;
      if (r.bottom > view.top && r.top < view.bottom) out.now.push(i);
      else out.soon.push([Math.min(Math.abs(r.top - view.bottom), Math.abs(view.top - r.bottom)), i]);
    }
    return out;
  }
  function settle() {
    if (dead) return;
    // 挂上一章会改变后面各章的位置：重复几次直到视口里没有空着的
    for (let k = 0; k < 6; k++) {
      const { now } = plan();
      if (!now.length) break;
      mount(now[0]);
      hold();
    }
  }
  function tick() {
    raf = 0;
    if (dead) return;
    capture();
    settle();
    report();
    schedule();
  }
  const kick = () => { if (!raf && !dead) raf = requestAnimationFrame(tick); };
  function schedule() { if (!task && !dead) task = idle(work); }
  function work() {
    task = 0;
    if (dead) return;
    const { soon, lo, hi } = plan();
    const mid = at(top0() + 8);
    const rec = [...live].filter(([, r]) => r.queue.length).sort((a, b) => Math.abs(a[0] - mid) - Math.abs(b[0] - mid))[0];
    if (rec && (Math.abs(rec[0] - mid) <= 1 || !soon.length)) { loadImages(rec[1]); schedule(); return; }
    if (soon.length) {
      soon.sort((a, b) => a[0] - b[0]);
      capture();
      mount(soon[0][1]);
      hold();
      schedule();
      return;
    }
    if (live.size > KEEP) {
      const far = [...live.keys()].filter((i) => i < lo || i > hi).sort((a, b) => Math.abs(b - mid) - Math.abs(a - mid))[0];
      if (far != null) { capture(); unmount(far); hold(); schedule(); return; }
    }
    // 手头没活了：用量过的章把其余的估高修准（滚动条长度随之更准）
    for (const i of live.keys()) measure(i);
    capture(); estimate(); hold(); report();
    if (pin && Date.now() > pin.until) release();
  }

  const ro = new ResizeObserver(() => {
    if (dead) return;
    const w = secs[0].getBoundingClientRect().width;
    if (Math.abs(w - width) > 0.5) { readScale(); clearTimeout(reT); reT = setTimeout(() => { estimate(); hold(); kick(); }, 120); }
    hold();
    kick();
  });
  const user = () => release();
  const ac = new AbortController();
  scroller.addEventListener('scroll', kick, { passive: true, signal: ac.signal });
  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) scroller.addEventListener(ev, user, { passive: true, capture: true, signal: ac.signal });

  readScale();
  estimate();
  ro.observe(host);
  ro.observe(scroller);

  const api = {
    /** 当前挂着的那一章的 <body>（没挂 = null） */
    body: (i) => live.get(i)?.body || null,
    mounted: () => [...live.keys()].sort((a, b) => a - b),
    find: (i, id) => { const rec = live.get(i); return rec ? find(rec.body, id) : null; },
    release,
    /**
     * 跳到一处：i = 第几章，f = 章内比例，id = 锚点名，target(body) = 自己给元素 / Range；
     * gap = 目标离视口顶的距离；lazy = 已经看得见就不动
     */
    goto(p) {
      if (dead) return;
      pin = { ...p, i: clamp(p.i | 0, 0, n - 1), until: Date.now() + PIN_MS };
      if (!pin.lazy || !live.has(pin.i)) { const d = secs[pin.i].getBoundingClientRect().top - top0(); if (!live.has(pin.i) || Math.abs(d) > scroller.clientHeight) scroller.scrollTop += d; }
      mount(pin.i);
      applyPin();
      settle();
      report();
      schedule();
    },
    /** 改字号：apply() 里改 host 的 zoom；眼前（或 cx, cy 处）的那一行留在 (tx, ty) */
    rescale(apply, { cx, cy, ty = cy } = {}) {
      pin = null;
      const r = scroller.getBoundingClientRect();
      const x = cx ?? r.left + r.width / 2, y = cy ?? r.top + 4, to = ty ?? y;
      const el = blockAt(x, y), a = el.getBoundingClientRect();
      const f = a.height ? (y - a.top) / a.height : 0;
      for (const i of live.keys()) measure(i);
      apply();
      readScale();
      estimate();
      const b = el.getBoundingClientRect();
      scroller.scrollTop += b.top + f * b.height - to;
      capture(); settle(); report(); schedule();
    },
    setDark(on) {
      if (on === dark) return;
      dark = on;
      for (const [i, rec] of live) dress(rec, secs[i].shadowRoot);
    },
    destroy() {
      dead = true;
      ac.abort(); ro.disconnect(); clearTimeout(reT);
      if (raf) cancelAnimationFrame(raf);
      if (task) unidle(task);
      for (const u of urls.values()) if (u.url.startsWith('blob:')) URL.revokeObjectURL(u.url);
      urls.clear(); live.clear();
      host.replaceChildren();
    },
  };
  return api;
}
