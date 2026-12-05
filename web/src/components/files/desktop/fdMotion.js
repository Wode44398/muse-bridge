// 工作空间 · 电脑版（FilesDesktop）的动效件：建立在两端共用的内核 lib/files/wsMotion.js 之上。
// 列表的增删 / 排序 / 筛选用「两段式 FLIP」：M.flip 要求改动是同步的一步（它自己拍旧位、改、量新位），
// 而这一页的列表是响应式的——排序、搜索、后台对账、文件夹大小陆续算出来，都会让行动起来，改动点收不拢。
// 所以拆成两段挂在外壳的两个 effect 上：$effect.pre 里拍旧位（DOM 还没变），$effect 里量新位起动画；算法与 M.flip 同一套。
import { M } from '../../../lib/files/wsMotion.js';

export const hitR = (r, c) => r.bottom > c.top && r.top < c.bottom && r.right > c.left && r.left < c.right;

/** 把一个已经离开文档的元素（或它的克隆）钉在它原来的位置当幽灵，交给调用方播退场 */
export function ghostIn(layer, el, r) {
  const b = layer.getBoundingClientRect();
  Object.assign(el.style, { position: 'absolute', left: r.left - b.left + 'px', top: r.top - b.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: 0, pointerEvents: 'none' });
  el.setAttribute('aria-hidden', 'true');
  layer.append(el);
  return el;
}

/**
 * 两段式列表 FLIP。
 *   els()    当前 DOM 里的项目元素（文档序 = 数据顺序）
 *   keyOf(el)「同一个东西」的键
 *   order()  当前数据顺序的键数组（拍旧位时记下每一项原来排第几：屏幕外的项不量矩形，只记先后）
 *   clip()   看得见的范围（视口矩形）；列表很长时只动落在里面的，屏幕外的直接到位
 *   find(key) 按键找元素（改名换了键的那一行要靠它找回新元素）
 * snapshot() 在 DOM 变之前调，play() 在 DOM 变之后调。上一次还没滑完又来一次：从当时看得见的位置接着滑，不回跳。
 * alias(newKey, oldKey)：这一次改动里，newKey 就是原来的 oldKey（改名）——按同一行滑过去，不当成一走一来。
 */
