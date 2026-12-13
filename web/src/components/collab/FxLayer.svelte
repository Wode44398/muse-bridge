<script>
  // 通览的三种动效：飞滴（新会话从 Dock 上那一家的图标飞来；分派是从规划者的标志飞到新成员）、
  // 回报的珠子（从成员的标志抛回规划者的标志）、敲一下（变为待处理 / 已完成 / 失败）。
  // 这一层铺满视口（position: fixed），几何一律用视口坐标。一条会话的标志在哪：详情卡开着时是它里面那一行的（同一条会话在块上、
  // 详情里各有一处，动效落在眼前这一处）；否则是块上的——规划者是块左边那一枚，成员是块底那一排小标志里的。Dock 图标用转场引擎的 entryOf 找
  //（在 Dock 上就是它自己，被收进「更多」是「更多」那一格，入口被隐藏则找不到——不演飞滴，标志直接显形）。
  // 只在飞的那几百毫秒里跑 requestAnimationFrame，平时这一层是空的。
  // 系统开了「减少动态效果」或用户在设置里关了转场时（calm.js）什么都不演：新行的标志不藏、直接显形。
  import { onMount, tick } from 'svelte';
  import { entryOf } from '../../lib/pageMorph.js';
  import { calm } from './calm.js';
  import { screenOf } from '../../lib/collab/agents.js';

  // subscribe(fn) → off：动效事件的来源，fn(fx) 一次一个（lib/collab/hub.svelte.js 的 onCollabFx；视图变化落进 DOM 之后才到）。
  // paused：先攒着不演（新建目标的表单还盖在上面），放开后等表单离场再演。
  let { subscribe = null, paused = false, dark = false } = $props();

  let fxEl = $state();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rel = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const mid = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s));
  const rowMark = (sid) => {
    const root = fxEl?.parentElement, k = esc(sid);
    return root?.querySelector(`.dt .row[data-sid="${k}"] .mk`) || root?.querySelector(`.row[data-sid="${k}"] .mk`) || root?.querySelector(`.av[data-sid="${k}"] .mk`) || null;
  };
  const knock = (el, s = 1.16) => el?.animate([{ transform: 'scale(1)' }, { transform: `scale(${s})`, offset: .32 }, { transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.3, 1.2, .5, 1)' });

  const timers = new Set();
  function later(ms, fn) {
    const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  }

  // —— 一滴：从 from 飞到 to()（落点每帧现取：新的一行还在长出来，位置在变）——
  function droplet(from, to, land) {
    const el = document.createElement('i');
    el.className = 'drop';
    fxEl.appendChild(el);
    const t0 = performance.now();
    let last = from, T = 0;
    const step = () => {
      const tgt = el.isConnected ? to() : null;
      if (!tgt) { el.remove(); land?.(); return; }
      const dx = tgt.x - from.x, dy = tgt.y - from.y, dist = Math.hypot(dx, dy) || 1;
      if (!T) T = clamp(250 + dist * .42, 320, 540);
      const p = clamp((performance.now() - t0) / T, 0, 1);
      const e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      // 路径往上鼓一点（像被抛出去再落下），鼓多少跟着距离走
      const bulge = Math.min(64, dist * .24), nx = -dy / dist, ny = dx / dist, sgn = ny > 0 ? -1 : 1;
      const cx = (from.x + tgt.x) / 2 + nx * bulge * sgn, cy = (from.y + tgt.y) / 2 + ny * bulge * sgn;
      const x = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * cx + e * e * tgt.x;
      const y = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * cy + e * e * tgt.y;
      const vx = x - last.x, vy = y - last.y, sp = Math.hypot(vx, vy);
      last = { x, y };
      const st = Math.min(.95, sp / 13), grow = p < .16 ? p / .16 : 1, fade = p > .88 ? 1 - (p - .88) / .12 : 1;
      el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${Math.atan2(vy, vx).toFixed(3)}rad) scale(${((1 + st) * grow).toFixed(3)}, ${((1 - st * .4) * grow).toFixed(3)})`;
      el.style.opacity = fade.toFixed(3);
      if (p < 1) requestAnimationFrame(step); else { el.remove(); land?.(); }
    };
    requestAnimationFrame(step);
  }

  // —— 新会话：行先长出来，标志等那一滴落下才显形 ——
  // 一次来了几名新成员：数据层给每一滴排好了起飞的先后（delay，各错开约半秒），没轮到的标志先藏着
  function onSpawn({ sid, from, delay = 0 }) {
    const mk = rowMark(sid);
    if (!mk || !from) return;
    if (!(delay > 0)) { launch(sid, from); return; }
    mk.style.opacity = '0';
    later(delay, () => launch(sid, from));
  }
  function launch(sid, from) {
    const mk = rowMark(sid);
    if (!mk) return;
    let src = null;
    if (from.startsWith('dock:')) {
      const icon = entryOf(screenOf(from.slice(5)))?.el;
      if (icon) {
        src = mid(rel(icon));
        // 图标被按一下再弹回：手机 / 网页主页压在包着图标与角标的 .dw 上，桌面 Dock 没有这一层，压图标自己
        (icon.closest('.dw') || icon).animate([{ transform: 'scale(1)' }, { transform: 'scale(.84)', offset: .22 }, { transform: 'scale(1.08)', offset: .62 }, { transform: 'scale(1)' }], { duration: 520, easing: 'cubic-bezier(.3, 1, .4, 1)' });
      }
    } else if (from.startsWith('row:')) {
      const pm = rowMark(from.slice(4));
      if (pm) { src = mid(rel(pm)); knock(pm, 1.12); }
    }
    if (!src) { mk.style.opacity = ''; return; }
    mk.style.opacity = '0';
    droplet(src, () => { const m = rowMark(sid); return m ? mid(rel(m)) : null; }, () => {
      mk.style.opacity = '';
      const m = rowMark(sid);
      if (m && m !== mk) m.style.opacity = '';
      m?.animate([{ transform: 'scale(.35)', opacity: 0 }, { transform: 'scale(1.14)', opacity: 1, offset: .55 }, { transform: 'scale(1)', opacity: 1 }], { duration: 440, easing: 'cubic-bezier(.25, .9, .3, 1)' });
    });
  }

  // —— 回报：一颗小珠子从成员的标志（详情里那一行的，或块底那一排里的）沿一道弧抛回规划者的标志，落下时敲规划者一下。
  //    成员的标志不在眼前（排不下收进「+n」、已折进「已回报」）就只敲规划者一下 ——
  function onReport({ from, to }) {
    const m = rowMark(from), p = rowMark(to);
    if (!p) return;
    if (!m || !m.getClientRects().length) { knock(p); return; }
    const a = mid(rel(m)), b = mid(rel(p));
    const el = document.createElement('i');
    el.className = 'bead';
    fxEl.appendChild(el);
    const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1, T = clamp(260 + dist * .9, 320, 560), t0 = performance.now();
    const cx = (a.x + b.x) / 2, cy = Math.min(a.y, b.y) - Math.min(46, dist * .3);
    const step = () => {
      if (!el.isConnected) return;
      const u = clamp((performance.now() - t0) / T, 0, 1), e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const x = (1 - e) * (1 - e) * a.x + 2 * (1 - e) * e * cx + e * e * b.x, y = (1 - e) * (1 - e) * a.y + 2 * (1 - e) * e * cy + e * e * b.y;
      el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
      el.style.opacity = (u < .12 ? u / .12 : u > .9 ? (1 - u) / .1 : 1).toFixed(3);
      if (u < 1) requestAnimationFrame(step); else { el.remove(); knock(rowMark(to)); }
    };
    requestAnimationFrame(step);
  }

  function play(fx) {
    if (!fxEl || calm() || document.hidden) return;
    if (fx.type === 'spawn') onSpawn(fx);
    else if (fx.type === 'report') onReport(fx);
    else if (fx.type === 'knock') knock(rowMark(fx.sid));
  }

  // 攒着的事件：表单盖着的时候，新行的标志先藏住（等那一滴），表单离场后再演。
  // paused 放开时表单已经收完（表单的 onclose 在离场之后才调），这里只再让出几帧给它撤节点
  const SHEET_LEAVE = 60;
  let queue = [];
  async function take(fx) {
    if (!fx || !fx.type) return;
    await tick();                        // 新的一行要先在 DOM 里
    if (!paused) { play(fx); return; }
    if (fx.type === 'spawn' && !calm()) { const mk = rowMark(fx.sid); if (mk) mk.style.opacity = '0'; }
    queue.push(fx);
  }
  $effect(() => {
    if (paused || !queue.length) return;
    const list = queue;
    queue = [];
    later(SHEET_LEAVE, () => { for (const fx of list) { if (calm() || document.hidden) { const mk = fx.type === 'spawn' ? rowMark(fx.sid) : null; if (mk) mk.style.opacity = ''; } else play(fx); } });
  });

  onMount(() => {
    const off = subscribe?.(take);
    return () => {
      off?.();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const mk of fxEl?.parentElement?.querySelectorAll('.row .mk, .av .mk') || []) mk.style.opacity = '';
    };
  });
</script>

<div class="fx collab-ink" class:dark bind:this={fxEl} aria-hidden="true"></div>

<style>
  /* 飞滴与回报的珠子：一小团墨（暗色是象牙），不发光 */
  /* 在详情卡（32）之上：飞滴、珠子要落到详情里的行上 */
  .fx { position: fixed; inset: 0; z-index: 34; pointer-events: none; overflow: hidden; }
  .fx :global(.drop) { position: absolute; left: -6px; top: -6px; width: 12px; height: 12px; border-radius: 50%; background: var(--drop); will-change: transform, opacity; }
  .fx :global(.bead) { position: absolute; left: -2.5px; top: -2.5px; width: 5px; height: 5px; border-radius: 50%; background: var(--drop); will-change: transform, opacity; }
</style>
