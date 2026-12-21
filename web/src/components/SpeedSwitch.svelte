<script>
  // Claude 页的速度档：一道凹下去的槽 + 一枚滑钮，和 Effort 拉条是同一套零件（深色凹槽、浅色填充、圆角方块把手）。
  // 两档时就是一枚开关：滑钮在左 = Standard，拨到右边 = Fast；三档时多一格。Standard 那格不画图形——「没开」不需要图标，
  // 槽里只有「快」才有闪电（lib/claudeSpeedMark.js）。滑钮离开 Standard 后换成正文色，闪电被它扫过的部分换成反色。
  // 档名不上界面，只进读屏和悬停提示。
  //
  // tiers = 这个型号能选的档（lib/speedTier.js 的 tiersOf，两档或三档）；value = 实际生效的档；onpick(档) 改「想要的档」。
  // host = 所在的那一行（按钮）：指针和键盘都接在它上面，整行是点按范围——点行上的字 = 换到下一档，两档时就是开 / 关。
  //
  // 一块画面一个驱动：滑钮的位置与宽度、它的明暗、填充、滑钮上那层图形的裁切，都在同一个 rAF 里由同一根弹簧推；
  // 这些属性上不挂 CSS 过渡。弹簧按固定小步积分，帧间隔忽长忽短时轨迹不变；途中再点从当下的位置和速度接着走。
  import { onDestroy, tick } from 'svelte';
  import { reduced } from '../lib/motion.js';
  import { TIER_NAME } from '../lib/speedTier.js';
  import { claudeSpeedMark } from '../lib/claudeSpeedMark.js';

  let { tiers, value, onpick, host = null } = $props();

  const K = 620, ZETA = 0.86, STEP = 1 / 240;
  const FOLLOW_K = 2600;            // 拖着走时的跟手弹簧：硬、不过冲，起拖那一下从当前位置追上手指而不是跳过去
  const LEAN = 3, STRETCH = 3;      // 按下时朝目的地探出去的量、滑行时沿运动方向拉长的上限（px）
  let root = $state(null), knob = $state(null), fill = $state(null), top = $state(null);
  let segW = 0, pad = 0, radius = 5, slotR = 7;
  const S = { x: NaN, v: 0, target: 0, follow: false, lean: 0, leanV: 0, leanTo: 0, press: 0, pressV: 0, pressTo: 0, raf: 0, last: -1 };
  const n = $derived(tiers.length);
  const idx = $derived(Math.max(0, tiers.indexOf(value)));
  const clampI = (i) => Math.max(0, Math.min(n - 1, i));

  function measure() {
    if (!root) return;
    const cs = getComputedStyle(root);
    pad = parseFloat(cs.paddingLeft) || 0;
    slotR = parseFloat(cs.borderTopLeftRadius) || 7;
    segW = (root.clientWidth - 2 * pad) / n;
    if (knob) radius = parseFloat(getComputedStyle(knob).borderTopLeftRadius) || 5;
  }
  function paint() {
    if (!knob || !segW || Number.isNaN(S.x)) return;
    const max = (n - 1) * segW;
    const stretch = Math.min(STRETCH, Math.abs(S.v) * 0.004);
    const lean = S.lean * LEAN;
    const L = S.x - stretch / 2 + Math.min(0, lean), R = S.x + segW + stretch / 2 + Math.max(0, lean);
    const sy = 1 - 0.05 * S.press;
    knob.style.transform = `translate3d(${L.toFixed(2)}px,0,0) scale(${((R - L) / segW).toFixed(4)},${sy.toFixed(4)})`;
    // 离开 Standard 多远：滑钮由静止色变亮、填充显出来，都读这一个进度
    const on = Math.max(0, Math.min(1, S.x / segW));
    knob.style.setProperty('--on', on.toFixed(3));
    // 滑钮上那层图形只露出滑钮盖住的那一块：闪电被滑钮扫过时，从槽里的淡色换成印在滑钮上的反色
    top.style.clipPath = `inset(0 ${(max + segW - R).toFixed(2)}px 0 ${L.toFixed(2)}px round ${radius}px)`;
    // 填充从槽的左缘一直包到滑钮右侧，四周留的边和槽壁一样宽：滑钮始终坐在填充里，到最后一档时整道槽都亮
    fill.style.clipPath = `inset(0 ${(max + segW - R).toFixed(2)}px 0 0 round ${slotR}px)`;
    fill.style.opacity = on.toFixed(3);
  }
  function frame(t) {
    S.raf = 0;
    const dt = S.last < 0 ? 1 / 60 : Math.min(0.064, (t - S.last) / 1000);
    S.last = t;
    const k = S.follow ? FOLLOW_K : K, c = 2 * (S.follow ? 1 : ZETA) * Math.sqrt(k);
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      S.v += (-k * (S.x - S.target) - c * S.v) * h;
      S.x += S.v * h;
      S.leanV += (-900 * (S.lean - S.leanTo) - 60 * S.leanV) * h;
      S.lean += S.leanV * h;
      S.pressV += (-900 * (S.press - S.pressTo) - 60 * S.pressV) * h;
      S.press += S.pressV * h;
    }
    const still = Math.abs(S.x - S.target) < 0.05 && Math.abs(S.v) < 2
      && Math.abs(S.lean - S.leanTo) < 1e-3 && Math.abs(S.leanV) < 1e-2
      && Math.abs(S.press - S.pressTo) < 1e-3 && Math.abs(S.pressV) < 1e-2;
    if (still) { S.x = S.target; S.v = 0; S.lean = S.leanTo; S.leanV = 0; S.press = S.pressTo; S.pressV = 0; S.last = -1; paint(); return; }
    paint();
    S.raf = requestAnimationFrame(frame);
  }
  function kick() {
    if (reduced()) { S.x = S.target; S.v = 0; S.lean = S.leanTo = 0; S.press = S.pressTo = 0; paint(); return; }
    if (!S.raf) { S.last = -1; S.raf = requestAnimationFrame(frame); }
  }
  function snap() { S.x = S.target; S.v = 0; paint(); }

  // 生效的档变了（自己点的，或换了型号）：滑过去。档数变了时格子宽一起变，直接摆到新位置——
  // 从旧格子的位置滑过来的话，那一帧会落在槽外再被拉回
  let lastN = 0;
  $effect(() => {
    const i = idx, cnt = n;
    if (!root) return;
    measure();
    if (P?.moved) return;
    S.target = i * segW;
    const jump = cnt !== lastN || Number.isNaN(S.x);
    lastN = cnt;
    if (jump) snap(); else kick();
  });
  $effect(() => {
    if (!root) return;
    const ro = new ResizeObserver(() => { measure(); if (!P?.moved) { S.target = idx * segW; snap(); } });
    ro.observe(root);
    return () => ro.disconnect();
  });
  onDestroy(() => { if (S.raf) cancelAnimationFrame(S.raf); });

  function settle(i) {
    S.target = i * segW;
    kick();
    if (tiers[i] === value) return;
    onpick(tiers[i]);
    // 调用方没收下这一档（受控、被拒）：回到它给的那一档
    tick().then(() => { if (!P && S.target !== idx * segW) { S.target = idx * segW; kick(); } });
  }
  const next = () => (idx + 1) % n;
  // 点在槽里：点哪格去哪格；两档时点滑钮自己那格也是拨过去（开关怎么点都翻面）
  function destAt(local) {
    const c = clampI(Math.floor(local / segW));
    return c !== idx ? c : n === 2 ? 1 - idx : idx;
  }

  // —— 指针：按下先朝目的地探一点；挪出容差才进入拖动跟手；松手落到最近一档（带上松手那一刻的速度）——
  // 容差：手指轻点本来就会挪几个像素，按鼠标的 3px 算会把轻点当成拖动、松手又落回原档，这一下就白点了
  const slopOf = (e) => (e.pointerType === 'mouse' ? 3 : 8);
  let P = null;   // { id, x0, left, grab, inSlot, dest, moved }
  function down(e) {
    if (e.button !== 0 || !root || P) return;   // 已经有一根手指按着：第二根不接
    measure();
    const r = root.getBoundingClientRect();
    const inSlot = e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6;
    const local = e.clientX - r.left - pad;
    const onKnob = inSlot && local >= S.x && local <= S.x + segW;
    const dest = inSlot ? destAt(local) : next();
    P = { id: e.pointerId, x0: e.clientX, left: r.left + pad, grab: onKnob ? local - S.x : segW / 2, inSlot, dest, moved: false };
    S.pressTo = 1;
    S.leanTo = Math.sign(dest - idx);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    kick();
  }
  function move(e) {
    if (!P || e.pointerId !== P.id || !P.inSlot) return;
    if (!P.moved) {
      if (Math.abs(e.clientX - P.x0) < slopOf(e)) return;
      P.moved = true;
      S.leanTo = 0;
    }
    const max = (n - 1) * segW, raw = e.clientX - P.left - P.grab;
    // 拖过两头：只跟一点点，像被槽壁挡住
    S.target = raw < 0 ? Math.max(-2, raw * 0.2) : raw > max ? max + Math.min(2, (raw - max) * 0.2) : raw;
    S.follow = true;
    kick();
  }
  function up(e) {
    const p = P;
    if (!p || e.pointerId !== p.id) return;
    P = null;
    ptrAt = e.timeStamp;
    S.follow = false; S.pressTo = 0; S.leanTo = 0;
    const cancelled = e.type === 'pointercancel' || e.type === 'lostpointercapture';
    if (p.moved && !cancelled) settle(clampI(Math.round((S.x + S.v * 0.05) / segW)));
    else if (!cancelled && inside(e)) settle(p.dest);
    else { S.target = idx * segW; kick(); }
  }
  // 按住后挪到行外再松手 = 不要了
  function inside(e) {
    if (!host) return true;
    const r = host.getBoundingClientRect();
    return e.clientX >= r.left - 8 && e.clientX <= r.right + 8 && e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8;
  }
  // 真指针的点按已经在松手时落过值，紧跟着来的那一下 click 不再算；这里接的是键盘（回车 / 空格）和读屏触发的点击
  let ptrAt = -1e9;
  function click(e) { if (e.timeStamp - ptrAt < 500) return; settle(next()); }
  // 上下键在菜单行之间走（菜单自己管）；左右键换档
  function key(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); e.stopPropagation();
    settle(clampI(idx + (e.key === 'ArrowRight' ? 1 : -1)));
  }
  $effect(() => {
    const h = host;
    if (!h) return;
    const on = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', up], ['click', click], ['keydown', key]];
    for (const [ev, fn] of on) h.addEventListener(ev, fn);
    return () => { for (const [ev, fn] of on) h.removeEventListener(ev, fn); };
  });
