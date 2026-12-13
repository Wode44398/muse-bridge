// 工作空间 · 桌面版（FilesDesktop）工具栏的液态玻璃：工具栏上每一件玻璃都由「液态皮肤」画（lib/liquid/skin.js：
// 形状按距离场逐帧算，表面穿的是烘好的 32 高圆钮贴图——静止时和 .wg 贴图逐像素一样，一变形边缘高光就跟着轮廓走），
// 于是按钮能被按扁、搜索能被拉成一滴水、下拉菜单能从胶囊里倒出来，深色纯底上也看得见液面。
//   · 玻璃件：FdToolbar 给每件挂 lqPiece（'o' 圆钮 | 'cap' 胶囊 | 'search' | 'seg' 分段的轨道）；按下压扁（横 1.04、竖 0.9），松手回弹。
//   · 搜索：fdLiquidSearch.js；菜单：fdLiquidPour.js（只管物理与形状），这里负责摆放、绘制和与外壳的状态对接。
//   · 菜单本体是原来那块菜单玻璃（kit Medium：lib/liquid/glass.js 的 MorphGlass 实时磨砂折射 + 内阴影与边缘高光装饰 + 0/8/48 的投影），
//     停稳后和 MorphMenu 的菜单一模一样；皮肤只在液滴还小、颈子还连着的那一段画按钮的完整材质，之后只描一两像素的液面边，
//     随菜单长满交给菜单自己的装饰。非 Chromium 内核退回 CSS 毛玻璃。
//   · 没有 WebGL2（或上下文丢了）：skinOn 为假，工具栏照旧用 .wg 贴图，下拉照旧走 MorphMenu（fdMenus 按 canPour 分流）；搜索的物理两边一样。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { tick, untrack } from 'svelte';
import { Skin, sdRR } from '../../../lib/liquid/skin.js';
import { NAV32, nav32Tex } from '../../../lib/liquid/skinTex.js';
import { Spr, clamp } from '../../../lib/liquid/spr.js';
import { LIQUID, MorphGlass, cssShadow } from '../../../lib/liquid/glass.js';
import { KIT } from '../../../lib/liquid/kit.js';
import { createSearchFx, SEARCH_H } from './fdLiquidSearch.js';
import { createPour } from './fdLiquidPour.js';

const PRESS = { k: 900, z: .8 }, BACK = { k: 520, z: .5 };
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const MASK = 'linear-gradient(to right, #000 calc(100% - 14px), transparent)';
// 这枚元素此刻是不是被别人的变换动画带着（工具栏分档重排的 FLIP）：那时我们写的内联变换不生效，量到的框就是它看上去的样子
function flipping(el) {
  for (const a of el.getAnimations()) {
    if (a.playState === 'finished' || a.playState === 'idle') continue;
    if ('transitionProperty' in a) { if (a.transitionProperty === 'transform') return true; continue; }
    if (a.effect?.getKeyframes?.().some((k) => k.transform != null)) return true;
  }
  return false;
}
const moving = (el) => el.getAnimations().some((a) => a.playState === 'running');

