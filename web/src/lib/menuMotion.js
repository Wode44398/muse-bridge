// —— 菜单：长出来，收回去（全站弹出菜单共用的一套进退场、键盘与焦点）——
//
// 此前各个菜单各写各的：从中心放大、关的时候 {#if} 直接摘掉（瞬间消失）、关完焦点落到 body、
// 多数不认方向键。这里收成一套，组件只管自己的行长什么样：
//   · transition:menuPop —— 面板从触发它的按钮那一角长出来，走得比来得快；
//   · out:menuLeave      —— 只补退场（自带进场的对话框、四个分页共用的工具条菜单）；
//   · transition:scrimFade —— 对话框的遮罩：淡入 140、淡出 110；
//   · out:backdropOut    —— 点外面关闭用的全屏透明按钮：退场那一刻起不再拦点击；
//   · use:menuNav        —— Esc、方向键走条目、打开时的焦点、关闭后还焦点、点中的那一行先亮一下。
// 条目逐条跟上用 CSS（app.css 的 .mm-stagger），尺寸用 app.css 的 --mm-* 变量；本文件的时长与那边一一对应。

import { reduced, bezier } from './motion.js';

// —— 时长（ms），与 app.css 的 --mm-* 同值 ——
// 进场：不透明度 100 linear、位移加缩放 180 减速；退场 110 加速（走得比来得快）；换模型时等勾画完再走。
export const MENU_T = { inFade: 100, inMove: 180, out: 110, scrimIn: 140, check: 170, checkWait: 200 };
const EDGE = 14;   // 原点横向夹在面板内 14px 以内，别落在圆角上

// —— 曲线（Svelte 的 css 过渡只接受一个 easing 函数，样稿的两条曲线用 motion.js 的 bezier 求值）——
/** 进场（Anthropic 的收尾曲线：前段快、落得干净）与退场（加速走）——对应 app.css 的 --ea-mm-out / --ea-mm-in */
export const easeMenuOut = bezier(0.165, 0.84, 0.44, 1);
export const easeMenuIn = bezier(0.4, 0, 1, 1);
const linear = (t) => t;

// —— 纯函数 ——
/**
 * 面板的 transform-origin：对着触发按钮那一角。
 * a = 按钮的视口矩形（没有就 null），p = 面板的视口矩形（{ left, top, width, height }）。
 * 面板在按钮上方（往上开）→ 原点在面板下沿；否则在上沿。横向对准按钮中心，夹在面板内 14px 以内；
 * align = 'start' / 'end' 时直接贴左 / 右那一角（账户菜单：按钮比菜单还宽，对中心就成了从中间长）。
 * 回 { x, y }（px，相对面板左上角）和 up（往上开）。
 */
export function menuOrigin(a, p, align = 'center') {
  const w = Math.max(0, p.width || 0), h = Math.max(0, p.height || 0);
  const edge = Math.min(EDGE, w / 2);
  if (!a) return { x: Math.round(w / 2), y: 0, up: false };
  const up = p.top + h / 2 < a.top + (a.height || 0) / 2;
  let x = align === 'start' ? edge : align === 'end' ? w - edge : a.left + (a.width || 0) / 2 - p.left;
  x = Math.min(Math.max(x, edge), w - edge);
  return { x: Math.round(x), y: up ? Math.round(h) : 0, up };
}

/**
 * 方向键走位：i = 现在在第几项（不在任何一项上是 -1），n = 一共几项。回下一项的序号；这个键不管走位回 -1。
 * ↓ 从「哪都不在」进第一项、↑ 进最后一项，两头绕回；Home / End 去头尾。
 */
export function stepIndex(key, i, n) {
  if (!(n > 0)) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (key === 'ArrowDown') return i < 0 ? 0 : (i + 1) % n;
  if (key === 'ArrowUp') return i < 0 ? n - 1 : (i - 1 + n) % n;
  return -1;
}

// —— 输入方式：最近一次是键盘还是指针（判「用键盘打开的」、触屏上别把软键盘顶出来）——
let lastInput = 'pointer';
const coarse = () => { try { return matchMedia('(pointer: coarse)').matches; } catch { return false; } };
const finePointer = () => { try { return matchMedia('(hover: hover) and (pointer: fine)').matches; } catch { return true; } };
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) lastInput = 'kb'; }, true);
  window.addEventListener('pointerdown', () => { lastInput = 'pointer'; }, true);
}