</script>

{#snippet marks()}
  {#each tiers as t (t)}
    <span class="sw-mark" data-tier={t} title={TIER_NAME[t]}>{@html claudeSpeedMark(t)}</span>
  {/each}
{/snippet}

<span class="sw" style:--n={n} bind:this={root}>
  <span class="sw-fill" bind:this={fill}></span>
  <span class="sw-marks">{@render marks()}</span>
  <span class="sw-knob" bind:this={knob}></span>
  <span class="sw-marks sw-top" aria-hidden="true" bind:this={top}>{@render marks()}</span>
</span>

<style>
  /* 配色取自 Effort 拉条那一套（EffortPanel 的 --ui-slider-*）：凹槽比卡片深，填充是一层淡白，滑钮是暖灰的圆角方块。
     这里多一个「点亮」的滑钮色：离开 Standard 后滑钮换成正文色，槽里最亮的一块就是它。暗 = 默认，亮 = html[data-theme=light] */
  .sw {
    --sw-slot: rgb(26, 26, 25);
    --sw-fill: rgba(255, 255, 255, .2);
    --sw-knob: rgb(122, 121, 114);
    --sw-knob-on: rgb(244, 243, 238);
    --sw-knob-ink: rgb(26, 26, 25);
    --sw-knob-shadow: 0 1px 2px rgba(11, 11, 11, .36);
    --sw-ink: rgba(255, 255, 255, .42);
    --sw-ink-hover: rgba(255, 255, 255, .7);
    --cell: 22px; --pad: 2px; --h: 22px; --g: 14px; --r: 7px; --kr: 5px;
  }
  :global(html[data-theme="light"]) .sw {
    --sw-slot: rgb(237, 236, 232);
    --sw-fill: rgba(11, 11, 11, .1);
    --sw-knob: #fff;
    --sw-knob-on: rgb(38, 38, 36);
    --sw-knob-ink: #fff;
    --sw-knob-shadow: 0 0 0 1px rgba(11, 11, 11, .04), 0 1px 2px rgba(11, 11, 11, .1);
    --sw-ink: rgba(11, 11, 11, .36);
    --sw-ink-hover: rgba(11, 11, 11, .68);
  }
  @media (pointer: coarse) { .sw { --cell: 30px; --pad: 3px; --h: 28px; --g: 16px; --r: 9px; --kr: 6px; } }

  .sw { position: relative; flex: none; display: block; box-sizing: border-box; overflow: hidden;
    width: calc(var(--n) * var(--cell) + 2 * var(--pad)); height: var(--h); padding: var(--pad); border-radius: var(--r);
    background: var(--sw-slot); touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; }
  .sw-fill { position: absolute; inset: 0; background: var(--sw-fill); opacity: 0; pointer-events: none; }
  .sw-marks { position: absolute; inset: var(--pad); display: flex; }
  .sw-mark { width: var(--cell); height: 100%; display: grid; place-items: center; color: var(--sw-ink); transition: color 120ms cubic-bezier(.165, .84, .44, 1); }
  .sw-mark :global(svg) { display: block; width: var(--g); height: var(--g); }
  @media (hover: hover) { .sw-mark:hover { color: var(--sw-ink-hover); } }
  .sw-knob { position: absolute; left: var(--pad); top: var(--pad); bottom: var(--pad); width: var(--cell); border-radius: var(--kr);
    background: var(--sw-knob); box-shadow: var(--sw-knob-shadow); transform-origin: 0 50%; will-change: transform; pointer-events: none; }
  .sw-knob::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--sw-knob-on); opacity: var(--on, 0); }
  .sw-top { pointer-events: none; clip-path: inset(0 100% 0 0); }
  .sw-top .sw-mark { color: var(--sw-knob-ink); transition: none; }
  /* 印在滑钮上的那一层线加粗一档，在亮底上站得住 */
  .sw-top :global(.ln) { stroke-width: .3px; }
  .sw-top :global(.two .ln) { stroke-width: .5px; }
</style>