export function createFdLiquid(P) {
  let skinOn = $state(false);      // 皮肤在画（CSS 贴图让位）
  let pouring = $state(false);     // 有菜单在倒 / 开着 / 回流（工具栏这几层抬高）
  let pourView = $state(null);     // { key, entries, live }：给模板画菜单内容
  let pourBlock = $state(false);   // 挡板接不接点按
  let searchOpen = $state(false), searchWide = $state(false);

  let skin = null, cv = null, glassEl = null, shadowEl = null, pourEl = null, morph = null, morphDark = null, shQ = '';
  const tex = { dark: null, light: null };
  let texDpr = 0, firstDraw = false, alive = true;
  const pieces = [];
  let gid = 1;
  const sr = createSearchFx();
  let pr = null, pending = null, blockUp = false;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => wake(60)) : null;

  // ———————————————— 玻璃件 ————————————————
  function lqPiece(node, kind) {
    const p = { el: node, kind, g: gid++, sx: new Spr(1, BACK.k, BACK.z, .0005), sy: new Spr(1, BACK.k, BACK.z, .0005),
      dx: new Spr(0, 520, .45), dy: new Spr(0, 520, .45), box: null, a: 1, lastT: '', applied: null, pressed: false };
    pieces.push(p);
    const down = (e) => {
      if (!skinOn || e.button > 0 || kind === 'seg' || (kind === 'search' && sr.open)) return;
      if (!e.target.closest?.('button:not(:disabled)')) return;
      press(p, true);
      if (node.hasAttribute('data-mm')) prepGlass();   // 菜单从这里倒出来：实时玻璃先建好，别压在展开那一帧
    };
    const up = () => press(p, false);
    node.addEventListener('pointerdown', down);
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(ev, up);
    ro?.observe(node);
    wake(80);
    return {
      update(k) { p.kind = k; wake(); },
      destroy() {
        const i = pieces.indexOf(p); if (i >= 0) pieces.splice(i, 1);
        node.removeEventListener('pointerdown', down);
        for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) node.removeEventListener(ev, up);
        ro?.unobserve(node);
        if (pr?.host === p) endPour(true);
        wake(80);
      },
    };
  }
  function press(p, on) {
    if (on) { p.sx.set(PRESS.k, PRESS.z).to(1.04); p.sy.set(PRESS.k, PRESS.z).to(.9); p.pressed = true; }
    else if (p.pressed) { p.pressed = false; p.sx.set(BACK.k, BACK.z).to(1); p.sy.set(BACK.k, BACK.z).to(1); }
    else return;
    wake();
  }
  const pieceOf = (el) => pieces.find((p) => p.el === el) || null;
  const searchPiece = () => pieces.find((p) => p.kind === 'search') || null;

  // 量各件的版面框（工具栏局部坐标）：取看上去的框，再把我们自己写上去的压扁 / 下沉退掉
  function measure() {
    const bar = P.barEl;
    if (!bar) return;
    const br = bar.getBoundingClientRect(), s = br.width / (bar.offsetWidth || 1) || 1;
    for (const p of pieces) {
      const r = p.el.getBoundingClientRect();
      let x = (r.left - br.left) / s, y = (r.top - br.top) / s, w = r.width / s, h = r.height / s;
      const ap = p.applied;
      if (ap && !flipping(p.el)) {
        const cx = x + w / 2 - ap.dx, cy = y + h / 2 - ap.dy;
        w /= ap.sx; h /= ap.sy; x = cx - w / 2; y = cy - h / 2;
      }
      p.box = { x, y, w, h };
      p.a = parseFloat(getComputedStyle(p.el).opacity) || 0;
    }
  }
  // 符号跟着各自那块玻璃动（只在皮肤画着时写：退回贴图时按压归 liquidPress 管）
  function applyTransforms() {
    for (const p of pieces) {
      const id = !skinOn || (Math.abs(p.sx.x - 1) < 1e-3 && Math.abs(p.sy.x - 1) < 1e-3 && Math.abs(p.dx.x) < .01 && Math.abs(p.dy.x) < .01);
      const t = id ? '' : `translate(${p.dx.x.toFixed(2)}px, ${p.dy.x.toFixed(2)}px) scale(${p.sx.x.toFixed(4)}, ${p.sy.x.toFixed(4)})`;
      p.applied = id ? null : { dx: p.dx.x, dy: p.dy.x, sx: p.sx.x, sy: p.sy.x };
      if (t !== p.lastT) { p.lastT = t; p.el.style.transform = t; }
    }
  }

  // ———————————————— 搜索 ————————————————
  // 展开宽度：主区宽的 26%（夹在 140–220）；再不超过路径条（或分档后的占位）让得出的地方，路径条最少留 40
  function searchTarget() {
    const base = Math.min(220, Math.max(140, (P.mainEl?.clientWidth || 800) * .26));
    const el = searchPiece()?.el, flex = el?.parentElement?.querySelector(':scope > .fd-crumbs, :scope > .fd-fill');
    if (!flex) return base;
    const room = el.offsetWidth + flex.offsetWidth - (flex.classList.contains('fd-crumbs') ? 40 : 0);
    return Math.max(SEARCH_H, Math.min(base, room));
  }
  function openSearch() {
    if (!sr.open) {
      sr.expand(searchTarget(), reduced());
      searchOpen = true; searchWide = true;
      const p = searchPiece(); if (p) press(p, false);
      wake();
    }
    try { P.searchEl?.focus({ preventScroll: true }); } catch {}
  }
  function closeSearch() {
    P.query = '';
    if (!sr.collapse(reduced())) return;
    searchOpen = false;
    try { P.searchEl?.blur(); } catch {}
    if (!document.activeElement || document.activeElement === document.body) try { P.rowsEl?.focus({ preventScroll: true }); } catch {}
    wake();
  }
  const onPop = () => { const p = searchPiece(); if (p && skinOn) { p.sx.set(700, .6).kick(.5); p.sy.set(700, .6).kick(.6); } };
  const sLast = {};
  const put = (el, k, v) => { if (el && sLast[k] !== v) { sLast[k] = v; el.style[k.split('.')[1]] = v; } };
  function placeSearch(busy) {
    const p = searchPiece();
    if (!p) return;
    put(p.el, 'el.width', (Math.round(sr.width * 10) / 10) + 'px');
    const lk = sr.look(), inp = P.searchEl, x = p.el.querySelector('.x');
    // 一律写数值：清空会落回样式表里收着时的 0，收起头一帧字就闪没了
    put(inp, 'in.opacity', lk.text.toFixed(3));
    put(inp, 'in.pointerEvents', sr.open ? 'auto' : 'none');
    put(inp, 'in.caretColor', lk.caret ? '' : 'transparent');
    put(inp, 'in.maskImage', busy ? MASK : '');
    put(inp, 'in.webkitMaskImage', busy ? MASK : '');
    put(x, 'x.transform', `scale(${lk.x.toFixed(4)})`);
    put(x, 'x.opacity', lk.xOpacity.toFixed(3));
    put(x, 'x.pointerEvents', lk.xHit ? 'auto' : 'none');
    const wide = sr.open || sr.width > SEARCH_H + .5;
    if (wide !== untrack(() => searchWide)) searchWide = wide;
  }

  // ———————————————— 菜单：从胶囊里倒出来 ————————————————
  const canPour = (anchor) => skinOn && !!pieceOf(anchor);
  function syncDrop(d) {
    const open = !!d?.open, pour = open && !!d.pour;
    if (pour) {
      if (pr?.drop === d || pending?.drop === d) return;
      if (pr && pr.key === d.key && pr.fx.phase === 'close') {   // 回流途中再点同一枚：原路掉头
        pr.drop = d; pr.fx.reopen();
        pourView = { key: d.key, entries: d.entries, live: true };
        pourBlock = true; wake();
        return;
      }
      if (pr) endPour(true);
      startPour(d);
      return;
    }
    if (pending && (!open || pending.drop !== d)) { pending = null; if (!pr) clearPour(); }
    if (pr && pr.fx.phase === 'open' && (!open || pr.drop !== d)) closePour();
  }
  function startPour(d) {
    const host = pieceOf(d.anchor);
    if (!host || !pourEl) return;
    pourEl.style.clipPath = 'inset(50%)';
    pourView = { key: d.key, entries: d.entries, live: true };
    pouring = true; pourBlock = true;
    const job = (pending = { drop: d });
    tick().then(() => {
      if (pending !== job) return;
      pending = null;
      if (!alive || !pourEl || !P.barEl) { clearPour(); return; }
      measure();
      const menu = pourEl.querySelector('.fd-menu'), h = menu?.offsetHeight || 200, w = d.w || 220;
      const bb = (d.btn || d.anchor).getBoundingClientRect(), br = P.barEl.getBoundingClientRect(), s = br.width / (P.barEl.offsetWidth || 1) || 1;
      const barW = P.barEl.clientWidth, mainH = P.mainEl?.clientHeight || 600;
      const fx = createPour({ host: host.box, btnX: (bb.left + bb.width / 2 - br.left) / s, w, h, barW, maxH: mainH - (host.box.y + host.box.h) - 20, reduce: reduced() });
      const rows = [...pourEl.querySelectorAll('.fd-mi, .fd-msep, .fd-mcap')].map((el) => ({ el, y: el.offsetTop + el.offsetHeight, base: parseFloat(getComputedStyle(el).opacity) || 1 }));
      // 第一项一打开就拿到焦点、亮着高亮：它不在上面那几行里，不跟着淡的话会先于内容露出一条灰底
      const hl = pourEl.querySelector('.fd-mhl');
      if (hl) rows.push({ el: hl, hl: true, y: 0, base: 1 });
      const Mr = fx.Mr;
      Object.assign(pourEl.style, { left: Mr.x + 'px', top: Mr.y + 'px', width: Mr.w + 'px', height: Mr.tall ? Mr.h + 'px' : '', overflowY: 'hidden' });
      pr = { key: d.key, drop: d, fx, host, rows, box: null, mk: '' };
      press(host, false);
      host.sy.kick(-.5);   // 液体往下一坠：胶囊先被拽长一点
      prepGlass();
      const bx = Math.floor(Mr.x - 24), by = Math.floor(fx.Cb - 24);
      pr.box = [bx, by, Math.ceil(Mr.x + Mr.w + 24) - bx, Math.ceil(Mr.y + Mr.h + 32) - by];
      if (glassEl) Object.assign(glassEl.style, { left: pr.box[0] + 'px', top: pr.box[1] + 'px', width: pr.box[2] + 'px', height: pr.box[3] + 'px', visibility: 'hidden' });
      wake();
    });
  }
  function closePour() {
    if (!pr || pr.fx.phase === 'close') return;
    pr.fx.close(reduced());
    if (pourView) pourView = { ...pourView, live: false };
    pourBlock = blockUp;
    wake();
  }
  function clearPour() {
    pourView = null; pouring = false; pourBlock = blockUp;
    if (glassEl) glassEl.style.visibility = 'hidden';
    if (shadowEl) shadowEl.style.visibility = 'hidden';
    morph?.placeDecor(0, 0, 1, 1, 0, null, 0);
    if (pourEl) Object.assign(pourEl.style, { visibility: '', clipPath: 'inset(50%)', pointerEvents: '' });
  }
  function endPour(silent) {
    if (!pr) return;
    const host = pr.host;
    for (const r of pr.rows) { r.el.style.opacity = ''; if (r.hl) r.el.style.transition = ''; else r.el.style.transform = ''; }
    pr = null;
    clearPour();
    if (!silent && host && skinOn) { host.sx.set(560, .42).kick(.9); host.sy.set(560, .42).kick(1.6); }   // 胶囊接住回流的那一下
    wake();
  }
  function stepPour(dt) {
    const fx = pr.fx;
    const busy = fx.step(dt, {
      onBreak: () => { const h = pr.host; h.dy.set(520, .45).kick(-55); h.sy.set(620, .45).kick(.7); },   // 断开：胶囊被反冲往上一弹
      sweep: (L, R, T) => {   // 液面从旁边按钮底下扫过：轻轻一沉
        for (const p of pieces) {
          if (p === pr.host || !p.box || p.swept === pr) continue;
          const c = p.box.x + p.box.w / 2;
          if (L < c && R > c && T < p.box.y + p.box.h + 14) { p.swept = pr; p.dy.set(420, .4).kick(38); }
        }
      },
    });
    if (fx.done) { endPour(false); return true; }
    return busy;
  }
  function placePour() {
    if (!pr || !pourEl) return;
    const v = pr.fx.view(), Mr = pr.fx.Mr;
    const top = Math.max(0, v.T - Mr.y), bot = Math.max(0, Mr.y + Mr.h - v.B), lf = Math.max(0, v.L - Mr.x), rt = Math.max(0, Mr.x + Mr.w - v.R);
    pourEl.style.clipPath = `inset(${top.toFixed(2)}px ${rt.toFixed(2)}px ${bot.toFixed(2)}px ${lf.toFixed(2)}px round ${v.r.toFixed(2)}px)`;
    for (const row of pr.rows) {
      const s = row.el.style;
      if (row.hl) {   // 高亮条的位置由 FdMenu 用 translateY 摆，只动它的不透明度
        const y = parseFloat(/translateY\(([-\d.]+)px/.exec(s.transform)?.[1] || '0') + row.el.offsetHeight;
        const a = pr.fx.rowAlpha(y, v);
        s.opacity = a >= .999 || !row.el.classList.contains('on') ? '' : a.toFixed(3);
        s.transition = a >= .999 ? '' : 'none';
        continue;
      }
      const a = pr.fx.rowAlpha(row.y, v);
      if (a >= .999) { s.opacity = ''; s.transform = ''; continue; }
      s.opacity = (a * row.base).toFixed(3);
      s.transform = `translateY(${((1 - a) * -5).toFixed(2)}px)`;
    }
    pourEl.style.visibility = 'visible';
    pourEl.style.pointerEvents = v.live ? 'auto' : 'none';
    if (Mr.tall) pourEl.style.overflowY = v.settled ? 'auto' : 'hidden';
    if (!glassEl) return;
    const body = { x: v.L, y: v.T, w: v.R - v.L, h: v.B - v.T, r: v.r }, cut = pr.fx.Cb - 1;
    const show = v.B > pr.fx.Cb + 2;
    glassEl.style.visibility = show ? 'visible' : 'hidden';
    // 菜单玻璃自己的装饰（内阴影、边缘高光）随菜单长满淡进来、收起一缩就淡出；投影按当前形状缩放（尺寸取整到 16、圆角到 4，免得逐帧重画）
    const near = clamp((Math.min(body.w / Mr.w, body.h / Mr.h) - .85) / .15, 0, 1);
    pr.decorA = near * near * (3 - 2 * near);
    morph?.placeDecor(body.x, body.y, body.w, body.h, body.r, null, show ? pr.decorA : 0);
    if (shadowEl) {
      const qw = Math.max(16, Math.ceil(body.w / 16) * 16), qh = Math.max(16, Math.ceil(body.h / 16) * 16), qr = Math.round(body.r / 4) * 4, q = qw + 'x' + qh + 'x' + qr, st = shadowEl.style;
      if (shQ !== q) { shQ = q; st.width = qw + 'px'; st.height = qh + 'px'; st.borderRadius = qr + 'px'; }
      st.left = body.x + 'px'; st.top = body.y + 'px';
      st.transform = `scale(${(body.w / qw).toFixed(5)}, ${(body.h / qh).toFixed(5)})`;
      st.opacity = (v.grown * v.grown).toFixed(3);
      st.visibility = show ? 'visible' : 'hidden';
    }
    if (morph) {
      const key = [v.T, v.B, v.L, v.R, v.r].map((n) => n.toFixed(2)).join();
      if (show && key !== pr.mk) { pr.mk = key; morph.frame(pr.box, (x, y) => Math.max(sdRR(x, y, body), cut - y), [(v.L + v.R) / 2, (v.T + v.B) / 2]); }
    } else {
      const [bx, by] = pr.box;
      glassEl.style.clipPath = `inset(${(v.T - by).toFixed(2)}px ${(bx + pr.box[2] - v.R).toFixed(2)}px ${(by + pr.box[3] - v.B).toFixed(2)}px ${(v.L - bx).toFixed(2)}px round ${v.r.toFixed(2)}px)`;
    }
  }
  // 实时玻璃（菜单本体里面）：头一次用、或换了明暗时建
  function prepGlass() {
    const dark = !!P.dark;
    const sh = KIT.medium(dark, 238, 300)[0].effects.find((e) => e.type === 'DROP_SHADOW' && e.blend === 'NORMAL');
    if (shadowEl && sh) shadowEl.style.boxShadow = cssShadow(sh);
    if (!LIQUID || !glassEl || !P.barEl) { glassEl?.classList.add('css'); return; }
    if (morph && morphDark === dark) return;
    morph?.destroy(); morph = null;
    try {
      const layers = KIT.medium(dark, 238, 300);
      morph = new MorphGlass({ layers, dark, fastDpr: .5 });
      morphDark = dark;
      // 装饰排在实时玻璃后面（叠在它上面）、挡板前面
      morph.mount(P.barEl, glassEl.nextSibling);
      for (const d of morph.decor) d.el.classList.add('fd-pour-decor');
      morph.placeDecor(0, 0, 1, 1, 0, null, 0);
      glassEl.style.backdropFilter = glassEl.style.webkitBackdropFilter = `url(#${morph.id})`;
      if (pr) pr.mk = '';
    } catch (e) { console.warn('[fdLiquid] MorphGlass', e); morph = null; glassEl.classList.add('css'); }
  }
  function pourBarrierDown(e) {
    if (e.button > 0) return;   // 右键交给 fdMenus 的 reMenu：收起并在落点重放
    blockUp = true; pourBlock = true;
    P.closeDrop();
  }
  const onWinUp = () => { if (blockUp) setTimeout(() => { blockUp = false; pourBlock = !!pr && pr.fx.phase === 'open'; }, 0); };

  // ———————————————— 皮肤：画布、贴图、帧循环 ————————————————
  function loadTex(dpr) {
    texDpr = dpr;
    for (const dk of [true, false]) {
      nav32Tex(dk, dpr).then((img) => { if (texDpr !== dpr) return; tex[dk ? 'dark' : 'light'] = img; wake(); }, () => {});
    }
  }
  let curImg = null;
  function draw() {
    if (!skin || !P.barEl) return;
    const dpr = devicePixelRatio || 1;
    if (dpr !== texDpr) loadTex(dpr);
    const img = tex[P.dark ? 'dark' : 'light'];
    if (!img) return;
    if (img !== curImg) { curImg = img; skin.setTexture(img, NAV32.css, NAV32.half); }
    skin.resize(P.barEl.clientWidth, Math.max(P.mainEl?.clientHeight || 0, P.barEl.clientHeight), dpr);
    const prims = [];
    for (const p of pieces) {
      const b = p.box;
      if (!b || p.a < .01 || b.w < 1 || b.h < 1) continue;
      if (p.kind === 'search') { sr.prims(b.x + b.w + p.dx.x, b.y + b.h / 2 + p.dy.x, { sx: p.sx.x, sy: p.sy.x, g: p.g, a: p.a }, prims); continue; }
      const w = b.w * p.sx.x, h = b.h * p.sy.x, cx = b.x + b.w / 2 + p.dx.x, cy = b.y + b.h / 2 + p.dy.x;
      prims.push({ x: cx - w / 2, y: cy - h / 2, w, h, r: h / 2, g: p.g, a: p.a });
    }
    // 菜单本体：液滴还小（短边 < 28）时是完整的按钮材质，长到 72 以上里面淡尽、只描 1.6px 的液面边；停稳时整层交给菜单自己的装饰
    let bodyFill = 1, bodyA = 1;
    if (pr) {
      pr.fx.prims(pr.host.g, prims);
      const v = pr.fx.view(), m = Math.min(v.R - v.L, v.B - v.T), t = clamp((m - 28) / 44, 0, 1);
      bodyFill = 1 - t * t * (3 - 2 * t);
      bodyA = 1 - (pr.decorA || 0);
    }
    skin.draw(prims, { bodyDepth: 1.6, bodyFill, bodyA });
    if (!firstDraw) { firstDraw = true; skinOn = true; }
  }
  let raf = 0, last = 0, holdUntil = 0;
  function wake(ms = 0) {
    if (ms) holdUntil = Math.max(holdUntil, performance.now() + ms);
    if (!raf && alive) { last = performance.now(); raf = requestAnimationFrame(loop); }
  }
  function loop(now) {
    raf = 0;
    if (!alive) return;
    const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000)); last = now;
    let busy = now < holdUntil;
    for (const p of pieces) {
      for (const s of [p.sx, p.sy, p.dx, p.dy]) { s.step(dt); if (!s.idle) busy = true; }
      if (p.pressed) busy = true;
    }
    if (sr.step(dt, onPop)) busy = true;
    placeSearch(busy);
    applyTransforms();
    measure();
    for (const p of pieces) if (moving(p.el)) { busy = true; break; }
    if (pr && stepPour(dt)) busy = true;
    placePour();
    draw();
    if (busy) raf = requestAnimationFrame(loop);
  }

  // 画布：FdToolbar 挂上来时建皮肤；没有 WebGL2 就一直走贴图
  function lqCanvas(node) {
    cv = node;
    const lost = (e) => { e.preventDefault(); skinOn = false; firstDraw = false; endPour(true); };
    const back = () => { try { skin?.init(); curImg = null; wake(); } catch (e) { console.warn('[fdLiquid] restore', e); } };
    try { skin = new Skin(node); } catch (e) { skin = null; console.warn('[fdLiquid] skin off:', e?.message || e); }
    node.addEventListener('webglcontextlost', lost);
    node.addEventListener('webglcontextrestored', back);
    loadTex(devicePixelRatio || 1);
    wake();
    return { destroy() { node.removeEventListener('webglcontextlost', lost); node.removeEventListener('webglcontextrestored', back); skin?.destroy(); skin = null; cv = null; skinOn = false; firstDraw = false; } };
  }
  function lqGlass(node) { glassEl = node; return { destroy() { glassEl = null; morph?.destroy(); morph = null; } }; }
  function lqShadow(node) { shadowEl = node; shQ = ''; return { destroy() { shadowEl = null; } }; }
  function lqPour(node) { pourEl = node; return { destroy() { pourEl = null; } }; }

  $effect(() => { const el = P.mainEl, bar = P.barEl; untrack(() => { if (el) ro?.observe(el); if (bar) ro?.observe(bar); wake(60); }); return () => { if (el) ro?.unobserve(el); if (bar) ro?.unobserve(bar); }; });
  $effect(() => { P.dark; untrack(() => { if (morph) prepGlass(); wake(); }); });
  $effect(() => { const d = P.drop; d?.open; d?.pour; untrack(() => syncDrop(d)); });
  $effect(() => {
    addEventListener('pointerup', onWinUp, true); addEventListener('pointercancel', onWinUp, true);
    return () => {
      alive = false; cancelAnimationFrame(raf); ro?.disconnect(); morph?.destroy(); morph = null;
      removeEventListener('pointerup', onWinUp, true); removeEventListener('pointercancel', onWinUp, true);
    };
  });

  return {
    get canPour() { return canPour; },
    get closeSearch() { return closeSearch; },
    get lqCanvas() { return lqCanvas; },
    get lqGlass() { return lqGlass; },
    get lqPiece() { return lqPiece; },
    get lqPour() { return lqPour; },
    get lqShadow() { return lqShadow; },
    get lqWake() { return wake; },
    get openSearch() { return openSearch; },
    get pourBarrierDown() { return pourBarrierDown; },
    get pourBlock() { return pourBlock; },
    get pourView() { return pourView; },
    get pouring() { return pouring; },
    get searchOpen() { return searchOpen; },
    get searchWide() { return searchWide; },
    get skinOn() { return skinOn; },
  };
}
