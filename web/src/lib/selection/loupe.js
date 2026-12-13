// 触屏放大镜：拖柄、长按后接着拖时浮在指头上方。一枚 132×46 的胶囊，里面是 1.4 倍的正文，墨的边始终在正中，
// 那根杆也放大画在里面。墨的边自己挂着拖柄那支硬弹簧（engine 的 handle），镜里的字跟着它一格一格滑；
// 镜身也用硬弹簧追（以前 w38 偏软，拖快了镜子落在手指后面一截），换行时纵向滑过去。
//
// 做法是把选区所在的那条消息克隆一份放进胶囊里再放大，而不是截图：克隆放在同一个滚动容器里，
// 外面套一串它祖先的空壳，「.msg .answer table」这类靠祖先的样式照样命中，继承来的字号、行高、配色变量也原样传下来。
// 对齐不靠整条消息的左上角，而是在克隆里找到被拖那一端的同一个字、按它对齐：只对镜心旁边这一处，
// 克隆和原文哪里排得不一样（首块外边距、没加载出来的图）都不会一路累积到选区这里。
// 克隆里的墨用了混合模式：胶囊必须自成隔离组（touch.css 里 isolation），否则混合会把整片覆盖层变成隔离组，
// 同一层里的磨砂玻璃就采不到背后的页面。
const E_OUT = 'cubic-bezier(.165,.84,.44,1)';
const E_IN = 'cubic-bezier(.5,0,.85,.45)';
const W = 132, H = 46, M = 1.4;
const f2 = (n) => Math.round(n * 100) / 100;

function spring(x, v, t, w, z, h) {
  const a = -w * w * (x - t) - 2 * z * w * v;
  v += a * h;
  return [x + v * h, v];
}

export function createLoupe(doc) {
  const el = doc.createElement('div');
  el.className = 'sel-lp';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<div class="sel-lp-in"></div><svg class="sel-ink-layer sel-lp-ink"><path class="ink-fill"/></svg><div class="sel-lp-stem"></div>';
  return {
    el, inner: el.children[0], ink: el.children[1], path: el.children[1].firstChild, stem: el.children[2],
    on: false, src: null, clone: null, cw: 0, ac: null, af: null, first: null, x: 0, y: 0, vx: 0, vy: 0, placed: false,
  };
}

// 祖先空壳要盖掉的排版：只留它带给后代的样式（类名、属性、继承值、配色变量），自己不占地方、不动、不裁切
const SHELL = 'position:absolute;left:0;top:0;height:auto;margin:0;padding:0;border:0;display:block;box-sizing:content-box;'
  + 'transform:none;translate:none;scale:none;rotate:none;filter:none;backdrop-filter:none;opacity:1;overflow:visible;'
  + 'contain:none;content-visibility:visible;clip-path:none;mask:none;background:none;box-shadow:none;outline:none;'
  + 'animation:none;transition:none';
// 继承来的排版再照抄一份到克隆上兜底（祖先样式用了子选择器之类、空壳没命中时）。行高不在里面：
// 「1.75」这种不带单位的行高取到的计算值是 28px，抄过去后字号不同的后代（表格 14px）全按 28px 排，一行多出 3.5px
const INHERITED = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'letterSpacing', 'wordSpacing', 'color',
  'textAlign', 'whiteSpace', 'wordBreak', 'overflowWrap', 'lineBreak', 'fontFeatureSettings', 'fontVariationSettings', 'fontVariantNumeric',
  'fontKerning', 'textRendering', 'tabSize', 'direction', 'hyphens', 'textTransform'];
const HEAVY = 'iframe, video, audio, canvas, object, embed';