// —— 开着的菜单：一个栈，键盘只给最上面那个 ——
const ctls = new WeakMap();   // 面板节点 → 控制块（过渡在退场开始时据此通知 action）
const stack = [];
const top = () => { for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].closing) return stack[i]; return null; };
let keyHooked = false;

// 能走到的条目：菜单行、行内按钮、搜索框；藏起来的不算
const NAV_SEL = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), [role^="menuitem"]:not([aria-disabled="true"])';
// 点中后会亮着等菜单走的行；不关菜单的行（进子视图、开关）标 data-mm-stay
const PICK_SEL = '[role^="menuitem"], [role="option"]';
const navItems = (node) => [...node.querySelectorAll(NAV_SEL)].filter((el) => !el.closest('[data-mm-skip]') && el.getClientRects().length > 0);
const editable = (el) => !!el && (el.isContentEditable || (el.matches && el.matches('input, textarea, select')));

function onKey(e) {
  const c = top();
  if (!c || e.isComposing || e.defaultPrevented) return;
  const o = c.opts;
  if (e.key === 'Escape') {
    if (o.esc === false || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    // 截在 window 捕获阶段：焦点多半还在输入框里，不截的话这下 Esc 会落到输入栏、被当成「停下任务」
    e.preventDefault(); e.stopPropagation();
    (o.onEscape || o.onClose)?.();
    return;
  }
  if (o.keys === false || e.altKey || e.ctrlKey || e.metaKey) return;
  const a = document.activeElement;
  const inside = !!a && c.node.contains(a);
  // 焦点在菜单外别处（比如还在输入框里打字）时不抢方向键；在菜单里、落空（body）或还在触发按钮上才接
  if (!inside && a && a !== document.body && a !== c.trigger) return;
  if (inside && editable(a) && (e.key === 'Home' || e.key === 'End')) return;   // 搜索框里 Home / End 是挪光标
  const items = navItems(c.node);
  const j = stepIndex(e.key, inside ? items.indexOf(a) : -1, items.length);
  if (j < 0) return;
  e.preventDefault(); e.stopPropagation();
  focusItem(items[j]);
}
function focusItem(el) {
  try { el.focus({ preventScroll: true }); } catch {}
  try { el.scrollIntoView({ block: 'nearest' }); } catch {}
}

/** 就近的输入框：从菜单往上找第一个装着输入框（contenteditable）的祖先——分屏 / 多输入栏时拿到的是同一格那一个。 */
function nearestComposerField(node) {
  for (let p = node.parentElement; p; p = p.parentElement) {
    const f = [...p.querySelectorAll('[data-sel-composer]')].find((x) => x.offsetParent !== null);
    if (f) return f;
  }
  return null;
}
const resolveEl = (v) => (typeof v === 'function' ? v() : v) || null;
function caretEndIfOutside(el) {
  try {
    const sel = getSelection();
    if (sel && sel.rangeCount && el.contains(sel.anchorNode)) return;   // 光标原来就在里面：留在原处
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    sel.removeAllRanges(); sel.addRange(r);
  } catch {}
}

function restoreFocus(c) {
  if (c.restored) return;
  c.restored = true;
  const o = c.opts;
  if (o.restore === null || o.restore === false) return;   // 调用方自己还（设置页的浮层层）
  const a = document.activeElement;
  // 只在焦点还在菜单里、落空、在遮罩或触发按钮上时还——人已经点进别的输入框就别抢回来
  const ours = !a || a === document.body || !a.isConnected || c.node.contains(a) || a.hasAttribute?.('data-mm-bd') || a === c.trigger;
  if (!ours) return;
  let to = c.restoreTo && c.restoreTo.isConnected ? c.restoreTo : null;
  if (!to && o.restore && o.restore !== 'composer') to = resolveEl(o.restore);
  if (!to) to = c.trigger;
  if (!to || !to.isConnected) return;
  // 触屏上用手点的：把焦点送进输入框会顶出软键盘，不还
  if (editable(to) && coarse() && lastInput !== 'kb') return;
  try { to.focus({ preventScroll: true }); } catch { return; }
  if (to.isContentEditable) caretEndIfOutside(to);
}

/**
 * use:menuNav={{ onClose, onEscape?, keys?, esc?, focus?, restore?, trigger? }}
 *   onClose    Esc 关菜单时调（onEscape 给了就调它：模型菜单在子视图里先退回上一层）
 *   keys       false = 方向键由组件自己管（权限模式菜单的数字键选档 / 调用方的浮层层）；默认 true
 *   esc        false = Esc 也由组件自己管；默认 true
 *   focus      false = 打开时不动焦点；默认：键盘打开的落在第一项，鼠标打开的落在面板上（方向键接得到），触屏不动
 *   restore    关闭后焦点还给谁：'composer' = 就近的输入框（关掉菜单接着打字、再按 Esc 还能停任务）；
 *              元素 / 返回元素的函数；null = 不还（调用方自己还）；不给 = 还给触发按钮
 *   trigger    触发按钮（元素或函数）；不给就取打开那一刻的焦点元素
 * 点中一行（role=menuitem* / option，没标 data-mm-stay）时给它挂 .mm-picked，菜单退场那 110ms 里一直亮着；
 * 运行时才加的类，组件 scoped CSS 里要写 :global(.mm-picked)。
 */
export function menuNav(node, opts = {}) {
  const act0 = document.activeElement;
  const c = {
    node, opts: opts || {}, closing: false, restored: false,
    trigger: resolveEl(opts?.trigger) || (act0 && act0 !== document.body && !node.contains(act0) ? act0 : null),
    restoreTo: opts?.restore === 'composer' ? nearestComposerField(node) : null,
    close() { if (c.closing) return; c.closing = true; restoreFocus(c); },
    reopen() { c.closing = false; c.restored = false; },
  };
  ctls.set(node, c);
  stack.push(c);
  if (!keyHooked && typeof window !== 'undefined') { keyHooked = true; window.addEventListener('keydown', onKey, true); }
  node.setAttribute('data-mm', '');

  // 打开时的焦点
  if (c.opts.focus !== false) {
    if (!node.hasAttribute('tabindex')) node.tabIndex = -1;
    const kb = lastInput === 'kb';
    if (kb) { const first = navItems(node)[0]; if (first) focusItem(first); else try { node.focus({ preventScroll: true }); } catch {} }
    else if (finePointer()) { try { node.focus({ preventScroll: true }); } catch {} }
  }

  // 点中的那一行先亮一下；下一次按下（还没关的菜单里再点别处）就熄掉
  const clearPicked = () => { if (!c.closing) node.querySelectorAll('.mm-picked').forEach((n) => n.classList.remove('mm-picked')); };
  const onClick = (e) => {
    const it = e.target?.closest?.(PICK_SEL);
    if (!it || !node.contains(it) || it.matches('[data-mm-stay], :disabled, [aria-disabled="true"]')) return;
    it.classList.add('mm-picked');
  };
  // 鼠标一动，键盘落下的那一格就让出来（不然悬停一格、键盘一格同时亮）
  const onMove = () => {
    const a = document.activeElement;
    if (a && a !== node && node.contains(a) && !editable(a)) try { node.focus({ preventScroll: true }); } catch {}
  };
  node.addEventListener('pointerdown', clearPicked, true);
  node.addEventListener('click', onClick);
  node.addEventListener('pointermove', onMove);

  return {
    update(o) { c.opts = o || {}; const t = resolveEl(o?.trigger); if (t) c.trigger = t; },
    destroy() {
      node.removeEventListener('pointerdown', clearPicked, true);
      node.removeEventListener('click', onClick);
      node.removeEventListener('pointermove', onMove);
      const i = stack.indexOf(c);
      if (i >= 0) stack.splice(i, 1);
      ctls.delete(node);
      // 没有退场过渡的（推理强度卡、浮层层里的）走到这里才算关：这时节点已摘掉，焦点落空，照样还
      restoreFocus(c);
    },
  };
}

// —— 过渡 ——
const origins = new WeakMap();   // 面板 → 进场时算好的原点（退场沿用，免得退场那一下按变了形的矩形重算）
function rectOf(v) {
  const x = resolveEl(v);
  if (!x) return null;
  if (typeof x.getBoundingClientRect === 'function') return x.getBoundingClientRect();
  return typeof x.left === 'number' ? { left: x.left, top: x.top, width: x.width ?? (x.right - x.left), height: x.height ?? (x.bottom - x.top) } : null;
}
function originOf(node, p, center) {
  const got = origins.get(node);
  if (got) return got;
  const anchor = rectOf(p.at) || rectOf(ctls.get(node)?.trigger) || (center ? null : rectOf(node.offsetParent));
  const pr = node.getBoundingClientRect();
  const o = anchor || !center ? menuOrigin(anchor, pr, p.align) : { x: Math.round(pr.width / 2), y: Math.round(pr.height / 2), up: false };
  origins.set(node, o);
  return o;
}
const pin = (o) => `transform-origin:${o.x}px ${o.y}px;`;

function popIn(o) {
  const dy = o.up ? 4 : -4;
  return {
    duration: MENU_T.inMove, easing: linear,
    css: (t) => {
      const k = easeMenuOut(t), op = Math.min(1, (t * MENU_T.inMove) / MENU_T.inFade);
      return `${pin(o)}opacity:${op.toFixed(3)};transform:translateY(${(dy * (1 - k)).toFixed(2)}px) scale(${(0.94 + 0.06 * k).toFixed(4)})`;
    },
  };
}
function popOut(o, scale = true) {
  return {
    duration: MENU_T.out, easing: easeMenuIn,
    css: (t) => `${pin(o)}opacity:${t.toFixed(3)};${scale ? `transform:scale(${(0.97 + 0.03 * t).toFixed(4)})` : ''}`,
  };
}
// 减少动态效果 / 不演：给 1ms 而不是 0——时长 0 的退场不生成关键帧，节点会原样多挂一会儿
const NONE = { duration: 1 };

/**
 * transition:menuPop={{ at?, align?, off? }} —— 菜单面板的进退场（双向：收到一半再点能接回去）。
 *   at     触发按钮：元素 / 视口矩形 / 返回它们的函数；不给就用 use:menuNav 记下的触发按钮，再没有就用定位父级
 *   align  'center'（默认，对准按钮中心）/ 'start' / 'end'
 *   off    true = 这一次不演（会话信息面板停靠形态）
 * 退场开始时通知同一节点上的 use:menuNav：从这一刻起不再接键盘，焦点马上还回去。
 */
export function menuPop(node, p = {}) {
  // 返回函数 = 让 Svelte 在知道方向之后再来要参数（双向过渡本身只告诉我们 'both'）
  return ({ direction }) => {
    const c = ctls.get(node);
    if (direction === 'out') c?.close(); else c?.reopen();
    if (p.off || reduced()) return NONE;
    const o = originOf(node, p, false);
    return direction === 'out' ? popOut(o) : popIn(o);
  };
}

/** out:menuLeave={{ at?, align?, scale? }} —— 只补退场（进场另有自己的动画）。没有 at 时从面板正中收。scale:false = 只淡出（全屏页）。 */
export function menuLeave(node, p = {}) {
  ctls.get(node)?.close();
  if (reduced()) return NONE;
  return popOut(originOf(node, p, !p.at), p.scale !== false);
}

/** transition:scrimFade —— 对话框遮罩：淡入 140、淡出 110（跟面板同一条退场曲线）。 */
export function scrimFade() {
  return ({ direction }) => {
    if (reduced()) return NONE;
    return direction === 'out'
      ? { duration: MENU_T.out, easing: easeMenuIn, css: (t) => `opacity:${t.toFixed(3)}` }
      : { duration: MENU_T.scrimIn, easing: linear, css: (t) => `opacity:${t.toFixed(3)}` };
  };
}

/**
 * out:backdropOut —— 点外面关闭的那颗全屏透明按钮。Svelte 退场期间会给带过渡的节点设 inert（不参与命中），
 * 遮罩没有过渡的话会原样挂到面板退场播完，那 110ms 里点别处没反应。1ms 就够：它是透明的，只要那个 inert。
 * 同时请给遮罩标 data-mm-bd：点遮罩关菜单时焦点落在它身上，还焦点时把它当成「菜单自己的」。
 */
export function backdropOut() { return NONE; }
