<script module>
  // 进 Persistent 之前停在哪一档：锁定后再点 ∞ 回到那里。按型号记、跨弹层开关保留。
  const before = new Map();
</script>

<script>
  // 强度拉条（模型选择器上半截）。样子与特效照官方 Codex 桌面版的 PowerSlider：
  //   普通档一段：蓝色填充、4px 档点、28px 白色滑块（悬停 / 按下放大到 32）。
  //   Ultra：填充换成流动的紫蓝场（WebGL），档点隐去，几粒光点在里面游；拨进 Ultra 的那一下从滑块爆出一圈紫点、场从滑块往左铺开。
  //   Persistent：单独一格 ∞。拖过最后一档 80px（手机窄屏按离屏幕右缘的余量缩短）再撑住 1 秒才锁定（这一档会连续工作很久，不能一滑就进），撑住时 ∞ 一笔笔描出来、
  //     粒子往中间聚；锁定后滑块和 ∞ 融成一个圆，整条转深紫，粒子绕着轨道转。点 ∞ 直接进；停在 Persistent 时再点 ∞ 回到进来前那一档，
  //     往左拖 15px 以内只是被拽出来一点，过了才脱开。
  //   速度档：亮着的档点缩小往左飞走，一串光点从滑块底下往回流（Ultrafast 快一倍）。
  // 手感沿用自己的：1:1 跟手、按松手速度投射落档、真弹簧、左端橡皮筋、每过一档轻震，任何时候按住滑块都从它此刻的位置接着走。
  // 纯数学在 lib/codex/picker/slider-math.js 与 power-geometry.js（有单测），特效小件在 ./effort/。
  import { untrack, onDestroy } from 'svelte';
  import { fade } from 'svelte/transition';
  import { t } from '../../lib/i18n.js';
  import { codex, findModel, selectModel, effortLabel, speedOf, powerOf } from '../../lib/codex/store.svelte.js';
  import UltraToggle from './effort/UltraToggle.svelte';
  import { roll, reduced, EASE } from '../../lib/codex/motion.js';
  import { haptic } from '../../lib/codex/feedback.js';
  import { THUMB, clampRubber, nearestStop, liveIndex, springStep, settled, velocity, dotSwell } from '../../lib/codex/picker/slider-math.js';
  import { ORBIT, PULL, RETREAT_GAP, powerLayout, pullReach, pullDistance } from '../../lib/codex/picker/power-geometry.js';
  import SpeedPills from './SpeedPills.svelte';
  import { tiersOf, speedSvg } from '../../lib/speedTier.js';
  import MaxFill from './effort/MaxFill.svelte';
  import MaxParticles from './effort/MaxParticles.svelte';
  import FastParticles from './effort/FastParticles.svelte';
  import MaxBurst from './effort/MaxBurst.svelte';
  import Orbit from './effort/Orbit.svelte';
  import { INF_STROKE, INF_FILL } from './effort/infinity.js';

  // 松手吸附：ζ≈0.8，落定前轻轻过冲一点，像卡进槽里
  const SNAP = { k: 560, c: 38 };
  // 点轨道后追手指：临界阻尼，不过冲，追上就交给手指
  const CHASE = { k: 900, c: 60 };
  // 滑块并进 ∞ / 从 ∞ 弹出来（0..1 上的弹簧，ζ≈0.72）
  const JOIN = { k: 490, c: 32 };
  const RUBBER = 14;
  const VMAX = 2600;
  const still = reduced();

  const model = $derived(findModel(codex.model));
  const power = $derived(powerOf(model));
  const efforts = $derived(power.efforts);
  const normal = $derived(efforts.filter((e) => e !== ORBIT));
  const n = $derived(normal.length);
  const hasOrbit = $derived(n > 0 && efforts.includes(ORBIT));
  const total = $derived(n + (hasOrbit ? 1 : 0));
  // 速度档：型号能选的档与生效的档（codex.speed 是想要的档）
  const tiers = $derived(tiersOf(model?.speeds));
  const tier = $derived(speedOf(model));
  const canFast = $derived(tiers.length > 0);
  const fastOn = $derived(tier !== 'standard');
  const ultraOn = $derived(tier === 'ultrafast');
  const selOrbit = $derived(hasOrbit && power.effort === ORBIT);
  const selIdx = $derived(selOrbit ? n : Math.max(0, normal.indexOf(power.effort)));

  let root = $state(null);
  let W = $state(0);
  const lay = $derived(W > 0 && n > 0 ? powerLayout(W, hasOrbit ? [n, 1] : [n]) : null);
  const stops = $derived(lay ? lay.centers.slice(0, n) : []);
  const capX = $derived(hasOrbit && lay ? lay.centers[n] : NaN);
  const trackW = $derived(lay ? lay.widths[0] : 0);
  const tickPos = $derived(W > 0 ? stops.map((x) => x / W) : []);

  let trackEl = $state(null);
  let thumbEl = $state(null);
  let stretchEl = $state(null);
  let labelEl = $state(null);
  let capBaseEl = $state(null);
  let capDrawEl = $state(null);
  // 档点元素表只给逐帧改样式用：用动作登记，别做成响应式（拖动时每帧都在读）
  const dotEls = {};
  function regDot(node, key) {
    dotEls[key] = node;
    return {
      update(next) { if (dotEls[key] === node) delete dotEls[key]; key = next; dotEls[key] = node; },
      destroy() { if (dotEls[key] === node) delete dotEls[key]; },
    };
  }

  let pressed = $state(false);
  let ready = $state(false);
  let shown = $state(-1);          // 此刻显示的档（0..n，n = Persistent）：拖动中跟手指，落定后是目标档
  let orbitOn = $state(false);     // Persistent 的样子（往 ∞ 拉的时候也是）
  let capJoined = $state(false);   // ∞ 画成实线：已锁定或正停在 Persistent
  let thumbHover = $state(false);
  let burst = $state(0);           // 拨进 Ultra 的次数：>0 才爆闪、才铺开（打开弹层时本来就在 Ultra 不放）
  let fastPhase = $state('inactive');

  const effortAt = (i) => (i >= n ? ORBIT : normal[i]);
  const label = (i) => effortLabel(effortAt(i));
  const highlighted = $derived(power.checked || normal[shown] === 'ultra');
  const variant = $derived(highlighted ? 'max' : shown === n && hasOrbit ? 'orbit' : '');
  const isMax = $derived(!orbitOn && highlighted);

  function toggleUltra() {
    const checked = !power.checked;
    burst = checked && !orbitOn ? burst + 1 : 0;
    selectModel({ ultra: checked });
    haptic('click');
  }

  // 物理状态不进响应式：每帧都在变，只由 paint() 直接写到 DOM
  const S = {
    x: NaN, v: 0, target: NaN, tIdx: -1, mode: 'idle', user: false,
    px: 0, grab: 0, pid: -1, left: 0, scale: 1, edge: Infinity, samples: [], downX: 0, moved: false,
    raf: 0, last: 0, idx: -1, on: [], sw: [], w: 0, key: '',
    // Persistent：from = 'orbit'（按下时停在 Persistent）/ 'cap'（按在 ∞ 上、还没进）
    from: '', unlocked: false, pulling: false, pull: 0, hold: null, prog: 0, armed: false,
    base: NaN, join: 0, joinV: 0, retreat: 0, tint: 0,
  };
  // 给 Orbit 的共享状态（每帧写、它自己读）
  const O = { x: 0, w: 0, gap: 99, join: 0, prog: 0, tint: 0, wobble: 0, fast: false, off: false, render: null, wake: null };

  function setLabel(text, dir, instant = false) {
    if (!labelEl || labelEl.__roll === text) return;
    roll(labelEl, text, { align: 'left', dir, instant });
  }

  /** 改显示的档。user = 你拨的（拖、点、键盘）：拨进 Ultra 记一次爆闪，离开 Ultra 清零。 */
  function show(i, user, instant = false) {
    if (i === shown) { setLabel(label(i), 'up', true); return; }
    const prev = shown;
    shown = i;
    if (user) {
      const max = effortAt(i) === 'ultra';
      if (max && effortAt(prev) !== 'ultra') burst += 1;
      else if (!max) burst = 0;
    }
    setLabel(label(i), i < prev ? 'down' : 'up', instant || prev < 0);
  }

  /* ---------------- 绘制：只写 transform / 变量，不读布局 ---------------- */
  function paint() {
    if (!lay || !thumbEl) return;
    const x = S.x;
    if (orbitOn) {
      O.x = x; O.w = W; O.gap = capX - x; O.join = S.join; O.prog = S.prog; O.tint = S.tint; O.fast = fastOn;
      O.render?.();
      O.wake?.();
      paintCap();
      return;
    }
    // 刚离开 Persistent 时轨道层还在淡出：让它的填充跟着滑块走，别停在松手那一刻（比滑块靠右、露出方角）
    if (O.render) { O.x = x; O.render(); }
    const lo = stops[0], hi = stops[n - 1];
    thumbEl.style.transform = `translate3d(${(x - THUMB / 2).toFixed(2)}px,-50%,0)`;
    if (stretchEl) {
      // 橡皮筋：滑块顺着拉的方向轻轻拉长。右端有 ∞ 时拉过头走的是「往 Persistent 拉」，没有橡皮筋
      const over = x < lo ? lo - x : x > hi ? x - hi : 0;
      const k = over / RUBBER;
      stretchEl.style.transform = k > 0.002 ? `scale(${(1 + 0.12 * k).toFixed(4)},${(1 - 0.07 * k).toFixed(4)})` : '';
      stretchEl.style.transformOrigin = x < lo ? '100% 50%' : '0% 50%';
    }
    // 填充右沿落在滑块中心（被滑块盖住）；Ultra 的特效层反向挪回 90%，场几乎不跟着走、只有边在动
    const cut = Math.max(0, trackW - Math.min(trackW, Math.max(0, x)));
    trackEl?.style.setProperty('--cxs-cut', `${cut.toFixed(2)}px`);
    for (let i = 0; i < n; i++) {
      const el = dotEls[normal[i]];
      if (!el) continue;
      const sw = dotSwell(stops[i] - x);
      if (Math.abs((S.sw[i] ?? 1) - sw) > 0.004) { el.style.scale = sw > 1.001 ? sw.toFixed(3) : ''; S.sw[i] = sw; }
      const on = stops[i] <= x + 0.5;
      if (S.on[i] !== on) { el.classList.toggle('on', on); S.on[i] = on; }
    }
    const idx = liveIndex(Math.min(x, hi), stops, S.idx);
    if (idx !== S.idx) {
      const prev = S.idx;
      S.idx = idx;
      if (S.user && prev >= 0) {
        haptic('tick');
        // 拖动中标签跟着手指走；松手后的弹簧已经把标签定在目标档，路过中间档只震不改字
        if (S.mode === 'drag' || S.mode === 'chase') show(idx, true);
      }
    }
  }

  /** ∞：没锁定时实心底图按撑住进度淡到 0.3，描边按进度描出来。 */
  function paintCap() {
    if (!capBaseEl || !capDrawEl) return;
    const p = S.prog;
    capBaseEl.style.opacity = (p >= 0.18 ? 0.3 : 1 - (0.7 * p) / 0.18).toFixed(3);
    capDrawEl.style.strokeDashoffset = (100 * (1 - p)).toFixed(2);
    capDrawEl.style.visibility = p > 0 ? 'visible' : 'hidden';
  }

  /* ---------------- 每帧推进 ---------------- */
  function kick() {
    if (S.raf) return;
    S.last = performance.now();
    S.raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    S.raf = 0;
    if (!lay) return;
    const dt = Math.min(0.064, Math.max(0, (now - S.last) / 1000));
    S.last = now;
    let busy = false;
    if (S.mode === 'drag') {
      drag(now);
      busy = true;
    } else if (S.mode === 'chase') {
      const aim = clampX(S.px);
      const s = springStep(S, aim, CHASE, dt);
      S.x = s.x; S.v = s.v;
      // 追上了：交给手指，之后 1:1
      if (Math.abs(S.x - aim) < 0.6) { S.mode = 'drag'; S.grab = S.px - aim; S.x = aim; }
      busy = true;
    } else if (S.mode === 'spring') {
      const s = springStep(S, S.target, SNAP, dt);
      S.x = s.x; S.v = s.v;
      if (settled(S, S.target)) { S.x = S.target; S.v = 0; S.mode = 'idle'; S.user = false; } else busy = true;
    }
    if (orbitOn) busy = orbitStep(now, dt) || busy;
    paint();
    if (busy) S.raf = requestAnimationFrame(frame);
  }

  // 右端有 ∞ 时，追手指不越过最后一档（进 Persistent 只能拉或点）
  const clampX = (x) => (hasOrbit && x > stops[n - 1] ? stops[n - 1] : clampRubber(x, stops[0], stops[n - 1], RUBBER));

  function drag(now) {
    const hi = stops[n - 1];
    const dx = S.px - S.downX;
    if (Math.abs(dx) > 4) S.moved = true;
    if (S.from === 'cap') return;
    if (S.from === 'orbit' && !S.unlocked) {
      if (dx > -PULL.unlock) { S.retreat = Math.min(1, Math.max(0, -dx / PULL.unlock)); return; }
      // 脱开：滑块弹出来，接着按「往 Persistent 拉」处理——拉回去还得重新撑满 1 秒
      S.unlocked = true;
      S.retreat = 0;
      S.base = capX;
      haptic('tick');
      show(n - 1, true);
    }
    const fx = S.px - S.grab;
    if (hasOrbit && fx > hi) {
      const over = fx - hi;
      // 手指在「刚好拉到最后一档」时到屏幕右缘还剩多少：窄屏上拉不了 80px 就按这个缩短
      const dist = pullDistance(S.edge - S.grab - hi);
      S.pull = Math.min(1, over / dist);
      S.base = hi + pullReach(S.pull);
      if (!S.pulling) { S.pulling = true; setOrbit(true); }
      if (over <= dist - PULL.retreat) disarm();
      else if (over >= dist && S.hold == null && !S.armed) S.hold = now;
      return;
    }
    if (S.pulling) setOrbit(false);
    S.x = clampRubber(fx, stops[0], hi, RUBBER);
  }

  function disarm() {
    S.hold = null;
    S.prog = 0;
    // 撑满后又退回去：只是收回「松手就锁定」，不算重新拨进最后一档（不爆闪）
    if (S.armed) { S.armed = false; show(n - 1, false); }
  }

  /** Persistent 这边每帧：撑住计时、并进 / 弹出的弹簧、着色，最后算出滑块中心。返回还要不要下一帧。 */
  function orbitStep(now, dt) {
    let busy = false;
    if (S.hold != null && !S.armed) {
      S.prog = Math.min(1, (now - S.hold) / PULL.durationMs);
      if (S.prog >= 1) { S.armed = true; haptic('click'); show(n, true); }
      busy = true;
    }
    const joinT = S.pulling ? (S.armed ? 1 : 0) : 1;
    if (still) { S.join = joinT; S.joinV = 0; }
    else {
      const s = springStep({ x: S.join, v: S.joinV }, joinT, JOIN, dt);
      S.join = s.x; S.joinV = s.v;
      if (Math.abs(S.join - joinT) < 1e-3 && Math.abs(S.joinV) < 1e-2) { S.join = joinT; S.joinV = 0; } else busy = true;
    }
    // 着色：锁定后 0.14 秒转深紫；一脱开立刻褪掉
    const targetTint = joinT === 1 && !power.checked ? 1 : 0;
    if (S.tint !== targetTint) {
      S.tint = still || !joinT ? targetTint : targetTint ? Math.min(1, S.tint + dt / .14) : Math.max(0, S.tint - dt / .14);
      busy = true;
    }
    const gap = (capX - S.base) * (1 - S.join) + RETREAT_GAP * S.retreat;
    S.x = capX - gap;
    const cj = !S.pulling || S.armed;
    if (cj !== capJoined) capJoined = cj;
    return busy;
  }

  function setOrbit(on) {
    if (orbitOn === on) return;
    orbitOn = on;
    O.off = !on;
    if (on) {
      if (!Number.isFinite(S.base)) S.base = S.x;
      return;
    }
    S.join = 0; S.joinV = 0; S.tint = 0; S.retreat = 0; S.base = NaN;
    S.pulling = false; S.pull = 0; S.hold = null; S.prog = 0; S.armed = false;
    capJoined = false;
    // 轨道层还要淡出一会儿：透镜（那枚白圆）当场藏掉，否则它停在原地，和正在滑走的滑块成了两个
    O.render?.();
    paintCap();
  }

  /** 进 Persistent（点 ∞、键盘、别处改的）：滑块从此刻的位置沿弹簧飞进 ∞，填充跟着长过去。 */
  function enterOrbit(commit) {
    const prev = effortAt(shown >= 0 ? shown : selIdx);
    if (prev && prev !== ORBIT) before.set(codex.model, prev);
    setOrbit(false);
    S.base = S.x;
    S.mode = 'idle';
    S.v = 0;
    setOrbit(true);
    if (still) { S.join = 1; S.tint = power.checked ? 0 : 1; }
    show(n, !!commit);
    if (commit) haptic('click');
    kick();
    if (commit && power.effort !== ORBIT) selectModel({ effort: ORBIT });
  }

  /** 离开 Persistent：滑块从 ∞ 上出来（此刻的位置不变），之后由普通弹簧带到目标档。 */
  function leaveOrbit() {
    if (!orbitOn) return;
    setOrbit(false);
  }

  function reselect() {
    const back = before.get(codex.model);
    const i = normal.indexOf(back);
    leaveOrbit();
    settle(i >= 0 ? i : n - 1, true);
  }

  /** 落到第 idx 个普通档（松手、键盘、点轨道都走这里）；commit = 写回选择。 */
  function settle(idx, commit) {
    if (idx < 0 || idx >= n) return;
    S.target = stops[idx];
    S.tIdx = idx;
    S.user = true;
    show(idx, true);
    if (still) { S.x = S.target; S.v = 0; S.mode = 'idle'; paint(); S.user = false; }
    else { S.mode = 'spring'; kick(); }
    if (commit && normal[idx] !== power.effort) selectModel({ effort: normal[idx] });
  }

  /* ---------------- 指针 ---------------- */
  const localX = (e) => (e.clientX - S.left) / S.scale;
  function measure() {
    // 弹层进场时整体在缩放：按实际缩放比把屏幕坐标换回轨道坐标
    const r = root.getBoundingClientRect();
    S.left = r.left;
    S.scale = r.width / (root.offsetWidth || r.width) || 1;
    // 屏幕右缘换算成轨道坐标：往 Persistent 拉最远只能拉到这里
    const vw = window.visualViewport?.width || window.innerWidth || document.documentElement.clientWidth;
    S.edge = vw ? (vw - S.left) / S.scale : Infinity;
  }

  function onDown(e) {
    if (!lay || S.pid >= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    measure();
    S.pid = e.pointerId;
    try { root.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
    root.focus({ preventScroll: true });
    const lx = localX(e);
    S.px = lx; S.downX = lx; S.moved = false; S.unlocked = false; S.from = '';
    S.samples = [{ t: performance.now(), x: lx }];
    S.user = true;
    pressed = true;
    thumbHover = false;
    const onCap = hasOrbit && lx >= capX - THUMB / 2 - 3;
    if (orbitOn && !S.pulling) {
      if (onCap) { S.from = 'orbit'; S.mode = 'drag'; S.grab = lx - capX; kick(); return; }
      // 停在 Persistent 时按在轨道上：先脱开，滑块从 ∞ 出来追手指
      leaveOrbit();
    } else if (onCap) {
      S.from = 'cap'; S.mode = 'drag'; S.grab = 0; kick(); return;
    }
    if (Number.isFinite(S.x) && Math.abs(lx - S.x) <= THUMB / 2 + 4) {
      // 抓住滑块：从它此刻的位置接着走（弹簧到一半也一样），手指和滑块的相对位置保持不变
      S.mode = 'drag';
      S.grab = lx - S.x;
      S.v = 0;
    } else {
      S.mode = still ? 'drag' : 'chase';
      S.grab = 0;
      if (!Number.isFinite(S.v)) S.v = 0;
    }
    kick();
  }

  function onMove(e) {
    if (S.pid < 0) {
      if (e.pointerType !== 'mouse' || !root || orbitOn) return;
      measure();
      const h = Number.isFinite(S.x) && Math.abs(localX(e) - S.x) <= THUMB / 2 + 3;
      if (h !== thumbHover) thumbHover = h;
      return;
    }
    if (e.pointerId !== S.pid) return;
    const lx = localX(e);
    S.px = lx;
    const now = performance.now();
    S.samples.push({ t: now, x: lx });
    while (S.samples.length > 2 && now - S.samples[0].t > 120) S.samples.shift();
    kick();
  }

  function onUp(e, cancel = false) {
    if (S.pid < 0 || (e && e.pointerId !== S.pid)) return;
    const pid = S.pid;
    // 先清掉再放捕获：放捕获会同步派发 lostpointercapture，别让它再进来一次
    S.pid = -1;
    try { root?.releasePointerCapture(pid); } catch {}
    pressed = false;
    if (!lay) return;
    const from = S.from;
    S.from = '';
    if (from === 'cap') {
      S.mode = 'idle';
      if (!cancel && !S.moved) enterOrbit(true);
      return;
    }
    if (from === 'orbit' && !S.unlocked) {
      S.mode = 'idle';
      S.retreat = 0;
      if (!cancel && !S.moved) reselect();
      else kick();
      return;
    }
    if (S.pulling) {
      S.mode = 'idle';
      if (S.armed && !cancel) {
        // 撑满了：松手就锁定。来路记成最后一档——拉进来之前手指一路经过的最后一档就是它
        before.set(codex.model, normal[n - 1]);
        S.pulling = false; S.pull = 0; S.hold = null; S.prog = 0; S.armed = false;
        show(n, true);
        kick();
        if (power.effort !== ORBIT) selectModel({ effort: ORBIT });
        return;
      }
      setOrbit(false);
      S.x = stops[n - 1];
      S.v = 0;
      settle(n - 1, true);
      return;
    }
    const lo = stops[0], hi = stops[n - 1];
    const v = cancel ? 0 : Math.max(-VMAX, Math.min(VMAX, velocity(S.samples, performance.now())));
    let idx;
    if (S.mode === 'chase') idx = nearestStop(Math.min(hi, Math.max(lo, S.px)), v, stops);
    else {
      // 当前帧可能还没画：先把手指最后的位置落实
      S.x = clampRubber(S.px - S.grab, lo, hi, RUBBER);
      idx = nearestStop(S.x, v, stops);
      // 橡皮筋区里滑块比手指慢得多，带着手指的速度弹回去会过头
      S.v = S.x < lo || S.x > hi ? 0 : v;
    }
    settle(idx, true);
  }

  /* ---------------- 键盘、滚轮 ---------------- */
  const current = () => (orbitOn && !S.pulling ? n : S.mode === 'spring' ? S.tIdx : selIdx);

  function goTo(i) {
    const cur = current();
    if (i === cur) return;
    if (hasOrbit && i === n) { enterOrbit(true); return; }
    if (cur === n) leaveOrbit();
    settle(i, true);
  }

  function onKey(e) {
    if (!lay) return;
    const cur = current();
    let i;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowUp': i = cur + 1; break;
      case 'ArrowLeft': case 'ArrowDown': i = cur - 1; break;
      case 'PageUp': i = cur + 2; break;
      case 'PageDown': i = cur - 2; break;
      case 'Home': i = 0; break;
      case 'End': i = total - 1; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    const clamped = Math.max(0, Math.min(total - 1, i));
    if (clamped === cur) {
      // 到头了：朝墙轻轻撞一下再弹回，告诉你没有更多档
      if (!still && i !== cur && cur < n) {
        S.user = false;
        S.target = stops[cur];
        S.v = Math.sign(i - cur) * 420;
        S.mode = 'spring';
        kick();
      }
      return;
    }
    goTo(clamped);
  }

  // 触控板横扫 / 滚轮：攒够 30px 走一档；滚轮进不了 Persistent（得拉或点）
  const wheel = { acc: 0, at: 0 };
  function onWheel(e) {
    if (e.ctrlKey || !lay || total <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    let d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
    if (e.webkitDirectionInvertedFromDevice === true) d = -d;
    const px = e.deltaMode === 0 ? d : 30 * Math.sign(d);
    if (!px) return;
    if (e.timeStamp - wheel.at > 160 || Math.sign(px) !== Math.sign(wheel.acc)) wheel.acc = 0;
    wheel.at = e.timeStamp;
    wheel.acc += px;
    if (Math.abs(wheel.acc) < 30) return;
    const dir = Math.sign(wheel.acc);
    wheel.acc -= 30 * dir;
    const cur = current();
    const next = Math.max(0, Math.min(total - 1, cur + dir));
    if (next === cur || (hasOrbit && next === n)) { wheel.acc = 0; return; }
    haptic('tick');
    goTo(next);
  }
  $effect(() => {
    const el = root;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  /* ---------------- 外部变化：换模型、别处改了强度、尺寸变了 ---------------- */
  $effect(() => {
    const list = stops;
    const i = selIdx;
    const so = selOrbit;
    const key = efforts.join(',');
    if (!lay || !thumbEl) return;
    untrack(() => sync(list, i, so, key));
  });

  function sync(list, i, so, key) {
    const resized = S.w !== W;
    const remodel = S.key !== key;
    S.w = W;
    if (remodel) { S.key = key; S.on = []; S.sw = []; }
    if (S.mode === 'drag' || S.mode === 'chase') { paint(); return; }
    const first = !Number.isFinite(S.x);
    if (so) {
      if (first || resized || remodel || still) {
        setOrbit(false);
        S.x = S.base = capX; S.mode = 'idle'; S.v = 0;
        setOrbit(true);
        S.join = 1; S.tint = power.checked ? 0 : 1; capJoined = true;
        show(n, false, true);
        paint();
        if (!ready) requestAnimationFrame(() => { ready = true; });
        return;
      }
      if (!orbitOn) enterOrbit(false);
      else if (!S.pulling && S.tint !== (power.checked ? 0 : 1)) kick();
      return;
    }
    if (orbitOn && !S.pulling) leaveOrbit();
    const x = list[i];
    // 首次画、尺寸变了（转屏、弹层换宽）、减少动态效果：直接到位
    if (first || (resized && !remodel) || still) {
      S.x = S.target = x; S.tIdx = i; S.v = 0; S.mode = 'idle'; S.idx = i; S.user = false;
      show(i, false, true);
      paint();
      if (!ready) requestAnimationFrame(() => { ready = true; });
      return;
    }
    // 换了模型：档点挪位（CSS 过渡），滑块用同一条弹簧滑到新位置；不算你拨的，不震
    if (remodel) S.idx = liveIndex(Math.min(S.x, list[list.length - 1]), list, -1);
    if (!remodel && S.mode === 'spring' && S.target === x) return;
    show(i, false);
    if (S.mode === 'idle' && Math.abs(S.x - x) < 0.01) { paint(); return; }
    S.target = x;
    S.tIdx = i;
    S.user = false;
    S.mode = 'spring';
    kick();
  }

  // 只有一档 / 没有模型时也要让标签显示当前值
  $effect(() => {
    const text = n ? effortLabel(power.effort) : '';
    if (!labelEl || total > 1) return;
    untrack(() => setLabel(text, 'up', !labelEl.__roll));
  });

  $effect(() => {
    if (!root) return;
    W = root.offsetWidth;
    const ro = new ResizeObserver(() => { if (root) W = root.offsetWidth; });
    ro.observe(root);
    return () => { ro.disconnect(); if (S.raf) cancelAnimationFrame(S.raf); S.raf = 0; };
  });

  // 填充上的东西（Ultra 特效、光点）在 paint 里按 --cxs-cut 定位；它们后挂载，挂上时补画一次
  $effect(() => {
    void isMax; void fastOn; void orbitOn; void trackEl;
    untrack(() => paint());
  });

  /* ---------------- 速度 ---------------- */
  // 开关速度档时档点有一段进出场动画（官方节奏：开 1.2 秒、关 0.35 秒），之后才进稳态
  let fastPrev = null;
  let fastTm = 0;
  $effect(() => {
    const on = fastOn;
    untrack(() => {
      if (fastPrev === null || still) { fastPrev = on; fastPhase = on ? 'active' : 'inactive'; return; }
      if (on === fastPrev) return;
      fastPrev = on;
      fastPhase = on ? 'entering' : 'exiting';
      clearTimeout(fastTm);
      fastTm = setTimeout(() => { fastPhase = on ? 'active' : 'inactive'; }, on ? 1200 : 350);
    });
  });
  onDestroy(() => clearTimeout(fastTm));

  function onTier(next) {
    selectModel({ speed: next });
    haptic('tick');
  }

  /* ---------------- 进出场 ---------------- */
  function dotIn() {
    if (still) return { duration: 0 };
    return { duration: 260, delay: 60, css: (k) => `opacity:${k}` };
  }
  function dotOut() {
    if (still) return { duration: 0 };
    return { duration: 140, css: (k) => `opacity:${k}` };
  }
  function fastOut() {
    if (still) return { duration: 0 };
    return { duration: 120, css: (k) => `opacity:${k};transform:scale(${0.92 + 0.08 * k})` };
  }
  function boltOut() {
    if (still) return { duration: 0 };
    return { duration: 120, css: (k) => `opacity:${k};transform:scale(${0.7 + 0.3 * k})` };
  }
  function fastIn() {
    if (still) return { duration: 0 };
    return { duration: 300, easing: (k) => 1 - Math.pow(1 - k, 3), css: (k) => `opacity:${k};transform:scale(${0.86 + 0.14 * k})` };
  }
  // Ultra 的光点：开速度档时被「吹」向左边散掉，关掉时从右边一点滑回来
  function ptsOut() {
    if (still) return { duration: 0 };
    return {
      duration: 1550,
      css: (k, u) => {
        const ms = u * 1550;
        const x = ms < 200 ? 0 : Math.min(1, (ms - 200) / 1350);
        const xo = x * x;   // 渐快
        const o = ms < 1000 ? 1 : 1 - Math.min(1, (ms - 1000) / 550);
        return `transform:translateX(${(-110 * xo).toFixed(2)}px);opacity:${o.toFixed(3)}`;
      },
    };
  }
  function ptsIn() {
    if (still) return { duration: 0 };
    const back = fastPhase === 'exiting';
    return {
      duration: back ? 550 : 500,
      css: (k) => {
        const ms = k * (back ? 550 : 500);
        if (back) {
          const p = Math.min(1, Math.max(0, (ms - 50) / 500));
          return `transform:translateX(${(28 * (1 - (1 - Math.pow(1 - p, 2)))).toFixed(2)}px);opacity:${p.toFixed(3)}`;
        }
        const p = Math.min(1, Math.max(0, (ms - 150) / 350));
        return `opacity:${(p * p * (3 - 2 * p)).toFixed(3)}`;
      },
    };
  }
</script>

<div class="pk-top" class:split={power.split}>
  <b>{t('强度')}</b>
  <span class="sub roll" data-v={variant || undefined} bind:this={labelEl} aria-hidden={total > 1 ? 'true' : undefined}></span>
  {#if power.split}
    <UltraToggle checked={power.checked} ontoggle={toggleUltra} />
  {/if}
  {#if canFast}
    <span class="pk-speed" in:fastIn out:fastOut><SpeedPills {tiers} value={tier} onpick={onTier} /></span>
  {/if}
</div>

{#if total > 1}
  <div class="cxs-wrap" class:boost={power.checked}>
    <div
      bind:this={root}
      class="cxs"
      class:ready
      data-press={pressed ? '' : undefined}
      data-thumb-hover={thumbHover ? '' : undefined}
      data-orbit={orbitOn ? '' : undefined}
      data-max={isMax ? '' : undefined}
      data-fast={fastOn ? '' : undefined}
      data-fast-phase={fastPhase}
      role="slider"
      tabindex="0"
      aria-label={t('推理强度')}
      aria-orientation="horizontal"
      aria-valuemin="0"
      aria-valuemax={total - 1}
      aria-valuenow={shown < 0 ? selIdx : shown}
      aria-valuetext={label(shown < 0 ? selIdx : shown)}
      style="--cxs-spring:{EASE.snap};--cxs-press:{EASE.pop}"
      onpointerdown={onDown}
      onpointermove={onMove}
      onpointerleave={() => { if (S.pid < 0) thumbHover = false; }}
      onpointerup={(e) => onUp(e)}
      onpointercancel={(e) => onUp(e, true)}
      onlostpointercapture={(e) => onUp(e, true)}
      onkeydown={onKey}
    >
      <div class="cxs-track" bind:this={trackEl} style="width:{trackW}px">
        <span class="cxs-range">
          {#if isMax}
            <span class="cxs-maxfx" transition:fade={{ duration: still ? 0 : 300 }}>
              <MaxFill reveal={!still && burst > 0} {still} />
              {#if !still && !fastOn}
                <span class="cxs-maxpts" in:ptsIn out:ptsOut><MaxParticles /></span>
              {/if}
            </span>
          {/if}
        </span>
        {#if fastOn && !still}
          <span class="cxs-fastclip" in:fade={{ duration: isMax ? 250 : 80 }} out:fade={{ duration: isMax ? 300 : 250, delay: isMax ? 100 : 0 }}>
            <FastParticles startPercent={ready && total > 1 ? (Math.max(0, shown) / (total - 1)) * 100 : 0} speed={ultraOn ? 2 : 1} />
          </span>
        {/if}
        {#each normal as e, i (e)}
          <span class="cxs-tick" style="transform:translate3d({stops[i] ?? 0}px,0,0)" in:dotIn out:dotOut>
            <i class="cxs-dot" use:regDot={e}></i>
          </span>
        {/each}
      </div>

      {#if orbitOn && lay}
        <span class="cxs-orbit" out:fade={{ duration: still ? 0 : 200 }}><Orbit {O} ticks={tickPos} {still} /></span>
      {/if}

      {#if hasOrbit && lay}
        <span class="cxs-cap" class:sel={orbitOn} style="transform:translate3d({capX - THUMB / 2}px,-50%,0)" aria-hidden="true">
          {#if capJoined}
            <svg class="inf" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path pathLength="100" d={INF_STROKE} /></svg>
          {:else}
            <svg class="inf" viewBox="0 0 16 16" bind:this={capBaseEl}><path fill="currentColor" d={INF_FILL} /></svg>
            <svg class="inf draw" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="100 100" bind:this={capDrawEl}><path pathLength="100" d={INF_STROKE} /></svg>
          {/if}
        </span>
      {/if}

      <span class="cxs-thumb" bind:this={thumbEl} aria-hidden="true">
        <span class="cxs-stretch" bind:this={stretchEl}>
          <span class="cxs-spring">
            <span class="cxs-knob">
              {#if fastOn && !ultraOn}<span class="cxs-bolt" in:fastIn out:boltOut>{@html speedSvg('fast')}</span>{/if}
              {#if ultraOn}<span class="cxs-bolt" in:fastIn out:boltOut>{@html speedSvg('ultrafast')}</span>{/if}
            </span>
          </span>
        </span>
        {#if !still && isMax && burst > 0}
          {#key burst}<MaxBurst />{/key}
        {/if}
      </span>
    </div>
  </div>
{:else}
  <p class="cxs-one">{n === 1 ? t('此模型仅有一档强度') : t('请先选择模型')}</p>
{/if}

<style>
  /* 颜色照官方默认主题：填充 blue-400、Ultra 紫 purple-400、Persistent 深紫 purple-700 */
  .cxs-wrap {
    --cxs-blue: #0285ff; --cxs-purple: #924ff7; --cxs-persist: #532d8d;
    --cxs-thumb-fg: #0d0d0d;
    position: relative; height: 32px; margin: 0 6px; padding: 2px 8px; display: flex; flex-direction: column; justify-content: center;
  }
  .cxs {
    position: relative; width: 100%; height: 28px;
    /* 拖动不让页面滚、不触发双击缩放；弹层里这一条本来就不需要竖向滚 */
    touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent; cursor: pointer; outline: 0;
  }
  .cxs[data-press] { cursor: grabbing; }

  .cxs-track {
    --cxs-cut: 100%;
    position: absolute; left: 0; top: 2px; height: 24px; border-radius: 12px; overflow: hidden;
    background: color-mix(in srgb, var(--fg) 10%, transparent);
    box-shadow: inset 0 0 0 .5px color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .cxs[data-orbit] .cxs-track { visibility: hidden; }
  .cxs-range {
    position: absolute; inset: 0; border-radius: 12px 0 0 12px; overflow: hidden;
    background: var(--cxs-blue); transform: translate3d(calc(-1 * var(--cxs-cut)), 0, 0); will-change: transform;
  }
  .cxs-maxfx { position: absolute; inset: 0; pointer-events: none; transform: translate3d(calc(.9 * var(--cxs-cut)), 0, 0); }
  .cxs[data-fast] .cxs-maxfx { transform: translate3d(var(--cxs-cut), 0, 0); }
  .cxs-maxpts { position: absolute; inset: 0; z-index: 3; pointer-events: none; }
  .cxs-fastclip { position: absolute; inset: 0; z-index: 4; pointer-events: none; clip-path: inset(0 var(--cxs-cut) 0 0); will-change: clip-path, opacity; }

  /* 档点：滑块左边（亮着的）是白 30%，右边是正文色 35% */
  .cxs-tick { position: absolute; left: 0; top: 50%; width: 4px; height: 4px; margin: -2px 0 0 -2px; z-index: 2; }
  .cxs-tick::before { content: ''; position: absolute; inset: -6px; }
  /* 换模型时档点挪到新位置；首次画好之前不过渡（不然会从左边飞进来） */
  .cxs.ready .cxs-tick { transition: transform calc(var(--k, 1) * 420ms) var(--cxs-spring); }
  .cxs-dot {
    display: block; width: 4px; height: 4px; border-radius: 50%;
    background: color-mix(in srgb, var(--fg) 35%, transparent);
    transition:
      background-color calc(var(--k, 1) * var(--dot-color-dur, 300ms)) cubic-bezier(.23, 1, .32, 1),
      opacity calc(var(--k, 1) * var(--dot-mode-dur, 200ms)) ease-in-out var(--dot-op-delay, 0s),
      filter 120ms ease,
      transform calc(var(--k, 1) * var(--dot-tf-dur, 120ms)) ease,
      translate calc(var(--k, 1) * var(--dot-tf-dur, 120ms)) linear;
  }
  .cxs[data-press] .cxs-dot { --dot-color-dur: 150ms; }
  .cxs-dot:global(.on) { background: color-mix(in srgb, #fff 30%, transparent); }
  @media (hover: hover) {
    .cxs:not([data-press]) .cxs-tick:hover .cxs-dot { filter: brightness(.85); transform: scale(2); }
  }
  /* Ultra：档点隐去，留出整片场 */
  .cxs[data-max]:not([data-fast]) { --dot-mode-dur: 400ms; --dot-op-delay: 100ms; --dot-tf-dur: 400ms; }
  .cxs[data-max]:not([data-fast]) .cxs-dot:global(.on) { opacity: 0; transform: scale(.75); }
  /* 速度档：亮着的档点缩小、往左飞走（开的时候有一段编排，之后是稳态） */
  .cxs[data-fast] .cxs-dot:global(.on) { opacity: 0; transform: scale(.75) translate(-85px); }
  .cxs[data-fast-phase="active"] .cxs-dot { --dot-mode-dur: 0s; --dot-tf-dur: 0s; }
  .cxs[data-fast-phase="entering"]:not([data-max]) .cxs-dot:global(.on) {
    animation:
      cx-fdot-scale calc(var(--k, 1) * .8s) cubic-bezier(.23, 1, .32, 1) both,
      cx-fdot-move calc(var(--k, 1) * 1.15s) 50ms ease-in-out both,
      cx-fdot-fade calc(var(--k, 1) * .5s) .7s ease-in-out both;
  }
  .cxs[data-fast-phase="exiting"]:not([data-max]) .cxs-dot:global(.on) {
    animation:
      cx-fdot-back-scale calc(var(--k, 1) * .35s) ease-in-out both,
      cx-fdot-back-move calc(var(--k, 1) * .35s) ease-out both,
      cx-fdot-in calc(var(--k, 1) * .2s) ease-in-out both;
  }
  @keyframes cx-fdot-scale { from { transform: scale(1); } to { transform: scale(.75); } }
  @keyframes cx-fdot-move { from { translate: 0; } to { translate: -85px; } }
  @keyframes cx-fdot-fade { from { opacity: 1; } to { opacity: 0; } }
  @keyframes cx-fdot-back-scale { from { transform: scale(.75); } to { transform: scale(1); } }
  @keyframes cx-fdot-back-move { from { translate: 10px; } to { translate: 0; } }
  @keyframes cx-fdot-in { from { opacity: 0; } to { opacity: 1; } }

  .cxs-orbit { position: absolute; inset: 0; z-index: 1; pointer-events: none; }

  /* ∞ 那一格：没进 Persistent 时是一枚白圆钮（和滑块同一套），进了以后白圆交给透镜画 */
  .cxs-cap {
    position: absolute; z-index: 3; left: 0; top: 50%; width: 28px; height: 28px; box-sizing: border-box;
    display: grid; place-items: center; border-radius: 50%;
    background: #fff; border: .5px solid var(--border-heavy);
    color: color-mix(in srgb, var(--cxs-thumb-fg) 60%, transparent);
  }
  .cxs-cap.sel { background: transparent; border-color: transparent; color: var(--cxs-persist); }
  .cxs-cap > .inf { grid-area: 1 / 1; width: 16px; height: 16px; display: block; }
  .cxs-cap > .draw { visibility: hidden; }

  .cxs-thumb { position: absolute; z-index: 4; left: 0; top: 50%; width: 28px; height: 28px; transform: translate3d(0, -50%, 0); will-change: transform; pointer-events: none; }
  .cxs[data-orbit] .cxs-thumb { opacity: 0; }
  .cxs-stretch { position: absolute; inset: 0; }
  .cxs-spring { position: absolute; inset: 0; transition: transform calc(var(--k, 1) * 380ms) var(--cxs-press); }
  .cxs[data-thumb-hover] .cxs-spring, .cxs[data-press] .cxs-spring { transform: scale(1.1429); }
  .cxs-knob {
    position: absolute; inset: 0; border-radius: 50%; display: grid; place-items: center;
    background: #fff; color: var(--cxs-thumb-fg); border: .5px solid var(--border-heavy);
    box-shadow: 0 0 2px rgb(0 0 0 / .1);
  }
  .cxs:focus-visible .cxs-knob { box-shadow: 0 0 0 2px var(--focus), 0 0 2px rgb(0 0 0 / .1); }
  .cxs:focus-visible[data-orbit] .cxs-cap { box-shadow: 0 0 0 2px var(--focus); }
  .cxs-bolt { position: absolute; inset: 0; display: grid; place-items: center; }
  .cxs-bolt :global(svg) { width: 12px; height: 12px; }
  .pk-speed { flex: none; display: inline-flex; }
  .pk-top.split b { flex: none; }
  .pk-top.split .sub { margin-right: auto; }
  .boost .cxs-cap.sel { color: var(--cxs-purple); }
  .boost .cxs-knob { box-shadow: 0 0 0 1px color-mix(in srgb, var(--cxs-purple) 58%, transparent), 0 1px 4px #532d8d26; }
  @container (max-width: 265px) { .pk-top.split b { display: none; } }
  .cxs-one { margin: 2px 0 4px; color: var(--fg3); font-size: 12px; }

  @media (prefers-reduced-motion: reduce) {
    .cxs.ready .cxs-tick, .cxs-spring, .cxs-dot { transition: none; }
  }
</style>
