// 触屏长按选中：在正文区（.sel-text；Codex 的 iframe 里是消息节点）整套接管系统的长按选字，换成和电脑端同一种墨，
// 外加一对自绘选择柄、拖动时的放大镜、松手后的横排工具条。系统的选择柄和浮条网页改不了样子，所以选区不进浏览器，
// 用一对文本位置自己记（words.js）。输入框、代码编辑器、终端照旧用系统的。
//
// 有自己的选区模型的编辑器（md 编辑器）也可以接进来：在它的内容根上标 data-sel-touch，并挂一个适配器 el.__selTouch
// （接口见下面 adapter 一节）。这时选区以编辑器的状态为准，这里的一对文本位置只是它在当前 DOM 里的投影——
// 编辑器重画了 DOM（虚拟滚动、标记显隐）就从状态重新取，不会因为节点被换掉而丢选区。
//
// 不接管的情况：iOS（没有真机验过，系统选择照旧）；设置里打开了「使用系统的文字选择」；安卓读屏（TalkBack）开着。
//
// 手势：长按 130ms 起淡墨从指下按词渗开（蓄力），420ms 落定、轻震；落定后不松手接着拖按词扩；松手出柄和工具条。
// 拖柄按字走，拖过另一头换手，贴近滚动区上下边自动滚。点选区本身收起 / 叫回工具条，点别处取消。
//
// 滚动：落定后再动的手指不许变成页面滚动，要在 touchmove 上拦。Chrome 在 touchstart 那一刻就按「这片区域有没有
// 阻塞型 touchmove 监听」决定滚动交不交给合成器，现挂来不及——所以对话的滚动容器常驻挂一个守卫（touchGuard），
// 平时直接放行；别的正文区第一次被摸到时补挂，从下一次手势起生效。
import { Ink } from './engine.js';
import { measure } from './measure.js';
import { findHost, skinOf, backdropOf, themeOf, bgOf, layerFor, RADIUS } from './host.js';
import { caretAt, wordAt, elRange, cmp, mkRange, alive } from './words.js';
import { createHandles, mountHandles, handleOf, grab, passHandles, showHandles, hideHandles, stepHandles } from './handles.js';
import { createLoupe, showLoupe, hideLoupe, stepLoupe } from './loupe.js';
import { showBar, hideBar, confirmBar, barContains, barOn } from './touchbar.js';
import { rangeToMd } from './markdown.js';
import * as A from './actions.js';
import { t } from '../i18n.js';

