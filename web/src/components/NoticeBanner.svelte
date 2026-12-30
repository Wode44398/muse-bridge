<script>
  // 会话消息通知的前台横幅（lib/notices.svelte.js 的渲染层）。
  // 一滴从最近的屏幕边挤出来（手机顶边、电脑右边），落到位摊开成卡；收走时缩回一滴、从原路回去。没有整卡的缩放和淡入淡出。
  //   · 玻璃是 notice/slab.js，身体是 notice/blob.js；这里只管「谁该在哪、什么时候去、手怎么拖」。
  //   · 一个循环推全部：玻璃、字、图标同一帧写。样式上不给 transform / opacity 挂 CSS 过渡。
  //   · 图标外圈那道环同时是停留时间，走完就收走；鼠标停在上面、按着、展开时停住。
  import './ios27/ink.css';
  import './collab/tokens.css';
  import { untrack, onDestroy } from 'svelte';
  import { banners, dismissBanner, openBanner } from '../lib/notices.svelte.js';
  import { Spring, clamp, lerp, span, reduced } from '../lib/palette/drive.js';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import { env, meter } from './notice/env.svelte.js';
  import { materialOf } from './notice/material.js';
  import { slab, cropTo } from './notice/slab.js';
  import { blob, loop, spring } from './notice/blob.js';
  import { rehearseSlab } from './notice/rehearse.js';
  import { warmHold } from '../lib/liquid/warm.js';
  import AgentGlyph from './notice/AgentGlyph.svelte';

  const DROP = 50, R = 28, ICON = 40, HCAP = 96, H0 = 86, GAP = 10, ICON_X = 14, TEXT_X = 66;
  const STAY = 5500;
  // 落地摊开、往上甩后顶替的那一段整体快一倍：落下来是一口气弹开，不是慢慢铺开
  const FAST = 2;

  const mqPhone = matchMedia('(max-width: 759px)'), mqHover = matchMedia('(hover: hover) and (pointer: fine)');
  let phone = $state(mqPhone.matches), canHover = $state(mqHover.matches), vw = $state(innerWidth);
  $effect(() => {
    const on = () => { phone = mqPhone.matches; canHover = mqHover.matches; };
    mqPhone.addEventListener('change', on); mqHover.addEventListener('change', on);
    return () => { mqPhone.removeEventListener('change', on); mqHover.removeEventListener('change', on); };
  });
  const W = $derived(phone ? clamp(vw - 20, 260, 430) : 372);
  const dark = $derived(env.dark);
  // 「收起 / 全部清除」两颗小键：字少、块小，用同一份底色加磨砂就够
  const chip = $derived.by(() => { const m = materialOf(dark); return { bg: `rgba(${m.base.join(',')},${env.native ? (dark ? 0.92 : 1) : dark ? 0.86 : 0.88})`, bf: env.native ? 'none' : `blur(${m.blur}px) ${m.tone}` }; });

  let slots = $state([]);          // [{ key, item, layers: [{ rev, item }], out }]
  let expanded = $state(false);
  let hovered = false, held = null, hoverT = 0, pace = 1, wrap = $state.raw(null), barEl = $state.raw(null);
  const bodies = new Map(), refs = new Map();
  const bar = spring(0, 300, 0.9, 0.002);
  const live = () => slots.filter((s) => !s.out);
  // 摆位只算已经落地的：新的一滴还在半空时，旧卡原地不动，砸到了才让位
  const landed = () => live().filter((s) => bodies.get(s.key)?.phase !== 'in');
  const liveN = $derived(slots.filter((s) => !s.out).length), frontKey = $derived(slots.find((s) => !s.out)?.key);

  const topRoom = () => (wrap ? wrap.getBoundingClientRect().top : 56);
  const leftRoom = () => (wrap ? wrap.getBoundingClientRect().left : 10);
  const rightRoom = () => innerWidth - leftRoom() - W;

  function makeBody(rev) {
    const b = blob({ show: spring(1, 260, 1), dim: spring(0, 200, 1, 0.002), lift: spring(1, 200, 1), ring: spring(0, 90, 1), hov: spring(0, 420, 1) });
    return Object.assign(b, { lays: new Map([[rev, spring(0, 120, 1)]]), cur: rev, h: H0, phase: 'in', fresh: true, ready: false, rem: STAY, t0: 0, timer: 0, anim: null });
  }

  /** 停稳时第 i 张在哪 */
  function place(b, i) {
    const L = landed();
    if (expanded || i === 0) {
      let y = 0;
      if (expanded) for (let k = 0; k < i; k++) y += (bodies.get(L[k].key)?.h || H0) + GAP;
      return { l: 0, r: W, t: y, b: y + b.h };
    }
    const h0 = bodies.get(L[0]?.key)?.h || H0, inset = W * (i === 1 ? 0.036 : 0.075), low = h0 + (i === 1 ? 9 : 16.5);
    return { l: inset, r: W - inset, t: low - 54, b: low };
  }
  function settle(k = 250, z = 0.8, stagger = 0) {
    landed().forEach((s, i) => {
      const b = bodies.get(s.key); if (!b || held?.key === s.key) return;
      const f = () => {
        const front = expanded || i === 0;
        b.go(place(b, i), k, z);
        // 退到后面时字收多快：深色玻璃是透的，慢了会从前一张里透出重影
        b.show.set(front ? 130 : dark ? 620 : 210, 1); b.show.to = front ? 1 : 0;
        b.dim.to = front ? 0 : i; b.lift.to = front ? 1 : 0.55;
      };
      if (stagger && i) b.after(stagger * i, f); else f();
    });
    const on = expanded && live().length > 1;
    bar.set(on ? 200 : 520, on ? 0.86 : 1); bar.to = on ? 1 : 0;
    run.wake(); clocks();
  }

  function enter(b) {
    const c = b.h / 2;
    const land = (l, r) => { pace = FAST; b.phase = 'rest'; settle(); b.go({ l: 0 }, ...l); b.go({ r: W }, ...r); b.go({ t: 0, b: b.h }, 270, 0.66); bump(b); };
    if (phone) {
      const y0 = -topRoom() - DROP - 6, x0 = W / 2 - DROP / 2;
      b.snap({ l: x0, r: x0 + DROP, t: y0, b: y0 + DROP });
      b.go({ t: c - DROP / 2 }, 300, 0.86); b.go({ b: c + DROP / 2 }, 430, 0.8);      // 下沿走在前面：落的时候被拉长
      b.after(0.125, () => land([190, 0.74], [190, 0.74])); b.after(0.27, () => reveal(b));
    } else {
      const x0 = W + rightRoom() + 6;
      b.snap({ l: x0, r: x0 + DROP, t: c - DROP / 2, b: c + DROP / 2 });
      b.go({ l: 0 }, 150, 0.8); b.go({ r: W }, 210, 0.82);                            // 左沿领头、右沿跟着
      b.after(0.13, () => land([150, 0.8], [210, 0.82])); b.after(0.23, () => reveal(b));
    }
  }
  function reveal(b) {
    const s = b.lays.get(b.cur); if (s) { s.set(120, 1); s.to = 1; }
    b.ring.set(60, 1); b.ring.to = 1;
    const rev = b.cur;
    b.after(0.5, () => { if (b.cur === rev) { b.ready = true; clocks(); } });
  }
  // 落下来的那一下，底下的卡跟着颤
  function bump(b) { for (const s of live()) { const o = bodies.get(s.key); if (o && o !== b && o.phase === 'rest') o.kick({ e: -120, b: 70 }); } }

  function leave(key, how = 'home', v = 0) {
    const s = slots.find((x) => x.key === key), b = bodies.get(key);
    if (!s || !b || s.out) return;
    const behind = !expanded && landed().indexOf(s) > 0;
    if (held?.key === key) { held = null; b.j.release(); }      // 按着的时候被外部收走：手松开与否都不再算它的
    s.out = true; b.phase = 'out'; b.q = []; stopClock(b); b.hov.to = 0; b.settleDrag();
    const h = b.b.x - b.t.x, up = -topRoom() - 40;
    if (reduced() || b.fresh) { drop(key); }
    else if (behind) {                                // 塞在后面的：缩进前一张底下，不往前跑
      b.under = true;
      b.go({ t: 8, b: 40 }, 260, 1); b.after(0.24, () => drop(key));
    } else if (how === 'left' || how === 'right') {   // 横着甩出去：保持原样，带着手的速度走
      const d = how === 'left' ? -1 : 1, x = d < 0 ? -W - leftRoom() - 60 : W + rightRoom() + 60;
      b.go({ l: x, r: x + W }, 90, 1); b.l.v = b.r.v = d * Math.max(1100, Math.abs(v));
    } else if (how === 'up') {                        // 往上甩：上沿先走，边走边收窄
      b.go({ t: up - h, b: up }, 130, 1); b.t.v = Math.min(-1000, v * 1.1); b.b.v = Math.min(-820, v);
      b.go({ l: b.l.x + 26, r: b.r.x - 26 }, 160, 1);
    } else {
      const c = b.t.x + h / 2, half = { t: c - DROP / 2, b: c + DROP / 2 };
      for (const q of b.lays.values()) { q.set(2400, 1); q.to = 0; }
      if (phone) {
        b.after(0.05, () => { b.go({ l: W / 2 - DROP / 2, r: W / 2 + DROP / 2, ...half }, 420, 0.95); });
        b.after(0.17, () => { b.go({ t: up - DROP - 60 }, 210, 1); b.go({ b: up - 60 }, 150, 1); b.t.v = -500; });
      } else {
        const x = W + rightRoom() + 40;
        b.after(0.05, () => { b.go(half, 380, 0.95); b.go({ r: x + DROP }, 200, 1); b.go({ l: x }, 150, 1); });
      }
    }
    setTimeout(() => drop(key), 1400);                // 标签页在后台时 rAF 不走：兜底清掉
    if (live().length < 2) expanded = false;
    // 往上甩时后一张等它走开再顶上来：贴得太紧，两张之间的缝会一闪而过
    const next = how === 'up' && bodies.get(landed()[0]?.key);
    if (next) { next.after(0.08, () => { pace = FAST; settle(210, 0.78); }); run.wake(); } else settle(210, 0.78);
  }
  function drop(key) {
    const b = bodies.get(key); if (b?.phase !== 'out') return;
    stopClock(b); bodies.delete(key);
    slots = slots.filter((s) => s.key !== key);
    if (!slots.length) hovered = false;      // 整块移除时浏览器不一定补发 mouseleave
  }
  function dismiss(key, how, v) { leave(key, how, v); dismissBanner(key); }
  function open(s) { leave(s.key); openBanner(s.item); }

  $effect(() => {
    const list = banners.list;
    untrack(() => {
      const keys = new Set(list.map((x) => x.key)), next = [];
      for (const it of list) {
        const s = slots.find((x) => x.key === it.key && !x.out);
        if (!s) {
          bodies.set(it.key, makeBody(it.rev));
          next.push({ key: it.key, item: it, layers: [{ rev: it.rev, item: it }], out: false });
          continue;
        }
        const b = bodies.get(it.key);
        if (b.cur !== it.rev) {               // 同一个会话的下一条：卡不动，字换掉，环重新画，整张颤一下
          for (const q of b.lays.values()) { q.set(1500, 1); q.to = 0; }
          b.lays.set(it.rev, spring(0, 150, 1)); b.cur = it.rev;
          s.layers = [...s.layers, { rev: it.rev, item: it }]; s.item = it;
          stopClock(b); b.rem = STAY; b.ready = false; b.ring.snap(0);
          if (b.phase === 'rest') { b.kick({ e: -190, l: 70, r: 70 }); b.after(0.11, () => reveal(b)); }
        }
        next.push(s);
      }
      const gone = slots.filter((s) => !s.out && !keys.has(s.key));
      slots = [...next, ...slots.filter((s) => s.out || gone.includes(s))];
      for (const s of gone) leave(s.key);
      if (slots.length) settle();
    });
  });
  // 转屏、开合折叠屏、换明暗、原生壁纸接管或交还：玻璃按新的来，卡回到各自的位置
  $effect(() => {
    void W; void vw; void env.dark; void env.native; void env.still;
    untrack(() => {
      if (!refs.size) return;
      for (const [key, n] of refs) { n.g.fit(W, HCAP, R, H0); n.g.look(env); measure(key); }
      settle(); render();
    });
  });

  // 头一张卡的一次性开销提前付掉；排练的位置和卡真正露面的地方一致
  $effect(() => {
    void env.dark; void env.native; void env.still;
    const at = phone ? { left: `calc(50% - ${W / 2}px)`, top: 'calc(var(--sat, 0px) + 10px)' } : { left: `calc(100% - ${W + 18}px)`, top: '56px' };
    return untrack(() => rehearseSlab('card', () => [W, HCAP, R, H0], at));
  });

  // 真的卡在屏上时不排练：两块玻璃叠着算，正好卡在人看着的时候
  const showing = $derived(slots.length > 0);
  $effect(() => { if (showing) return warmHold(); });

  // —— 停留时间 ——
  // 环每 50 毫秒走一格：逐帧重画会让底下的背景滤镜跟着一直重算
  function stopClock(b) { clearTimeout(b.timer); b.timer = 0; b.anim?.cancel(); b.anim = null; }
  function clocks() {
    live().forEach((s, i) => {
      const b = bodies.get(s.key); if (!b) return;
      const on = i === 0 && b.ready && !hovered && !expanded && !held;
      if (on && !b.timer) {
        b.t0 = performance.now(); b.timer = setTimeout(() => { b.timer = 0; dismiss(s.key); }, b.rem);
        b.anim ||= refs.get(s.key)?.arc?.animate([{ strokeDashoffset: 0 }, { strokeDashoffset: 100 }], { duration: STAY, fill: 'forwards', easing: 'steps(110)' });
        if (b.anim) { b.anim.currentTime = STAY - b.rem; b.anim.play(); }
      } else if (!on && b.timer) {
        clearTimeout(b.timer); b.timer = 0; b.rem = Math.max(900, b.rem - (performance.now() - b.t0)); b.anim?.pause();
      }
    });
  }

  // —— 循环 ——
  const run = loop((real) => {
    meter(real);
    const dt = real * pace;
    bar.step(dt);
    let busy = !bar.idle;
    for (const s of [...slots]) {
      const b = bodies.get(s.key); if (!b || b.fresh) continue;
      // 摊开与离场时跑得快，惯性减半，形状才不会歪
      if (b.step(dt, b.age < 0.36 || b.phase === 'out' ? 0.5 : 1, [...b.lays.values()]) || held?.key === s.key) busy = true;
      if (b.phase === 'out') {
        busy = true;
        const q = b.rect();
        if (q.b < -topRoom() - 8 || q.l > W + rightRoom() + 8 || q.r < -leftRoom() - 8) drop(s.key);
      } else if (s.layers.length > 1) {     // 换掉的旧字淡完就摘
        const keep = s.layers.filter((y) => y.rev === b.cur || !b.lays.get(y.rev)?.idle);
        if (keep.length !== s.layers.length) { for (const y of s.layers) if (!keep.includes(y)) b.lays.delete(y.rev); s.layers = keep; }
      }
    }
    render();
    if (!busy) pace = 1;
    return busy;
  });

  function render() {
    const L = live(), front = landed()[0], under = expanded ? null : landed()[1];
    const tuck = under ? clamp(bodies.get(under.key)?.dim.x ?? 0) : 0;      // 后面塞着卡时，前一张的影子收一半：全落在那条露出来的边上会把它压灰
    const box = env.native && wrap ? wrap.getBoundingClientRect() : null, origin = box && { x: box.left, y: box.top };
    for (const s of slots) {
      const b = bodies.get(s.key), n = refs.get(s.key); if (!b || !n || b.fresh) continue;
      const q = b.rect(), w = Math.max(8, q.r - q.l), h = Math.max(8, q.b - q.t), sh = b.shape(), [, cy, , hh] = sh.box, d = n.g.d;
      const wide = span(w / W, 0.5, 1), snapTo = (v) => (Math.round(v * d) / d).toFixed(3) + 'px';
      const vx = (b.l.v + b.r.v) / 2, vy = (b.t.v + b.b.v) / 2;
      const f = n.g.draw({ sh, origin, r: lerp(hh, Math.min(R, hh), wide * wide * (3 - 2 * wide)),       // 摊开途中一直是圆头，快到位才方正起来
        lift: b.lift.x * clamp(h / 60, 0.35, 1) * (s === front ? 1 - 0.5 * tuck : 1), dim: n.g.material.peekDim * Math.min(1.6, b.dim.x),
        turn: clamp((vx - vy) / 1500, -1, 1) * 0.5, gain: 1 + clamp(Math.hypot(vx, vy) / 1100) * 0.25 });
      const i = L.indexOf(s);
      n.el.style.zIndex = String(b.under ? 1 : s.out ? 40 : 30 - i);
      // 图标：水珠里居中，摊开时坐在左端跟着走
      const c = b.j.content(), show = b.show.x, u = clamp((w - DROP) / (W * 0.45));
      n.ic.style.transform = `translate3d(${snapTo(q.l + lerp(w / 2 - ICON / 2, ICON_X, u * u * (3 - 2 * u)) + c.x)}, ${snapTo(cy - ICON / 2)}, 0)`;
      n.ic.style.opacity = show.toFixed(3);
      if (n.arc) {
        n.arc.setAttribute('stroke-dasharray', `${(clamp(b.ring.x) * 100).toFixed(2)} 100`);
        n.arc.style.opacity = b.ring.x < 0.008 ? '0' : '';      // 圆头线长度为 0 时还会画一个点
      }
      // 字：手机上几乎待在原地等玻璃摊过来，电脑上跟着左沿一起被拉出来
      const tx = Math.round((b.drag.x + (q.l - b.drag.x) * (phone ? 0.2 : 1) + c.x) * d) / d, ty = Math.round((cy - HCAP / 2) * d) / d;
      cropTo(n.cl, n.tx, f, tx, ty);
      for (const y of s.layers) {
        const e = n.lays.get(y.rev), a = clamp(b.lays.get(y.rev)?.x ?? 0); if (!e) continue;
        const cur = y.rev === b.cur, dir = cur ? 7 : -7;
        for (const [el, k] of [[e.t, cur ? span(a, 0, 0.7) : a], [e.b, cur ? span(a, 0.22, 1) : a]]) {     // 标题先出，正文晚一拍
          el.style.opacity = (k * show).toFixed(3); el.style.transform = k < 1 ? `translate3d(0, ${((1 - k) * dir).toFixed(2)}px, 0)` : '';
        }
      }
      const top = ((HCAP - b.h) / 2 + 11.5).toFixed(1) + 'px'; if (n.top !== top) n.x.style.top = n.more.style.top = n.top = top;   // 和标题那一行齐
      const hv = clamp(b.hov.x) * show, more = L.length > 1 && i === 0 ? 1 - clamp(bar.x) : 0;
      n.x.style.opacity = hv.toFixed(3); n.x.style.transform = `scale(${(0.7 + hv * 0.3).toFixed(3)})`; n.x.style.pointerEvents = hv > 0.4 ? 'auto' : 'none';
      n.more.style.opacity = (more * (1 - hv) * clamp(b.lays.get(b.cur)?.x ?? 0)).toFixed(3); n.more.style.pointerEvents = more > 0.5 && hv < 0.4 ? 'auto' : 'none';
      const hs = [q.l, q.t, w, h].map(Math.round), key = hs.join('|'), z = n.hit.style;
      if (key !== n.hs) { n.hs = key; z.transform = `translate(${hs[0]}px, ${hs[1]}px)`; z.width = hs[2] + 'px'; z.height = hs[3] + 'px'; }
      z.pointerEvents = s.out || b.phase === 'in' ? 'none' : 'auto';
    }
    if (barEl) {
      const p = clamp(bar.x); let y = 0; for (const s of L) y += (bodies.get(s.key)?.h || H0) + GAP;
      barEl.style.opacity = p.toFixed(3); barEl.style.pointerEvents = p > 0.5 ? 'auto' : 'none'; barEl.style.visibility = p > 0.002 ? 'visible' : 'hidden';
      barEl.style.transform = `translate3d(0, ${(y - (1 - bar.x) * 14).toFixed(2)}px, 0)`;
    }
  }

  // —— 挂元素 ——
  const layerOf = (el) => ({ el, t: el.querySelector('.tt'), b: el.querySelector('.bd') });
  function bindSlot(el, key) {
    const one = (c) => el.querySelector(c), g = slab(one('.g'));
    const n = { el, g, ic: one('.ic'), cl: one('.cl'), tx: one('.tx'), hit: one('.hit'), x: one('.x'), more: one('.more'), arc: one('.ag-arc'), lays: new Map(), hs: '' };
    n.arc?.setAttribute('data-kit-live', '');
    untrack(() => {
      wrap = el.closest('.nd');
      g.fit(W, HCAP, R, H0); g.look(env);
      refs.set(key, n);
      for (const e of el.querySelectorAll('.ly')) n.lays.set(+e.dataset.rev, layerOf(e));
      measure(key);
      const b = bodies.get(key); if (b?.fresh) { b.fresh = false; enter(b); settle(); render(); }      // 量完高度再入场；当场摆好，不留没摆过的一帧
    });
    return { destroy() { g.destroy(); if (refs.get(key) === n) refs.delete(key); } };
  }
  function bindLayer(el, { key, rev }) {
    const n = refs.get(key); if (!n) return;       // 头一次由 bindSlot 登记
    n.lays.set(rev, layerOf(el));
    untrack(() => { if (measure(key)) settle(); });
    return { destroy() { n.lays.delete(rev); } };
  }
  /** 卡多高：跟着当前那份字走（一行或两行正文）。返回变没变 */
  function measure(key) {
    const b = bodies.get(key), e = refs.get(key)?.lays.get(b?.cur); if (!b || !e) return false;
    const h = clamp(Math.round(e.el.offsetHeight) + 27, 68, HCAP - 6), changed = h !== b.h;
    b.h = h; return changed;
  }

  // —— 手 ——
  function down(e, s) {
    if (s.out || held || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const b = bodies.get(s.key), o = wrap.getBoundingClientRect(), q = b.rect();
    held = { key: s.key, id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0, axis: '' };
    pace = 1;
    b.j.press(e.clientX - o.left - q.l, e.clientY - o.top - q.t);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    clocks(); run.wake();
  }
  // 挪动与松手挂在 window 上：卡换位、被移除时元素会丢掉指针捕获，只挂在卡上就收不到松手了
  function move(e) {
    if (held?.id !== e.pointerId) return;
    const b = bodies.get(held.key), dx = e.clientX - held.sx, dy = e.clientY - held.sy, now = performance.now(), dt = Math.max(4, now - held.t) / 1000;
    if (!b) return;
    held.vx = held.vx * 0.4 + ((e.clientX - held.x) / dt) * 0.6; held.vy = held.vy * 0.4 + ((e.clientY - held.y) / dt) * 0.6;
    held.x = e.clientX; held.y = e.clientY; held.t = now;
    if (!held.axis && Math.hypot(dx, dy) > 7) { held.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y'; b.j.release(); }
    if (held.axis === 'x') b.drag = { x: dx, t: 0, b: 0 };
    else if (held.axis === 'y') { const p = 64 * Math.tanh(dy / 150); b.drag = dy < 0 ? { x: 0, t: dy, b: dy } : { x: 0, t: p * 0.3, b: p }; }   // 往下拉：上沿几乎不动，整张被拉长
    else b.j.move(e.clientX - held.sx, e.clientY - held.sy);
    run.wake();
  }
  function up(e, cancel = false) {
    if (held?.id !== e.pointerId) return;
    const g = held, b = bodies.get(g.key), s = slots.find((x) => x.key === g.key && !x.out); held = null;
    if (!b || !s) { clocks(); return; }
    b.j.release();
    const dx = b.drag.x + g.vx * 0.14, dy = e.clientY - g.sy;
    if (!cancel && !g.axis) { if (!expanded && landed().indexOf(s) > 0) setExpanded(true); else open(s); return; }
    if (!cancel && g.axis === 'x' && Math.abs(dx) > 96) return dismiss(s.key, dx < 0 ? 'left' : 'right', g.vx);
    if (!cancel && g.axis === 'y' && dy + g.vy * 0.12 < -34) return dismiss(s.key, 'up', g.vy);
    b.settleDrag(); b.l.v = b.r.v = g.axis === 'x' ? g.vx * 0.6 : 0;
    if (!cancel && g.axis === 'y' && dy > 30 && !expanded && live().length > 1) setExpanded(true); else settle(240, 0.6);
  }
  function over(on) {
    if (!canHover) return;
    hovered = on; clearTimeout(hoverT); clocks();
    if (on && !expanded && live().length > 1) hoverT = setTimeout(() => setExpanded(true), 90);
    if (!on && expanded) hoverT = setTimeout(() => setExpanded(false), 280);
  }
  function hov(key, on) { const b = bodies.get(key); if (!canHover || !b) return; b.hov.to = on ? 1 : 0; run.wake(); }
  function setExpanded(v) {
    const n = !!v && live().length > 1; if (n === expanded) return;
    clearTimeout(hoverT); expanded = n;
    if (n) settle(200, 0.74, 0.028); else settle(300, 0.9);
  }
  function clearAll() { live().forEach((s, i) => setTimeout(() => dismiss(s.key, phone ? 'up' : 'right'), i * 45)); }

  onDestroy(() => { run.stop(); clearTimeout(hoverT); for (const b of bodies.values()) stopClock(b); });
  const tone = (k) => (k === 'question' || k === 'permission' ? 'need' : k === 'error' ? 'err' : k === 'done' ? 'done' : 'push');
  const speak = (it) => t('{title}：{label}，{body}。点按打开', { title: it.title, label: it.label, body: String(it.body || '').replace(/[。.!！?？]+$/, '') });
</script>

<svelte:window bind:innerWidth={vw} onpointermove={move} onpointerup={up} onpointercancel={(e) => up(e, true)} />

{#if slots.length}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="nd i27ink collab-ink" class:dark class:phone role="status" aria-live="polite" aria-label={t('通知')} bind:this={wrap} style:--w="{W}px"
    onmouseenter={() => over(true)} onmouseleave={() => over(false)}>
    {#each slots as s (s.key)}
      <div class="slot" use:bindSlot={s.key} onmouseenter={() => hov(s.key, true)} onmouseleave={() => hov(s.key, false)}>
        <div class="g" aria-hidden="true"></div>
        <div class="ic"><AgentGlyph agent={s.item.agent} kind={s.item.kind} sub={s.item.sub} {dark} size={ICON} /></div>
        <div class="hit" role="button" tabindex={s.out ? -1 : 0} aria-label={speak(s.item)}
          onpointerdown={(e) => down(e, s)}
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(s); } else if (e.key === 'Escape') { e.preventDefault(); dismiss(s.key); } }}></div>
        <div class="cl"><div class="tx" style:height="{HCAP}px">
          {#each s.layers as y (y.rev)}
            <div class="ly" data-rev={y.rev} use:bindLayer={{ key: s.key, rev: y.rev }} style:left="{TEXT_X}px">
              <div class="tt" class:room={canHover || liveN > 1}><span use:fadeOverflow>{y.item.title}</span></div>
              <div class="bd"><b data-tone={tone(y.item.kind)}>{y.item.label}</b>{y.item.body}</div>
            </div>
          {/each}
          <button type="button" class="more" tabindex={s.key === frontKey && liveN > 1 && !expanded ? 0 : -1} aria-label={t('展开其余 {n} 条通知', { n: Math.max(1, liveN - 1) })} onclick={() => setExpanded(true)}>+{Math.max(1, liveN - 1)}</button>
          <button type="button" class="x" tabindex="-1" aria-label={t('关闭通知')} onclick={() => dismiss(s.key)}><svg viewBox="0 0 12 12" width="11" height="11"><path d="M2.8 2.8 9.2 9.2M9.2 2.8 2.8 9.2" /></svg></button>
        </div></div>
      </div>
    {/each}
    <div class="bar" bind:this={barEl} style:--c={chip.bg} style:--bf={chip.bf}>
      <button type="button" onclick={() => setExpanded(false)}>{t('收起')}</button>
      <button type="button" onclick={clearAll}>{t('全部清除')}</button>
    </div>
  </div>
{/if}

<style>
  .nd {
    position: fixed; z-index: 4100; left: calc(50% - var(--w) / 2); top: calc(var(--sat, 0px) + 10px); width: var(--w); height: 0; pointer-events: none;
    user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; font-family: var(--sans);
    --t1: #1a1a1c; --t2: rgba(26, 26, 30, .72); --k1: rgba(26, 26, 30, .07); --k2: rgba(26, 26, 30, .13);
  }
  .nd.dark { --t1: #f5f3ee; --t2: rgba(243, 240, 233, .84); --k1: rgba(255, 255, 255, .1); --k2: rgba(255, 255, 255, .18); }
  .nd:not(.phone) { left: auto; right: 18px; top: 56px; }
  .slot { position: absolute; left: 0; top: 0; width: 0; height: 0; }
  .g, .ic, .cl, .tx, .hit { position: absolute; left: 0; top: 0; }
  .ic, .cl, .tx { pointer-events: none; will-change: transform; }
  .cl { overflow: hidden; contain: layout size; }
  .tx { width: var(--w); }
  .hit { pointer-events: auto; touch-action: none; cursor: pointer; border-radius: 28px; outline: none; -webkit-app-region: no-drag; app-region: no-drag; }
  .hit:focus-visible { outline: 2px solid var(--t2); outline-offset: 3px; }
  .ic :global(.ag-wrap) { --disc-bg: transparent; }

  .ly { position: absolute; right: 18px; top: 50%; translate: 0 -50%; }
  .tt { color: var(--t1); font-size: 14.5px; font-weight: 600; line-height: 20px; letter-spacing: -.1px; }
  .tt span { display: block; overflow: hidden; white-space: nowrap; }
  .tt.room { padding-right: 26px; }
  .bd {
    margin-top: 2px; color: var(--t2); font-size: 13px; line-height: 18.5px; word-break: break-word;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden;
  }
  .bd b { font-weight: 600; margin-right: 6px; color: var(--t2); }
  .bd b[data-tone='need'] { color: var(--c-need-ink); }
  .bd b[data-tone='done'] { color: var(--c-done-ink); }
  .bd b[data-tone='err'] { color: var(--c-err-ink); }
  /* 亮色卡压在黑底上时卡面只有八成多亮，通用的三个字色对比度不到 4.5，这里压深一档 */
  .nd:not(.dark) .bd b[data-tone='need'] { color: #7a5300; }
  .nd:not(.dark) .bd b[data-tone='done'] { color: #265a9b; }
  .nd:not(.dark) .bd b[data-tone='err'] { color: #a32b40; }

  .x, .more {
    position: absolute; right: 14px; top: 14px; height: 24px; min-width: 24px; padding: 0; border: 0; border-radius: 12px; opacity: 0;
    background: var(--k1); color: var(--t2); cursor: pointer; font: 600 11.5px/24px var(--sans); font-variant-numeric: tabular-nums;
    -webkit-app-region: no-drag; app-region: no-drag;
  }
  .more { padding: 0 6px; }
  .x { display: grid; place-items: center; }
  .x svg { fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
  .x:hover, .more:hover { background: var(--k2); color: var(--t1); }

  .bar { position: absolute; right: 0; top: 0; display: flex; gap: 8px; visibility: hidden; }
  .bar button {
    height: 34px; padding: 0 15px; border: 0; border-radius: 17px; background: var(--c); -webkit-backdrop-filter: var(--bf); backdrop-filter: var(--bf);
    color: var(--t1); font: 500 13px/34px var(--sans); white-space: nowrap; cursor: pointer; -webkit-app-region: no-drag; app-region: no-drag;
    box-shadow: 0 6px 18px rgba(22, 26, 40, .16), 0 1px 3px rgba(22, 26, 40, .1), 0 0 0 .6px rgba(24, 28, 40, .1), inset 0 0 0 1px rgba(255, 255, 255, .6);
  }
  .bar button:active { transform: scale(.96); }
  .dark .bar button { box-shadow: 0 8px 22px rgba(0, 0, 0, .4), inset 0 0 0 1px rgba(255, 255, 255, .12); }
</style>