export function createListFlip({ els, keyOf, order, clip, find, spring = 'soft', onEnter, onExit }) {
  let prev = null, hold = 0;
  const alias = new Map(), running = new Set();

  function snapshot() {
    prev = null;
    if (hold || M.reduced) return;
    const c = clip();
    if (!c) return;
    const vis = new Map();
    let first = -1, last = -1, i = 0;
    for (const el of els()) {
      const r = el.getBoundingClientRect();
      if (r.bottom > c.top && r.top < c.bottom) { vis.set(keyOf(el), { el, r }); if (first < 0) first = i; last = i; }
      else if (first >= 0 && r.top >= c.bottom) break;
      i++;
    }
    const idx = new Map();
    order().forEach((k, j) => idx.set(k, j));
    prev = { vis, idx, first, last, clip: c };
  }

  function slide(el, b, a, opt) {
    const dx = b.left - a.left, dy = b.top - a.top;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return false;
    const an = M.play(el, [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { spring: opt || spring, fill: 'backwards' });
    if (an) { running.add(an); an.finished.then(() => running.delete(an), () => running.delete(an)); }
    return true;
  }

  function play(opt = {}) {
    const p = prev; prev = null;
    if (!p || hold) { alias.clear(); return null; }
    const c = clip() || p.clip;
    // 先把在途的掐掉（它们的视觉位置已经拍进旧位了），再量最终布局
    for (const a of running) { try { a.cancel(); } catch {} }
    running.clear();
    const res = { moved: [], entered: [], left: [] };
    const now = new Map();
    for (const el of els()) {
      const r = el.getBoundingClientRect();
      if (r.bottom > c.top && r.top < c.bottom) now.set(keyOf(el), { el, r });
      else if (now.size && r.top >= c.bottom) break;
    }
    const aliasedOld = new Set(alias.values());
    // 现在看得见的
    for (const [k, v] of now) {
      const k0 = alias.get(k) ?? k;
      const src = p.vis.get(k0);
      if (src) { if (slide(v.el, src.r, v.r, opt.spring)) res.moved.push(v.el); continue; }
      if (p.idx.has(k0)) {
        // 原来就在、只是在屏幕外：从它原来那一侧的屏幕外滑进来
        const from = p.idx.get(k0) < p.first ? c.top - v.r.height - 8 : c.bottom + 8;
        if (slide(v.el, { left: v.r.left, top: from }, v.r, opt.spring)) res.moved.push(v.el);
        continue;
      }
      res.entered.push(v.el);
    }
    // 原来看得见、现在不在视野里的：还在文档里就让它滑出去；不在了就是走掉了
    for (const [k, v] of p.vis) {
      if (now.has(k)) continue;
      let el = v.el;
      if (!el.isConnected) {
        if (!aliasedOld.has(k)) { res.left.push(v); continue; }
        const nk = [...alias].find(([, ok]) => ok === k)?.[0];
        if (now.has(nk)) continue;
        el = nk != null && find ? find(nk) : null;
        if (!el) continue;
      }
      if (slide(el, v.r, el.getBoundingClientRect(), opt.spring)) res.moved.push(el);
    }
    alias.clear();
    if (onEnter) res.entered.forEach((el, j) => onEnter(el, j, c));
    if (onExit) res.left.forEach((v, j) => onExit(v.el, v.r, j, c));
    return res;
  }

  return {
    snapshot, play,
    alias: (nk, ok) => { alias.set(nk, ok); },
    /** 整屏换内容（进出文件夹、换视图）那一段不做补位：按住，放开后的下一次改动才重新参与 */
    hold() { hold++; prev = null; },
    release() { hold = Math.max(0, hold - 1); },
    destroy() { for (const a of running) { try { a.cancel(); } catch {} } running.clear(); prev = null; },
  };
}

/** 把现在这一屏（看得见的那些项）克隆成幽灵退场：进文件夹往左退、后退往右退、换位置原地淡。tweak(clone, 原件) 可以先改克隆 */
export function leaveScreen(layer, els, clip, how, { duration = 110, tweak = null, max = 140 } = {}) {
  if (!layer || M.reduced) return;
  const lb = layer.getBoundingClientRect(), wrap = document.createElement('div');
  wrap.className = 'fd-leave';
  let n = 0;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.top >= clip.bottom) { if (n) break; continue; }
    if (r.bottom <= clip.top) continue;
    const g = el.cloneNode(true);
    g.removeAttribute('data-rel');
    Object.assign(g.style, { position: 'absolute', left: r.left - lb.left + 'px', top: r.top - lb.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: 0 });
    if (tweak) tweak(g, el);
    wrap.append(g);
    if (++n >= max) break;
  }
  if (!n) return;
  layer.append(wrap);
  const dx = how === 'in' ? -8 : how === 'out' ? 8 : 0;
  M.done(M.play(wrap, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${dx}px)` }], { duration, easing: M.EA.in })).then(() => wrap.remove());
}

/** 新的一屏到场：看得见的各项依次进来（进文件夹从右、后退从左、换位置从下面浮上来）；fade = 从骨架原地显影，不位移 */
export function arriveScreen(els, clip, how, { fade = false, skip = null } = {}) {
  if (M.reduced) return;
  const dx = how === 'in' ? 10 : how === 'out' ? -10 : 0, from = dx ? `translateX(${dx}px)` : 'translateY(5px)';
  let i = 0;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.top > clip.bottom) break;
    if (r.bottom <= clip.top) continue;
    if (el === skip) { i++; continue; }
    if (fade) M.play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: M.EA.out, fill: 'backwards' });
    else M.play(el, [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { duration: 160, easing: M.EA.out, delay: 40 + Math.min(i, 12) * 9, fill: 'backwards' });
    i++;
  }
}

/** 把常驻元素从它现在看得见的位置滑到 to（先写终值、再播一段不留填充的动画） */
export function slideTo(el, to, spring = [520, 40]) {
  const from = getComputedStyle(el).transform;
  el.getAnimations().forEach((a) => a.cancel());
  el.style.transform = to;
  if (from && from !== 'none') M.play(el, [{ transform: from }, { transform: to }], { spring, fill: 'none' });
}

/** 等这一帧的排版真正定下来再回调。刚插进来的图标格是 content-visibility: auto，同步量到的是占位尺寸
 *  （contain-intrinsic-size），首帧判定「看得见」以后才按真实内容排；rAF 里也还没判定，ResizeObserver 的首次回调在判定之后。
 *  页面藏在后台时不出帧，靠超时兜底。 */
export function afterLayout(el, cb, timeout = 200) {
  let done = false, t = 0;
  const ro = new ResizeObserver(() => go());
  function go() { if (done) return; done = true; ro.disconnect(); clearTimeout(t); cb(); }
  ro.observe(el);
  t = setTimeout(go, timeout);
}

/** 一段名字从矩形 a 飞到矩形 b：在最上层放一枚幽灵沿弹簧飞过去，真身（reveal）等它到了再露出来。路径条有裁剪，不能让真身自己飞 */
export function flyText(layer, text, a, b, { reveal = null, from = 400, to = 400, dx = 0 } = {}) {
  if (!layer || M.reduced) return;
  const g = document.createElement('span'), lr = layer.getBoundingClientRect();
  g.className = 'fd-fly'; g.textContent = text;
  Object.assign(g.style, { left: b.left - lr.left + 'px', top: b.top - lr.top + 'px', height: b.height + 'px' });
  layer.append(g);
  if (reveal) reveal.style.visibility = 'hidden';
  M.done(M.play(g, [{ transform: `translate(${a.left - b.left + dx}px, ${a.top + a.height / 2 - (b.top + b.height / 2)}px)`, fontWeight: from }, { transform: 'none', fontWeight: to }], { spring: 'fly' }))
    .then(() => { if (reveal) reveal.style.visibility = ''; g.remove(); });
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
/** 滚动数字（Svelte action）：只滚变了的那一位。<span use:roll={n}></span> */
export function roll(node, value) {
  const put = (v) => {
    const s = String(v), old = node.dataset.v;
    node.dataset.v = s; node.classList.add('ws-roll');
    if (old == null || old === s || M.reduced || !node.isConnected) { node.innerHTML = [...s].map((d) => `<span class="d"><span>${escHtml(d)}</span></span>`).join(''); return; }
    const up = parseFloat(s) >= parseFloat(old), L = Math.max(old.length, s.length), po = old.padStart(L, ' '), pn = s.padStart(L, ' ');
    node.innerHTML = '';
    for (let i = 0; i < L; i++) {
      const a = po[i], b = pn[i];
      if (a === ' ' && b === ' ') continue;
      const d = document.createElement('span');
      d.className = 'd'; d.innerHTML = `<span>${b === ' ' ? '' : escHtml(b)}</span>`;
      node.append(d);
      if (a === b) continue;
      const o = document.createElement('span');
      o.textContent = a === ' ' ? '' : a; o.style.cssText = 'position:absolute;left:0;top:0';
      d.append(o);
      M.play(d.firstChild, [{ transform: `translateY(${up ? .9 : -.9}em)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { spring: 'snap', fill: 'backwards' });
      M.done(M.play(o, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${up ? -.9 : .9}em)`, opacity: 0 }], { duration: 170, easing: M.EA.in })).then(() => o.remove());
    }
  };
  put(value);
  return { update: put };
}

/** 一段文字原地换掉（Svelte action）：旧的往上走、新的从下面来（表头「类型 ↔ 位置」、状态栏文案）。<span use:swapText={text}></span> */
export function swapText(node, text) {
  node.textContent = text ?? '';
  return {
    update(next) {
      const s = next ?? '';
      if (node.textContent === s) return;
      if (!node.isConnected || M.reduced) { node.textContent = s; return; }
      const old = node.cloneNode(true), r = node.getBoundingClientRect(), p = node.offsetParent || node.parentElement, pr = p.getBoundingClientRect();
      Object.assign(old.style, { position: 'absolute', left: r.left - pr.left + 'px', top: r.top - pr.top + 'px', width: r.width + 'px', margin: 0, pointerEvents: 'none' });
      p.append(old);
      node.textContent = s;
      M.done(M.play(old, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 130, easing: M.EA.in })).then(() => old.remove());
      M.play(node, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: M.EA.out, delay: 50, fill: 'backwards' });
    },
  };
}

/** 对话框 / 浮层的进出（Svelte transition）：进场带一点回弹，退场短、加速离开。<div in:pop out:popOut> */
const tableOf = (sp) => sp.easing.slice(7, -1).split(',').map(Number);
const easeOf = (tb) => (u) => { const x = Math.min(1, Math.max(0, u)) * (tb.length - 1), i = Math.floor(x); return i >= tb.length - 1 ? 1 : tb[i] + (tb[i + 1] - tb[i]) * (x - i); };
export function pop(node, { y = 8, s = .97 } = {}) {
  if (M.reduced) return { duration: 0 };
  const sp = M.spring(...M.SP.bloom);
  return {
    duration: sp.duration * M.scale, easing: easeOf(tableOf(sp)),
    css: (u) => `opacity:${Math.min(1, Math.max(0, u * 2.2)).toFixed(3)}; transform: translateY(${((1 - u) * y).toFixed(2)}px) scale(${(s + (1 - s) * u).toFixed(4)})`,
  };
}
export function popOut(node, { s = .97 } = {}) {
  if (M.reduced) return { duration: 0 };
  return { duration: 140 * M.scale, easing: (u) => u * u, css: (u) => `opacity:${u.toFixed(3)}; transform: scale(${(s + (1 - s) * u).toFixed(4)})` };
}
export function fade(node, { duration = 200 } = {}) {
  return { duration: M.reduced ? 0 : duration * M.scale, css: (u) => `opacity:${u.toFixed(3)}` };
}

/** 对话框换了里面的内容（分享 → 链接已创建、发给 AI 的各级、属性晚到）：盒子从旧大小长到新大小、内容淡进来，不是一下子换成另一个尺寸。
 *  量的是排版尺寸（不受进场缩放影响）；只动 transform / opacity。 */
export function boxFlip(node) {
  let w = 0, h = 0;
  const ro = new ResizeObserver(() => {
    const nw = node.offsetWidth, nh = node.offsetHeight;
    if (w && h && nw && nh && !M.reduced && (Math.abs(nw - w) > 1 || Math.abs(nh - h) > 1)) {
      M.play(node, [{ transform: `scale(${(w / nw).toFixed(4)}, ${(h / nh).toFixed(4)})` }, { transform: 'none' }], { spring: 'snap', fill: 'backwards' });
      M.play(node.firstElementChild, [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1 }], { duration: 220, easing: M.EA.out, fill: 'backwards' });
    }
    w = nw; h = nh;
  });
  ro.observe(node);
  return { destroy() { ro.disconnect(); } };
}
