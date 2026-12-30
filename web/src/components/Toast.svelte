<script>
  // lib/toast.svelte.js 的渲染层：底部居中一枚胶囊（一行放不下就折行、跟着长高），玻璃与动作和通知横幅同一套（notice/slab.js、notice/blob.js）。
  // 原地冒出一滴，摊开成胶囊；收走时字先收、缩回一滴没了。连着换提示不重弹：同一颗胶囊伸缩到新的宽高，字原地换。
  // 层级 340：高于统一查看器（300）和聊天灯箱（320）。
  import './ios27/ink.css';
  import './collab/tokens.css';
  import { untrack, tick, onDestroy } from 'svelte';
  import { toast, runToastAction, dismissToast, pauseToast } from '../lib/toast.svelte.js';
  import { clamp, lerp, reduced } from '../lib/palette/drive.js';
  import { t, tr } from '../lib/i18n.js';
  import { env, meter } from './notice/env.svelte.js';
  import { slab, cropTo } from './notice/slab.js';
  import { blob, loop, spring } from './notice/blob.js';
  import { rehearseSlab } from './notice/rehearse.js';
  import { warmHold } from '../lib/liquid/warm.js';

  const PILL_H = 42, R = 21, LINE_H = 18, MAX_LINES = 4, MAX_W = 420, HCAP = MAX_LINES * LINE_H + 24, ICON = 16, ICON_X = 13;
  // 坐标以胶囊底边正中为原点
  const drop = (r, y = -R) => ({ l: -r, r, t: y - r, b: y + r });

  let shown = $state({ text: '', kind: 'ok', action: false, seq: 0 });
  let size = $state({ w: 160, h: PILL_H });
  let mounted = $state(false), closing = $state(false);
  let probeEl = $state.raw(null), iconEl = $state.raw(null), refs = null, leaveGuard = 0, drag = null;
  const dark = $derived(env.dark);
  const b = blob({ show: spring(0, 200, 1), tick: spring(0, 220, 0.88), lift: spring(0, 200, 1) });

  // 先按一行量；放不下再按上限宽度折行量高度。报错的原因常在句尾，截成省略号就看不到了
  function measure() {
    if (!probeEl) return { w: 150, h: PILL_H };
    const cap = Math.min(MAX_W, Math.round(innerWidth * 0.9));
    // 取亚像素真宽再补 2px：offsetWidth 四舍五入掉零点几像素，句尾就会多出省略号
    const w = Math.ceil(probeEl.getBoundingClientRect().width) + 2;
    if (w <= cap) return { w: Math.max(96, w), h: PILL_H };
    probeEl.classList.add('wrap'); probeEl.style.width = cap + 'px';
    const lines = clamp(Math.round(probeEl.querySelector('.txt').getBoundingClientRect().height / LINE_H), 1, MAX_LINES);
    probeEl.classList.remove('wrap'); probeEl.style.width = '';
    return { w: cap, h: lines === 1 ? PILL_H : lines * LINE_H + 20 };
  }
  const full = () => ({ l: -size.w / 2, r: size.w / 2, t: -size.h, b: 0 });
  function fit() { refs?.g.fit(MAX_W, HCAP, R, size.h); refs?.g.look(env); }
  function reveal() { b.show.set(170, 1); b.show.to = 1; b.tick.to = 1; }

  function finish() {
    clearTimeout(leaveGuard); leaveGuard = 0;
    mounted = closing = false; drag = null; pauseToast(false);
    shown = { text: '', kind: 'ok', action: false, seq: shown.seq };
    run.stop();
  }

  $effect(() => {
    const raw = toast.text, kind = toast.kind || 'ok', action = !!toast.action, seq = toast.seq, text = raw ? tr(raw) : '';
    untrack(() => {
      if (!text) { if (mounted && !closing) leave(); return; }
      clearTimeout(leaveGuard); leaveGuard = 0;
      const was = mounted && !closing;
      closing = false; mounted = true; shown = { text, kind, action, seq };
      tick().then(() => {
        if (!mounted || closing || shown.seq !== seq) return;
        size = measure(); fit();
        b.q = []; b.show.snap(0); b.tick.snap(0);
        if (was) {                                  // 换一句：宽高弹到新的，两头跟着鼓一下
          b.go(full(), 320, 0.78); b.kick({ l: 60, r: 60, e: -60 }); b.after(0.06, reveal);
        } else {
          b.drag = { x: 0, t: 0, b: 0 };
          b.snap(drop(4, -R + 14)); b.lift.snap(0); b.lift.to = 1;
          b.go(drop(R), 520, 0.72);
          b.after(0.1, () => b.go(full(), 330, 0.72)); b.after(0.17, reveal);
        }
        render(); run.wake();
      });
    });
  });
  function leave() {
    if (document.hidden || reduced() || !refs) { finish(); return; }      // 标签页在后台时 rAF 不走
    closing = true; b.q = []; b.settleDrag();
    b.show.set(2200, 1); b.show.to = 0;
    b.after(0.04, () => b.go(drop(R), 620, 0.95));
    b.after(0.14, () => { b.go(drop(1, -R + 12), 700, 1); b.lift.to = 0; });
    b.after(0.3, finish);
    leaveGuard = setTimeout(finish, 800);
    run.wake();
  }
  $effect(() => { void env.dark; void env.native; void env.still; untrack(() => { if (refs) { fit(); render(); } }); });

  // 头一枚胶囊的一次性开销提前付掉
  $effect(() => {
    void env.dark; void env.native; void env.still;
    return untrack(() => rehearseSlab('pill', () => [MAX_W, HCAP, R, PILL_H], { left: `calc(50% - ${MAX_W / 2}px)`, bottom: `calc(var(--sab, 0px) + ${96 + PILL_H}px)` }));
  });

  // 胶囊在屏上时不排练：两块玻璃叠着算，正好卡在人看着的时候
  $effect(() => { if (mounted) return warmHold(); });

  const run = loop((dt) => {
    meter(dt);
    const busy = b.step(dt, 0.6);
    if (!mounted) return false;
    render();
    return busy || !!drag;
  });

  function render() {
    if (!refs || !mounted) return;
    const q = b.rect(), w = Math.max(2, q.r - q.l), h = Math.max(2, q.b - q.t), sh = b.shape(), [, cy, , hh] = sh.box, d = refs.g.d;
    const box = env.native ? refs.host.getBoundingClientRect() : null;
    const f = refs.g.draw({ sh, r: Math.min(R, hh), origin: box && { x: box.left, y: box.top }, lift: b.lift.x * 0.75, turn: clamp((b.r.v - b.l.v) / 2400, -1, 1) * 0.4 });
    const c = b.j.content(), show = clamp(b.show.x), u = clamp((w - PILL_H) / 60), at = (v) => (Math.round(v * d) / d).toFixed(3) + 'px';
    // 图标：一滴时居中，摊开时坐在左端
    refs.ico.style.transform = `translate3d(${at(q.l + lerp(w / 2 - ICON / 2, ICON_X, u) + c.x)}, ${at(cy - ICON / 2)}, 0) scale(${clamp(h / 30).toFixed(3)})`;
    refs.ico.style.opacity = clamp((h - 14) / 16).toFixed(3);
    iconEl?.setAttribute('stroke-dasharray', `${(clamp(b.tick.x) * 100).toFixed(1)} 100`);
    if (iconEl) iconEl.style.opacity = b.tick.x < 0.02 ? '0' : '';
    // 字跟着左端走：伸缩途中和图标的距离不变，多出来的从右边裁掉
    const tx = Math.round((q.l + c.x) * d) / d, ty = Math.round((cy - size.h / 2) * d) / d;
    cropTo(refs.cl, refs.tx, f, tx, ty);
    refs.tx.style.opacity = show.toFixed(3);
    const z = refs.hit.style; z.transform = `translate(${Math.round(q.l)}px, ${Math.round(q.t)}px)`; z.width = Math.round(w) + 'px'; z.height = Math.round(h) + 'px';
  }

  function bind(host) {
    const one = (c) => host.querySelector(c), g = slab(one('.g'));
    refs = { host, g, ico: one('.ico'), cl: one('.cl'), tx: one('.tx'), hit: one('.hit') };
    untrack(fit);
    return { destroy() { g.destroy(); refs = null; } };
  }

  function down(e) {
    if (closing || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const o = refs.host.getBoundingClientRect(), q = b.rect();
    drag = { id: e.pointerId, y: e.clientY, sx: e.clientX, on: false }; pauseToast(true);
    b.j.press(e.clientX - o.left - q.l, e.clientY - o.top - q.t);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    run.wake();
  }
  function move(e) {
    if (drag?.id !== e.pointerId) return;
    const dy = e.clientY - drag.y;
    if (!drag.on && Math.abs(dy) > 5) { drag.on = true; b.j.release(); }
    if (drag.on) { const y = dy > 0 ? dy : dy * 0.28; b.drag = { x: 0, t: y, b: y }; } else b.j.move(e.clientX - drag.sx, dy);
    run.wake();
  }
  function up(e) {
    if (drag?.id !== e.pointerId) return;
    const y = b.drag.b; drag = null; b.j.release(); pauseToast(false);
    if (closing) return;
    if (y > 22) { dismissToast(); return; }
    b.settleDrag(); b.go(full(), 320, 0.7); run.wake();
  }

  onDestroy(() => { clearTimeout(leaveGuard); pauseToast(false); run.stop(); });
</script>

<svelte:window onpointermove={move} onpointerup={up} onpointercancel={up} />

<!-- 量自然宽度用，不上屏 -->
<div class="probe" aria-hidden="true" bind:this={probeEl}>
  <span class="ph"></span><span class="txt">{shown.text}</span>{#if shown.action}<span class="ask">{t('询问 Claude')}</span>{/if}
</div>

{#if mounted}
  <div class="wrap-t i27ink collab-ink" class:dark role="status" aria-live="polite">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="o" use:bind onmouseenter={() => pauseToast(true)} onmouseleave={() => { if (!drag) pauseToast(false); }}>
      <div class="g" aria-hidden="true"></div>
      <div class="hit" onpointerdown={down}></div>
      <div class="ico" class:err={shown.kind === 'err'} aria-hidden="true">
        <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="9" cy="9" r="6.8" opacity=".26" />
          <path bind:this={iconEl} pathLength="100" d={shown.kind === 'ok' ? 'M5.7 9.2 8 11.5l4.4-4.7' : 'M9 5.4v4.3M9 12.6h.01'} />
        </svg>
      </div>
      <div class="cl"><div class="tx" class:multi={size.h > PILL_H} style:width="{size.w}px" style:height="{size.h}px">
        <span class="ph"></span><span class="txt">{shown.text}</span>
        {#if shown.action && !closing}<button type="button" class="ask" onclick={runToastAction}>{t('询问 Claude')}</button>{/if}
      </div></div>
    </div>
  </div>
{/if}

<style>
  .probe, .tx { box-sizing: border-box; height: 42px; padding: 0 15px 0 13px; display: flex; align-items: center; gap: 8px; font: 500 13.5px/18px var(--sans); letter-spacing: -.1px; white-space: nowrap; }
  .probe { position: fixed; left: -9999px; top: -9999px; display: inline-flex; visibility: hidden; pointer-events: none; }
  .probe:global(.wrap) { white-space: normal; }
  .ph { flex: none; width: 16px; height: 16px; }
  .txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .probe .txt { overflow-wrap: anywhere; }
  .tx.multi .txt { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow-wrap: anywhere; }

  .wrap-t { position: fixed; left: 50%; bottom: calc(var(--sab, 0px) + 96px); width: 0; height: 0; z-index: 340; pointer-events: none; color: #1a1a1c; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; }
  .wrap-t.dark { color: #f5f3ee; }
  .o, .g, .hit, .ico, .cl, .tx { position: absolute; left: 0; top: 0; }
  .hit { pointer-events: auto; touch-action: none; border-radius: 21px; -webkit-app-region: no-drag; app-region: no-drag; }
  .ico, .cl, .tx { pointer-events: none; will-change: transform; }
  .cl { overflow: hidden; contain: layout size; }
  .ico { width: 16px; height: 16px; }
  .ico.err { color: var(--c-err-ink); }
  .ico svg { display: block; }
  .ask { flex: none; margin-left: 2px; height: 26px; padding: 0 11px; border: 0; border-radius: 13px; background: rgba(26, 26, 30, .08); color: inherit; font: 600 12px/26px var(--sans); }
  .tx .ask { pointer-events: auto; cursor: pointer; -webkit-app-region: no-drag; app-region: no-drag; }
  .tx .ask:hover { background: rgba(26, 26, 30, .14); }
  .tx .ask:active { transform: scale(.95); }
  .dark .ask { background: rgba(255, 255, 255, .13); }
  .dark .tx .ask:hover { background: rgba(255, 255, 255, .21); }
</style>