const NO_TOUCH = 'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .cm-editor, .xterm, .textLayer, [data-sel-ink-off], [data-ts-root]';
// 这几个数要上真机（含折叠屏内外屏）再调一轮。LINE_SLACK：拖柄时换行的滞回（行高的几成），手指上下飘一点不在两行之间来回跳
const CHARGE_MS = 130, LONG_MS = 420, SLOP = 8, EDGE = 64, AUTO_MAX = 900, LINE_SLACK = 0.3;
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const URL_RE = /https?:\/\/[^\s<>"'）)】]+/;
const REDUCE = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const elOf = (n) => (n && n.nodeType === 3 ? n.parentElement : n);
let active = null;   // 有触屏选区的那个文档（全局只有一处选区）
const states = new WeakMap();   // 文档 → 它的触屏状态（给编辑器适配器回调用）

// ── 编辑器适配器（el.__selTouch）──
// 位置用编辑器自己的文档位置（整数）；s / e 是它在当前 DOM 里的文本位置 { n, o }（按渲染出来的那一段夹过）。
//   select(s, e)          长按落定：把这两个文本位置之间选中 → { s, e, from, to }，选不了返回 null
//   setRange(anchor, head) 按文档位置改选区（head 是手指带着的那一头）→ { s, e, from, to } | null
//   range()               编辑器此刻的选区 → { s, e, from, to }；没有选区返回 null
//   posAt(pt)             文本位置 → 文档位置
//   all()                 全选 → { s, e, from, to } | null
//   items(api)            工具条条目；api = { confirmed(label), clear(), selectAll() }
//   keep(target)          点在编辑器自己的浮层上（格式条、菜单）：不算「点别处」，选区留着给那个按钮用
//   shell()               放大镜克隆内容时，祖先空壳套到哪一层为止（编辑器的样式挂在滚动容器之外的祖先上）
//   on() / drop(collapse) 墨出现 / 收掉（collapse：顺手把编辑器的选区收成光标）
const adOf = (zone) => (zone && zone.__selTouch) || null;
// 编辑器里自带输入的小部件（表格格子、属性面板）和整块渲染的部件不接管：它们的字对不上文档位置
const ED_SKIP = 'input, textarea, select, button, [contenteditable="false"], [contenteditable="plaintext-only"], [data-sel-ink-off]';

let a11yAt = -1e9, a11yVal = false;
function a11yOn() {
  const now = performance.now();
  if (now - a11yAt > 3000) { a11yAt = now; try { a11yVal = !!window.AndroidStore?.touchExploration?.(); } catch { a11yVal = false; } }
  return a11yVal;
}
// 设置 › 通用「使用系统的文字选择」存在本机偏好 bridge-prefs（lib/state.svelte.js），这里直接读，不拉整个状态模块
export function takeoverOn() {
  if (IOS) return false;
  try { if (JSON.parse(localStorage.getItem('bridge-prefs') || 'null')?.sysSelect) return false; } catch {}
  return !a11yOn();
}

function haptic(kind) {
  try { if (window.AndroidStore?.haptic) { window.AndroidStore.haptic(kind); return; } } catch {}
  try { navigator.vibrate?.(kind === 'tick' ? 6 : 10); } catch {}
}
// 拖柄每挪一个字轻轻一下（系统 TEXT_HANDLE_MOVE 那种手感）：只走安卓壳的 4ms 极轻脉冲，浏览器的 vibrate 最短也太重，不发；
// 拖得快时 40ms 内只震一次，不连成一片嗡嗡
let softAt = -1e9;
function softTick() {
  const now = performance.now();
  if (now - softAt < 40) return;
  softAt = now;
  try { window.AndroidStore?.haptic?.('text'); } catch {}
}

// ── 滚动守卫 ──
const guarded = new WeakSet();
const busy = () => !!(active && (active.phase === 'extend' || active.drag));
function guard(e) { if (busy() && e.cancelable) e.preventDefault(); }
export function ensureGuard(node) {
  if (!node || guarded.has(node)) return;
  guarded.add(node);
  node.addEventListener('touchmove', guard, { passive: false });
}
// Svelte action：<div class="scroll" use:touchGuard>
export function touchGuard(node) {
  ensureGuard(node);
  return { destroy() { node.removeEventListener('touchmove', guard); guarded.delete(node); } };
}

// ── 状态 ──
function stateFor(doc, opts) {
  const T = {
    doc, win: doc.defaultView, skin: opts.skin || '', frame: opts.frame || null,
    inks: new Set(), ink: null, s: null, e: null, w0: null, side: 'e', ad: null, zoneAd: false,
    host: null, layer: null, zskin: 'bridge', theme: 'dark', bg: '#000',
    phase: 'idle', press: null, drag: null, finger: null, auto: 0, autoAcc: 0,
    H: createHandles(doc), L: createLoupe(doc), raf: 0, last: 0, watch: null, remeasureRaf: 0, check: 0, scrollT: 0, gen: 0,
    touchAt: -1e9, zoneTouch: false, anchorKey: '',
  };
  // actions.js 的 quote() 要的接口
  T.api = { frameOffset: () => frameOffset(T), clear: () => clear(T) };
  return T;
}
function frameOffset(T) {
  if (!T.frame) return { x: 0, y: 0 };
  const r = T.frame.getBoundingClientRect();
  return { x: r.left + T.frame.clientLeft, y: r.top + T.frame.clientTop };
}
function zoneOf(T, el) {
  if (!el || !el.closest) return null;
  const ed = el.closest('[data-sel-touch]');
  if (ed) { const skip = el.closest(ED_SKIP); return skip && ed.contains(skip) ? null : ed; }
  if (el.closest(NO_TOUCH)) return null;
  return T.skin === 'codex' ? el.closest('[data-message-author-role]') : el.closest('.sel-text');
}
const inHost = (T, pt) => !!(pt && zoneOf(T, pt.n.parentElement) && findHost(pt.n.parentElement) === T.host);

function hostRect(T) {
  const h = T.host, d = T.doc;
  if (!h || h === d.scrollingElement || h === d.documentElement || h === d.body) return { left: 0, top: 0, right: T.win.innerWidth, bottom: T.win.innerHeight };
  const r = h.getBoundingClientRect();
  // 浮在滚动区下沿的输入栏：滚动容器把它算进了下内边距（Claude 页 .scroll），可见区扣掉
  const pb = Math.min(parseFloat(T.win.getComputedStyle(h).paddingBottom) || 0, 200);
  return { left: r.left, top: Math.max(0, r.top), right: r.right, bottom: Math.min(r.bottom, T.win.innerHeight) - pb };
}
function visOf(T) {
  const lr = T.layer.getBoundingClientRect(), hr = hostRect(T);
  return { l: hr.left - lr.left, r: hr.right - lr.left, t: hr.top - lr.top, b: hr.bottom - lr.top };
}

// 墨画在哪、什么颜色：背后有实底 → 混合（暗滤色、亮正片叠底）；隔着透明隔离层 → 叠好的颜色；磨砂玻璃 / 背景图 → 半透明强调色
function zoneCtx(T, el) {
  const host = findHost(el);
  const back = backdropOf(host);
  const layer = layerFor(host);
  const skin = skinOf(el, T.skin);
  const rgb = back.ok ? back.rgb : bgOf(el);
  layer.dataset.skin = skin;
  layer.dataset.theme = themeOf(rgb);
  layer.dataset.flat = !back.ok ? 'glass' : back.flat ? '1' : '';
  ensureGuard(host);
  return { host, layer, skin, theme: themeOf(rgb), bg: `rgb(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])})` };
}
function newInk(T, layer, skin, mode, o = {}) {
  const ink = new Ink(layer, { mode, reduce: REDUCE(), r: RADIUS[skin], ...o });
  T.inks.add(ink);
  return ink;
}

// ── 动画循环 ──
function kick(T) {
  if (T.raf) return;
  T.last = performance.now();
  T.raf = T.win.requestAnimationFrame((n) => loop(T, n));
}
function loop(T, now) {
  // 输入事件与 rAF 同帧时帧时间戳早于 kick：时间差夹到 ≥0（电脑端踩过的坑）
  const dt = Math.max(0, Math.min(48, now - T.last));
  T.last = now;
  const reduce = REDUCE();
  let act = false;
  for (const ink of T.inks) { if (ink.step(dt)) act = true; ink.render(); if (ink.dead) T.inks.delete(ink); }
  const lead = T.drag ? T.drag.which : T.phase === 'extend' ? T.side : null;
  if (stepHandles(T.H, T.ink, dt, reduce, lead)) act = true;
  if (T.L.on && T.ink && T.layer) {
    const ed = T.ink.edges(), which = T.drag ? T.drag.which : T.side;
    if (ed) {
      const pos = which === 's' ? T.s : T.e, live = pos && alive(pos);
      const root = live ? zoneOf(T, pos.n.parentElement) || pos.n.parentElement : null;
      stepLoupe(T.L, { edge: ed[which], which, pos: live ? pos : null, finger: T.finger, root, host: (T.ad && T.ad.shell()) || T.host,
        layer: T.layer, inks: T.inks, dt, reduce, vis: visOf(T) });
    }
    act = true;
  }
  if (stepAuto(T, dt)) act = true;
  T.raf = act ? T.win.requestAnimationFrame((n) => loop(T, n)) : 0;
}

// 选区的两个文本位置还作数吗。编辑器里以它的状态为准，每次都重新取（DOM 可能刚被它重画过）
function fresh(T) {
  if (!T.s) return false;
  if (T.ad) {
    const r = T.ad.range();
    if (!r) return false;
    T.s = r.s; T.e = r.e;
    return true;
  }
  return alive(T.s) && alive(T.e);
}

// ── 版面变了（流式输出撑开、窗口转屏、内容被换掉）：重新量，直接落位 ──
function remeasure(T) {
  if (T.remeasureRaf) return;
  T.remeasureRaf = T.win.requestAnimationFrame(() => {
    T.remeasureRaf = 0;
    if (!T.s || !T.ink) return;
    if (!T.host.isConnected) { clear(T); return; }
    if (!fresh(T)) { clear(T, false); return; }
    const layer = layerFor(T.host);
    if (layer !== T.layer) { T.layer = layer; for (const i of T.inks) i.svg = layer; }
    mountHandles(T.H, layer.parentNode, T.zskin, T.theme);
    const ms = measure(mkRange(T.s, T.e), layer.getBoundingClientRect());
    if (T.ad) T.L.src = null;   // 放大镜里的克隆跟着重做（编辑器可能刚重画过这几行）
    if (!ms.length) {
      // 编辑器只画视口附近的行：选区整个滚到了没画出来的地方，墨先收着、选区还在，滚回来再量
      if (T.ad) { T.ink.set([]); T.ink.snap(); kick(T); return; }
      clear(T); return;
    }
    T.ink.set(ms);
    T.ink.snap();
    kick(T);
    if (T.phase === 'sel' && barOn()) placeBar(T, false);
  });
}
function watch(T) {
  unwatch(T);
  const target = T.host === T.doc.scrollingElement ? T.doc.body : T.host;
  const ro = new T.win.ResizeObserver(() => remeasure(T));
  ro.observe(target);
  const mo = new T.win.MutationObserver(() => remeasure(T));
  mo.observe(target, { childList: true, subtree: true, characterData: true });
  T.watch = { ro, mo };
  // 换分页、关掉面板时容器只是被藏起来：隔一会儿看一眼，看不见了就收掉（不然工具条还浮在别的页面上）
  clearInterval(T.check);
  T.check = setInterval(() => {
    if (!T.s) return;
    if (!T.host.isConnected || !T.host.getClientRects().length || T.doc.visibilityState === 'hidden') clear(T);
    else if (!fresh(T)) clear(T, false);
  }, 600);
}
function unwatch(T) {
  if (T.watch) { T.watch.ro.disconnect(); T.watch.mo.disconnect(); T.watch = null; }
  clearInterval(T.check);
  T.check = 0;
}

// ── 选区的几个动作 ──
// 手指带着选区走（拖柄、长按后接着拖）：墨换成拖柄那支硬弹簧（落定时的 word 偏软还带回弹）
function updateInk(T) {
  const ms = measure(mkRange(T.s, T.e), T.layer.getBoundingClientRect());
  if (!T.ink || T.ink.exiting) T.ink = newInk(T, T.layer, T.zskin, 'handle', { ox: null, oy: null });
  T.ink.mode = 'handle';
  T.ink.set(ms);
  kick(T);
}

// collapse：编辑器里顺手把它的选区收成光标（选区是它自己先没的——打字替换掉、撤销——就不必）
function clear(T, collapse = true) {
  T.gen++;
  const ad = T.ad;
  T.ad = null;
  if (ad) try { ad.drop(collapse); } catch {}
  if (T.press) cancelPress(T);
  if (T.ink) { T.ink.exit(); T.ink = null; }
  const reduce = REDUCE();
  hideHandles(T.H, reduce);
  hideLoupe(T.L, reduce);
  grab(T.H, '', false);
  passHandles(T.H, false);
  if (active === T) { hideBar(); active = null; }
  T.s = T.e = T.w0 = null;
  T.phase = 'idle';
  T.drag = null;
  T.auto = 0;
  clearTimeout(T.scrollT);
  unwatch(T);
  kick(T);
}

function startCharge(T) {
  const p = T.press;
  if (!p || !p.word || REDUCE()) return;
  const el = p.word.s.n.parentElement;
  const z = zoneCtx(T, el);
  const lr = z.layer.getBoundingClientRect();
  p.charge = newInk(T, z.layer, z.skin, 'charge', { ox: p.x - lr.left, oy: p.y - lr.top, alphaT: 0.32 });
  p.charge.set(measure(mkRange(p.word.s, p.word.e), lr));
  kick(T);
}

function cancelPress(T) {
  const p = T.press;
  if (!p) return;
  clearTimeout(p.t1);
  clearTimeout(p.t2);
  if (p.charge) { p.charge.exit(); kick(T); }
  T.press = null;
}

// 落定：墨沉到足色并带一点回弹（换成双击那支欠阻尼弹簧），轻震一下，柄长出来
function commit(T) {
  const p = T.press;
  if (!p || !p.word || !alive(p.word.s) || !alive(p.word.e)) return;
  clearTimeout(p.t1);
  if (active && active !== T) clear(active);
  if (T.s) hideHandles(T.H, true);
  if (T.ink && T.ink !== p.charge) T.ink.exit();
  T.anchorKey = '';
  hideBar();
  hideLoupe(T.L, true);
  // 编辑器：先把这个词写进它的选区，再按它重画之后的 DOM 取回两个位置
  const ad = adOf(zoneOf(T, p.word.s.n.parentElement));
  let sel = p.word, w0 = p.word;
  if (ad) {
    const r = ad.select(p.word.s, p.word.e);
    if (!r) { cancelPress(T); return; }
    sel = r; w0 = { from: r.from, to: r.to };
  }
  if (T.ad && T.ad !== ad) try { T.ad.drop(true); } catch {}
  T.ad = ad;
  if (ad) ad.on();
  T.s = sel.s; T.e = sel.e; T.w0 = w0; T.side = 'e';
  const z = zoneCtx(T, T.s.n.parentElement);
  Object.assign(T, { host: z.host, layer: z.layer, zskin: z.skin, theme: z.theme, bg: z.bg });
  mountHandles(T.H, z.layer.parentNode, z.skin, z.theme);
  const lr = z.layer.getBoundingClientRect();
  if (p.charge && p.charge.svg === z.layer && !p.charge.exiting) {
    T.ink = p.charge; T.ink.mode = 'word'; T.ink.alphaT = null;
    if (ad) T.ink.set(measure(mkRange(T.s, T.e), lr));   // 编辑器写选区时可能重画了这一行（标记收起），按新版面再量一次
  } else {
    if (p.charge) p.charge.exit();
    T.ink = newInk(T, z.layer, z.skin, 'word', { ox: p.x - lr.left, oy: p.y - lr.top });
    T.ink.set(measure(mkRange(T.s, T.e), lr));
  }
  p.charge = null;
  T.phase = 'extend';
  passHandles(T.H, true);
  active = T;
  haptic('click');
  const g = T.gen;
  setTimeout(() => { if (T.gen === g && T.s) { showHandles(T.H, REDUCE()); kick(T); } }, 40);
  watch(T);
  kick(T);
}

// 落定后不松手接着拖：按词往外扩（落点就是指头，粒度粗，盖住也无妨）；跨过一个词轻点一下
function extendTo(T, x, y) {
  const pt = caretAt(T.doc, x, y);
  if (!inHost(T, pt)) return;
  const w = wordAt(T.doc, pt, x) || { s: pt, e: pt }, w0 = T.w0;
  if (T.ad) {
    const a = T.ad.posAt(w.s), b = T.ad.posAt(w.e), cur = T.ad.range();
    let from, to, sd;
    if (a >= w0.from) { from = w0.from; to = Math.max(b, w0.to); sd = 'e'; } else { from = a; to = w0.to; sd = 's'; }
    if (!cur || (cur.from === from && cur.to === to)) return;
    const r = sd === 'e' ? T.ad.setRange(from, to) : T.ad.setRange(to, from);
    if (!r) return;
    T.s = r.s; T.e = r.e; T.side = sd;
    haptic('tick');
    if (from !== w0.from || to !== w0.to) showLoupe(T.L, T.layer.parentNode, T.layer, T.bg, REDUCE());
    else hideLoupe(T.L, REDUCE());
    updateInk(T);
    return;
  }
  let s, e, side;
  if (cmp(w.s, w0.s) >= 0) { s = w0.s; e = cmp(w.e, w0.e) > 0 ? w.e : w0.e; side = 'e'; }
  else { s = w.s; e = w0.e; side = 's'; }
  if (cmp(s, T.s) === 0 && cmp(e, T.e) === 0) return;
  T.s = s; T.e = e; T.side = side;
  haptic('tick');
  if (cmp(s, w0.s) !== 0 || cmp(e, w0.e) !== 0) showLoupe(T.L, T.layer.parentNode, T.layer, T.bg, REDUCE());
  else hideLoupe(T.L, REDUCE());
  updateInk(T);
}

function startDrag(T, which, x, y, id) {
  const h = T.H[which], lr = T.layer.getBoundingClientRect();
  // 按下那一刻记住手指和杆的相对位置，之后按这个偏差算落点，不会一按就跳
  T.drag = { which, id, dx: lr.left + h.x - x, dy: lr.top + h.y + h.h / 2 - y };
  T.phase = 'drag';
  T.autoAcc = 0;
  grab(T.H, which, true);
  // 拖着的时候两枚柄都不接触摸：取字点就在被拖那枚柄的触摸范围里（它从行底往下伸出 36px），不放开的话
  // 取字取到的是柄自己，选区不动；要等手指拖出这一截才动，一动就跳过一两行。这一轮触摸已经认定了目标，放开不影响它
  passHandles(T.H, true);
  hideBar(true);
  showLoupe(T.L, T.layer.parentNode, T.layer, T.bg, REDUCE());
  kick(T);
}

// 拖柄：按字走；拖过另一头就换手；贴近滚动区上下边自动滚，越靠边越快（按进入深度的平方：刚碰到边时很慢，好停）
function dragTo(T, x, y) {
  const d = T.drag;
  if (!d) return;
  const hr = hostRect(T), top = hr.top + EDGE, bot = hr.bottom - EDGE;
  const k = y < top ? -Math.min(1, (top - y) / EDGE) : y > bot ? Math.min(1, (y - bot) / EDGE) : 0;
  T.auto = AUTO_MAX * k * Math.abs(k);
  const px = x + d.dx;
  let py = y + d.dy;
  // 换行的滞回：取字点还在被拖那一端所在行的上下各 LINE_SLACK 行高以内，就按这一行取字
  const ed = T.ink && T.ink.edges(), cur = ed && ed[d.which];
  if (cur && cur.h > 4) {
    const lt = T.layer.getBoundingClientRect().top + cur.y, slack = cur.h * LINE_SLACK;
    if (py > lt - slack && py < lt + cur.h + slack) py = Math.max(lt + 2, Math.min(lt + cur.h - 2, py));
  }
  const pt = caretAt(T.doc, px, py);
  if (!inHost(T, pt)) return;
  if (T.ad) {
    const cur = T.ad.range();
    if (!cur) return;
    const pos = T.ad.posAt(pt);
    let from = cur.from, to = cur.to, which = d.which;
    if (which === 'e') { if (pos > from) to = pos; else if (pos < from) { to = from; from = pos; which = 's'; } else return; }
    else if (pos < to) from = pos; else if (pos > to) { from = to; to = pos; which = 'e'; } else return;
    if (from === cur.from && to === cur.to) return;
    const r = which === 'e' ? T.ad.setRange(from, to) : T.ad.setRange(to, from);
    if (!r) return;
    swapHand(T, which);
    T.s = r.s; T.e = r.e;
    softTick();
    updateInk(T);
    return;
  }
  const fixed = d.which === 'e' ? T.s : T.e, c = cmp(pt, fixed);
  if (c === 0) return;
  let s = T.s, e = T.e;
  if (d.which === 'e') { if (c > 0) e = pt; else { s = pt; e = fixed; swapHand(T, 's'); } }
  else { if (c < 0) s = pt; else { s = fixed; e = pt; swapHand(T, 'e'); } }
  if (cmp(s, T.s) === 0 && cmp(e, T.e) === 0) return;
  T.s = s; T.e = e;
  softTick();
  updateInk(T);
}
function swapHand(T, to) {
  if (T.drag.which === to) return;
  T.drag.which = to;
  T.side = to;
  grab(T.H, to, true);
}
function stepAuto(T, dt) {
  if (!T.drag || !T.auto) return false;
  const sc = T.host === T.doc.body || T.host === T.doc.documentElement ? T.doc.scrollingElement : T.host;
  T.autoAcc += (T.auto * dt) / 1000;
  const step = Math.trunc(T.autoAcc);
  if (step) {
    const before = sc.scrollTop;
    sc.scrollTop += step;
    T.autoAcc -= step;
    if (sc.scrollTop !== before && T.finger) dragTo(T, T.finger.x, T.finger.y);
  }
  return true;
}
function endDrag(T) {
  grab(T.H, '', false);
  passHandles(T.H, false);
  T.drag = null;
  T.auto = 0;
  T.phase = 'sel';
  hideLoupe(T.L, REDUCE());
  placeBar(T, true);
}

// ── 工具条 ──
function placeBar(T, force) {
  if (!T.ink || !T.s) return;
  const bb = T.ink.bbox();
  if (!bb) return;
  const lr = T.layer.getBoundingClientRect(), off = frameOffset(T), hr = hostRect(T);
  const anchor = {
    l: lr.left + bb.l + off.x, r: lr.left + bb.r + off.x, t: lr.top + bb.t + off.y, b: lr.top + bb.b + off.y,
    vis: { l: hr.left + off.x, r: hr.right + off.x, t: hr.top + off.y, b: hr.bottom + off.y },
  };
  if (anchor.b < anchor.vis.t || anchor.t > anchor.vis.b) { hideBar(true); return; }   // 选区滚出可见区：先让开
  const key = [anchor.l, anchor.r, anchor.t, anchor.b].map(Math.round).join(',');
  if (!force && key === T.anchorKey && barOn()) return;
  T.anchorKey = key;
  showBar({ items: itemsFor(T), anchor, skin: T.zskin, theme: T.theme, font: A.fontOf(T.s.n.parentElement, T.zskin) });
}

// 选区里的字：跳过按钮之类不可选的；跨块时补换行
function textOf(r) {
  const anc = r.commonAncestorContainer;
  if (anc.nodeType === 3) return r.toString();
  const doc = anc.ownerDocument, view = doc.defaultView;
  const tw = doc.createTreeWalker(anc, NodeFilter.SHOW_TEXT);
  let n, out = '', lastBlock = null;
  while ((n = tw.nextNode())) {
    if (!n.parentElement || !r.intersectsNode(n)) continue;
    const cs = view.getComputedStyle(n.parentElement);
    if ((cs.userSelect || cs.webkitUserSelect) === 'none') continue;
    const s = n === r.startContainer ? r.startOffset : 0, e = n === r.endContainer ? r.endOffset : n.data.length;
    let blk = n.parentElement;
    while (blk && view.getComputedStyle(blk).display.startsWith('inline')) blk = blk.parentElement;
    if (lastBlock && blk !== lastBlock && out && !out.endsWith('\n')) out += '\n';
    out += n.data.slice(s, e);
    lastBlock = blk;
  }
  return out;
}

const canShare = () => !!(window.AndroidStore?.shareText || navigator.share);
function share(text) {
  try { if (window.AndroidStore?.shareText) { window.AndroidStore.shareText(text); return; } } catch {}
  navigator.share?.({ text }).catch(() => {});
}

// 复制之后：拓印浮起，胶囊收成一句确认，一秒后选区退场
function confirmed(T, label) {
  if (!REDUCE() && T.ink) T.ink.lift();
  confirmBar(label);
  const g = T.gen;
  setTimeout(() => { if (T.gen === g) clear(T); }, 1000);
}

function selectAll(T) {
  const z = zoneOf(T, T.s.n.parentElement), r = T.ad ? T.ad.all() : z && elRange(z);
  if (!r) return;
  const old = T.ink, obb = old && old.bbox();
  T.s = r.s; T.e = r.e; T.w0 = T.ad ? { from: r.from, to: r.to } : { s: r.s, e: r.e };
  // 在已有的那块墨上逐行漫开：同一行沿用它此刻的样子
  const ink = newInk(T, T.layer, T.zskin, 'all', { ox: null, oy: obb ? (obb.t + obb.b) / 2 : null, inherit: old ? old.lines : null });
  if (old) { old.g.remove(); T.inks.delete(old); }
  T.ink = ink;
  ink.set(measure(mkRange(T.s, T.e), T.layer.getBoundingClientRect()));
  kick(T);
  placeBar(T, true);
}

function itemsFor(T) {
  if (T.ad) return T.ad.items({ confirmed: (label) => confirmed(T, label), clear: () => clear(T), selectAll: () => selectAll(T) });
  const r = mkRange(T.s, T.e), text = textOf(r), el = T.s.n.parentElement, skin = T.zskin;
  const ctx = { el, skin, range: r, text };
  const out = [];
  const frag = r.cloneContents();
  const a = (frag.querySelector && frag.querySelector('a[href]')) || el.closest('a[href]');
  const href = a && /^https?:/i.test(a.getAttribute('href') || '') ? new URL(a.getAttribute('href'), el.baseURI).href : (text.match(URL_RE) || [])[0];
  const path = text.trim().replace(/^`|`$/g, '');
  const pre = el.closest('pre');
  if (href) out.push({ label: t('打开链接'), act: () => { A.openLink(href); clear(T); } });
  else if (A.canOpenPath(skin) && A.PATH_RE.test(path)) out.push({ label: t('在工作区打开'), act: () => { A.openPath(skin, path); clear(T); } });
  else if (pre && pre.contains(T.e.n)) out.push({ label: t('复制代码'), act: () => { A.writeText(A.codeText(pre)); confirmed(T, t('已复制代码')); } });
  out.push({ label: t('复制'), act: () => { A.writeText(text); confirmed(T, t('已复制 · {n} 字', { n: A.charCount(text) })); } });
  if (A.composerFor(T, el, skin)) out.push({ label: t('引用'), act: () => A.quote(T, ctx, text) });
  const z = zoneOf(T, el), whole = z && elRange(z);
  if (whole && !(cmp(T.s, whole.s) <= 0 && cmp(T.e, whole.e) >= 0)) out.push({ label: t('全选'), act: () => selectAll(T) });
  out.push({ label: t('搜索'), act: () => { A.search(T, text); clear(T); } });
  out.push({ label: t('复制为 Markdown'), act: () => { A.writeText(rangeToMd(r)); confirmed(T, t('已复制 Markdown')); } });
  if (canShare()) out.push({ label: t('分享'), act: () => { share(text); clear(T); } });
  return out;
}

// ── 事件 ──
const touchOf = (list, id) => { for (const tc of list || []) if (tc.identifier === id) return tc; return null; };
function onSelection(T, x, y) {
  if (!T.ink || !T.layer) return false;
  const lr = T.layer.getBoundingClientRect();
  return T.ink.contains(x - lr.left, y - lr.top);
}

function onStart(T, e) {
  if (barContains(e.target)) return;
  if (T.ad && T.ad.keep(e.target)) { cancelPress(T); return; }
  if (e.touches.length > 1) { cancelPress(T); if (T.drag) endDrag(T); return; }
  const tc = e.changedTouches[0], x = tc.clientX, y = tc.clientY;
  T.finger = { x, y };
  T.touchAt = performance.now();
  T.zoneTouch = false;
  if (T.s && !fresh(T)) clear(T, false);
  const hw = handleOf(e.target);
  if (hw && T.s) { cancelPress(T); startDrag(T, hw, x, y, tc.identifier); return; }
  const target = elOf(e.target);
  const z = takeoverOn() ? zoneOf(T, target) : null;
  if (z) ensureGuard(findHost(z));
  const pt = z ? caretAt(T.doc, x, y) : null;
  const word = pt && zoneOf(T, pt.n.parentElement) ? wordAt(T.doc, pt, x) : null;
  cancelPress(T);
  T.press = { x, y, id: tc.identifier, t0: performance.now(), word, onSel: !!(T.s && onSelection(T, x, y)), charge: null, t1: 0, t2: 0 };
  T.zoneTouch = !!word;
  T.zoneAd = !!adOf(z);
  if (word) {
    T.press.t1 = setTimeout(() => startCharge(T), CHARGE_MS);
    T.press.t2 = setTimeout(() => commit(T), LONG_MS);
  }
}

function onMove(T, e) {
  if (T.drag) {
    const tc = touchOf(e.changedTouches, T.drag.id);
    if (!tc) return;
    T.finger = { x: tc.clientX, y: tc.clientY };
    dragTo(T, tc.clientX, tc.clientY);
    kick(T);
    return;
  }
  const p = T.press;
  const tc = p && touchOf(e.changedTouches, p.id);
  if (!tc) return;
  T.finger = { x: tc.clientX, y: tc.clientY };
  if (T.phase === 'extend') { extendTo(T, tc.clientX, tc.clientY); kick(T); return; }
  if (Math.hypot(tc.clientX - p.x, tc.clientY - p.y) > SLOP) cancelPress(T);   // 是在滑动：墨收回去，页面照常滚
}

function onEnd(T, e) {
  if (T.drag) {
    if (touchOf(e.changedTouches, T.drag.id)) { endDrag(T); if (e.cancelable) e.preventDefault(); }
    return;
  }
  const p = T.press;
  if (!p || !touchOf(e.changedTouches, p.id)) return;
  if (T.phase === 'extend') {
    T.press = null;
    T.phase = 'sel';
    passHandles(T.H, false);
    hideLoupe(T.L, REDUCE());
    placeBar(T, true);
    if (e.cancelable) e.preventDefault();   // 长按松手不再派发点击（落在链接上也不跳转）
    return;
  }
  const tap = e.type === 'touchend' && performance.now() - p.t0 < LONG_MS;
  cancelPress(T);
  if (!tap || !T.s) return;
  if (p.onSel) {
    // 点选区本身：收起 / 叫回工具条
    if (barOn()) hideBar(); else placeBar(T, true);
    if (e.cancelable) e.preventDefault();
    return;
  }
  clear(T);   // 点别处：取消（这一下点击照常生效）
}

// 编辑器的选区或版面变了（打字、撤销、菜单命令、虚拟滚动重画）：有墨就按它的新状态重新量；选区没了墨跟着收
export function refreshTouchSelection(zone) {
  const T = zone && states.get(zone.ownerDocument);
  if (T && T.ad && T.ad === adOf(zone) && T.s) remeasure(T);
}
// 编辑器卸载：墨、柄、工具条一起收
export function dropTouchSelection(zone) {
  const T = zone && states.get(zone.ownerDocument);
  if (T && T.ad && T.ad === adOf(zone)) clear(T, false);
}

export function attachTouch(doc, opts = {}) {
  const T = stateFor(doc, opts);
  states.set(doc, T);
  const win = T.win;
  doc.addEventListener('touchstart', (e) => onStart(T, e), { passive: true, capture: true });
  doc.addEventListener('touchmove', (e) => onMove(T, e), { passive: true, capture: true });
  doc.addEventListener('touchend', (e) => onEnd(T, e), { passive: false, capture: true });
  doc.addEventListener('touchcancel', (e) => onEnd(T, e), { passive: false, capture: true });
  // 系统那一套让位：长按选词靠 contextmenu 没被拦才发生，接管的地方一律拦下（电脑端菜单、桌面壳菜单也就不出了）
  doc.addEventListener('contextmenu', (e) => {
    if (T.press?.word || T.phase === 'extend' || T.drag || handleOf(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // 长按时浏览器还会补一发 mousedown（当成右键按下：先聚焦，再弹菜单）。编辑器收到它会把光标挪到按下的位置，
  // 刚选好的词就没了。手指还按着的时候来的 mousedown 只能是这一发（点一下的那发在抬手之后），拦在编辑器前面
  doc.addEventListener('mousedown', (e) => {
    if (T.zoneAd && (T.press?.word || T.phase === 'extend')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  doc.addEventListener('selectstart', (e) => {
    if (!T.zoneTouch || !takeoverOn()) return;
    // 编辑器里只拦手指还按着的那一段（长按时浏览器自己要选词、带出系统选择柄）：点一下落光标也是一次 selectstart，
    // 它在抬手之后才来，拦了光标就挪不动
    if (T.zoneAd ? !!(T.press?.word || T.phase === 'extend') : performance.now() - T.touchAt < 1500) e.preventDefault();
  }, true);
  // 滑动时工具条先让开，停下 220ms 后回来
  doc.addEventListener('scroll', () => {
    if (!T.s || T.phase !== 'sel') return;
    hideBar(true);
    clearTimeout(T.scrollT);
    T.scrollT = setTimeout(() => { if (T.s && T.phase === 'sel') placeBar(T, true); }, 220);
  }, true);
  win.addEventListener('resize', () => { if (T.s) { remeasure(T); clearTimeout(T.scrollT); T.scrollT = setTimeout(() => { if (T.s && T.phase === 'sel') placeBar(T, true); }, 220); } });
  return T;
}