// 克隆选区所在的那条消息（root），套上 host（滚动容器）以下、root 以上那串祖先的空壳，挂进镜子
function mount(L, root, host) {
  const doc = root.ownerDocument, view = doc.defaultView;
  const cs = view.getComputedStyle(root);
  const c = root.cloneNode(true);
  // 媒体换成同尺寸的占位：不加载、不播放，排版和节点顺序都不变（端点要按节点顺序在克隆里找回同一个字）
  const heavy = root.querySelectorAll(HEAVY), heavyC = c.querySelectorAll(HEAVY);
  heavy.forEach((o, i) => {
    const k = heavyC[i];
    if (!k) return;
    const r = o.getBoundingClientRect(), s = view.getComputedStyle(o);
    const ph = doc.createElement('span');
    ph.style.cssText = `display:${s.display === 'inline' ? 'inline-block' : s.display};width:${r.width}px;height:${r.height}px;`
      + `vertical-align:${s.verticalAlign};margin:${s.marginTop} ${s.marginRight} ${s.marginBottom} ${s.marginLeft}`;
    k.replaceWith(ph);
  });
  c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  c.removeAttribute('id');
  c.querySelectorAll('[data-sel-composer]').forEach((n) => n.removeAttribute('data-sel-composer'));
  // 克隆的是编辑器内容根时：镜子里那份不能编辑、不算选字区
  for (const at of ['contenteditable', 'data-sel-touch', 'virtualkeyboardpolicy', 'tabindex', 'role']) c.removeAttribute(at);
  for (const p of INHERITED) c.style[p] = cs[p];
  const cw = root.getBoundingClientRect().width;
  c.style.cssText += `;position:absolute;left:0;top:0;margin:0;width:${cw}px;`;

  const chain = [];
  for (let e = root.parentElement; e && e !== host && e !== doc.body && e !== doc.documentElement; e = e.parentElement) chain.unshift(e);
  let top = c, cur = null;
  for (const a of chain) {
    const s = a.cloneNode(false);
    for (const at of ['id', 'hidden', 'inert', 'data-sel-composer']) s.removeAttribute(at);
    const as = view.getComputedStyle(a), r = a.getBoundingClientRect();
    // 宽度照原样（扣掉内边距与边框）：容器查询、百分比宽度都按它算
    const w = Math.max(0, r.width - parseFloat(as.paddingLeft) - parseFloat(as.paddingRight) - parseFloat(as.borderLeftWidth) - parseFloat(as.borderRightWidth));
    s.style.cssText += `;${SHELL};width:${w}px`;
    if (cur) cur.append(s); else top = s;
    cur = s;
  }
  if (cur) cur.append(c);
  L.inner.replaceChildren(top);
  // 空壳没把行高传对（祖先样式没命中）：退一步写定值，至少正文这一级对得上
  if (view.getComputedStyle(c).lineHeight !== cs.lineHeight) c.style.lineHeight = cs.lineHeight;
  Object.assign(L, { src: root, clone: c, cw, ac: null, af: null, first: null });
}

// 位置 (n, o) 旁边那个字的边：终点那一端看它前面那个字的右沿，起点看后面那个字的左沿（和墨的两条边一致）。纵向取字的中线
function charEdge(n, o, which) {
  const r = n.ownerDocument.createRange(), len = n.data.length;
  const tries = which === 'e' ? [[o - 1, 'right'], [o, 'left']] : [[o, 'left'], [o - 1, 'right']];
  for (const [i, side] of tries) {
    if (i < 0 || i >= len) continue;
    r.setStart(n, i);
    r.setEnd(n, i + 1);
    const rs = r.getClientRects(), rc = side === 'right' ? rs[rs.length - 1] : rs[0];
    if (rc && rc.height > 0) return { x: rc[side], y: rc.top + rc.height / 2 };
  }
  return null;
}

function pathOf(root, n) {
  const p = [];
  let x = n;
  while (x && x !== root) {
    const par = x.parentNode;
    if (!par) return null;
    p.push(Array.prototype.indexOf.call(par.childNodes, x));
    x = par;
  }
  return x === root ? p.reverse() : null;
}

function firstPos(root) {
  const tw = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = tw.nextNode())) { const i = n.data.search(/\S/); if (i >= 0) return { n, o: i }; }
  return null;
}

// 对齐用的锚：同一个字在原文里的视口坐标 P、在克隆里的本地坐标 C（未缩放）。C 只和克隆的排版有关，按位置缓存在 L[slot]；
// 被拖那一端找不到（节点对不上）时退回整条消息的第一个字（slot 'af'）
function anchor(L, pos, which, slot = 'ac') {
  if (!pos || !pos.n.isConnected || !L.clone) return null;
  const P = charEdge(pos.n, pos.o, which);
  if (!P) return null;
  const key = which + pos.o, hit = L[slot];
  if (!hit || hit.n !== pos.n || hit.key !== key) {
    let C = null;
    const p = pathOf(L.src, pos.n);
    let k = L.clone;
    if (p) for (const i of p) k = k && k.childNodes[i];
    if (p && k && k.nodeType === 3 && k.data === pos.n.data) {
      const b = charEdge(k, pos.o, which), cr = L.clone.getBoundingClientRect();
      if (b && cr.width > 0) { const s = L.cw / cr.width; C = { x: (b.x - cr.left) * s, y: (b.y - cr.top) * s }; }
    }
    L[slot] = { n: pos.n, key, C };
  }
  return L[slot].C ? { P, C: L[slot].C } : null;
}

export function showLoupe(L, parent, layer, bg, reduce) {
  if (L.el.parentNode !== parent) parent.append(L.el);
  for (const k of ['skin', 'theme', 'flat']) L.ink.dataset[k] = layer.dataset[k] || '';
  L.el.dataset.skin = layer.dataset.skin || '';
  L.el.dataset.theme = layer.dataset.theme || '';
  L.el.style.background = bg;
  L.src = null;
  if (L.on) return;
  L.on = true;
  L.placed = false;
  L.el.classList.add('on');
  L.el.getAnimations().forEach((a) => a.cancel());
  if (!reduce) L.el.animate([{ scale: '.55', opacity: 0 }, { scale: '1', opacity: 1 }], { duration: 180, easing: E_OUT, fill: 'both' });
}

export function hideLoupe(L, reduce) {
  if (!L.on) return;
  L.on = false;
  const drop = () => { L.inner.replaceChildren(); L.src = L.clone = L.ac = L.af = L.first = null; };
  if (reduce) { L.el.classList.remove('on'); drop(); return; }
  const cs = L.el.ownerDocument.defaultView.getComputedStyle(L.el);
  const from = { scale: cs.scale, opacity: cs.opacity };
  L.el.getAnimations().forEach((a) => a.cancel());
  L.el.animate([from, { scale: '.7', opacity: 0 }], { duration: 120, easing: E_IN, fill: 'forwards' }).finished.then(() => {
    if (!L.on) { L.el.classList.remove('on'); L.el.getAnimations().forEach((a) => a.cancel()); drop(); }
  }, () => {});
}

// 每帧：edge = 被拖的那条边（层坐标）；which = 哪一端；pos = 那一端的文本位置；finger = 手指的视口坐标；
// root = 那一端所在的消息；host = 滚动容器；vis = 滚动容器可见区（层坐标）
export function stepLoupe(L, { edge, which, pos, finger, root, host, layer, inks, dt, reduce, vis }) {
  if (!L.on) return false;
  const lr = layer.getBoundingClientRect();
  if (root && L.src !== root) mount(L, root, host);
  const fx = edge.x, fy = edge.y + edge.h / 2;
  const fingerY = finger ? finger.y - lr.top : edge.y;
  const tx = Math.max(vis.l + W / 2 + 6, Math.min(vis.r - W / 2 - 6, fx));
  const ty = Math.max(vis.t + 6, Math.min(edge.y, fingerY - 34) - 12 - H);
  if (!L.placed || reduce) { L.x = tx; L.y = ty; L.vx = L.vy = 0; L.placed = true; }
  else {
    for (let rem = dt; rem > 0; rem -= 4) {
      const s = Math.min(4, rem) / 1000;
      [L.x, L.vx] = spring(L.x, L.vx, tx, 80, 1, s);   // 横向：墨的边已经是顺的，这里只把跨行时的横跳抹圆
      [L.y, L.vy] = spring(L.y, L.vy, ty, 64, 1, s);   // 纵向：换行时滑过去
    }
  }
  L.el.style.transform = `translate(${f2(L.x - W / 2)}px, ${f2(L.y)}px)`;
  // 镜里的字：页面上 (fx, fy) 这一点对到镜心
  if (L.src) {
    const a = anchor(L, pos, which) || anchor(L, L.first || (L.first = firstPos(L.src)), 's', 'af');
    if (a) {
      const cx = a.C.x + (lr.left + fx - a.P.x), cy = a.C.y + (lr.top + fy - a.P.y);
      L.inner.style.transform = `translate(${f2(W / 2 - cx * M)}px, ${f2(H / 2 - cy * M)}px) scale(${M})`;
    }
  }
  L.ink.style.transform = `translate(${f2(W / 2 - fx * M)}px, ${f2(H / 2 - fy * M)}px) scale(${M})`;
  let d = '';
  let op = '1';
  for (const i of inks) { if (i.dead) continue; d += i.fill.getAttribute('d') || ''; if (!i.exiting) op = i.g.style.opacity || '1'; }
  L.path.setAttribute('d', d);
  L.path.style.opacity = op;
  L.stem.style.top = f2(H / 2 - (edge.h * M) / 2) + 'px';
  L.stem.style.height = f2(edge.h * M) + 'px';
  return Math.abs(L.x - tx) > 0.2 || Math.abs(L.y - ty) > 0.2;
}
