// 样稿台的时钟：整页只有这一只表。
//
// 样稿里的动画来自四处：rAF 逐帧代码、performance.now、setTimeout 排的事件、CSS 过渡 / WAAPI 动画（浏览器按真实时间推进）。
// 慢放时只改其中几处，或同一帧里各回调拿到不同的时间，画面就在几只表之间错开一两帧：边缘来回跳、透光发颤。
//
// 两种状态：
// - 透传（1×、没在逐帧、没开卡顿仿真）：rAF 原样交给浏览器，时间戳只加一个固定偏移；动画由浏览器自己跑。
//   这样样稿在 1× 下的时序和正式版完全一样，时钟不添任何东西。
// - 接管（慢放、逐帧、卡顿仿真）：每帧只取一次时间 T，这一帧所有 rAF 回调都拿到同一个 T；
//   所有动画暂停，每帧把 currentTime 拨到 T 对应的位置；setTimeout / setInterval 按虚拟时间到期，在帧里触发。
//
// 卡顿仿真：手机主线程忙时，rAF 回调、计时器、主线程动画（布局、绘制类属性）一起停，合成线程动画（transform / opacity / filter）照走。
// 同一个画面如果分给两边驱动，这时就会撕开。这正是要在样稿阶段暴露的问题。
//
// 必须先于页面里的任何脚本装上（构建时作为第一个 <script> 内联，检测时由 CDP 在文档创建时注入），
// 否则先加载的库会拿到原始的 rAF，绕过这只表。写成经典脚本、零依赖，就是为了能这样注入。
(function () {
  'use strict';
  const W = window;
  if (W.__demokitClock) return;

  const real = {
    raf: W.requestAnimationFrame.bind(W),
    caf: W.cancelAnimationFrame.bind(W),
    now: performance.now.bind(performance),
    setTimeout: W.setTimeout.bind(W),
    clearTimeout: W.clearTimeout.bind(W),
    setInterval: W.setInterval.bind(W),
    clearInterval: W.clearInterval.bind(W),
    dateNow: Date.now.bind(Date),
    random: Math.random,
  };
  const FRAME = 1000 / 60;
  // 自己发的 id 从这里起，和浏览器发的（从 1 递增）分开：clearTimeout 收到不是自己的 id 就交还给浏览器
  const ID0 = 1e9;

  // —— 虚拟时间 ——
  let scale = 1, manual = false, busy = false;
  let vBase = real.now(), rBase = vBase, vManual = 0;
  let mode = 'pass';                       // pass | live | manual
  const toV = (r) => (manual ? vManual : vBase + (r - rBase) * scale);
  const vnow = () => toV(real.now());
  const dateBase = real.dateNow() - real.now();
  performance.now = vnow;
  Date.now = () => Math.floor(dateBase + vnow());

  // 检测时要每次画面一样：?kitseed=N 把 Math.random 换成定种子的序列
  try {
    const seed = new URLSearchParams(location.search).get('kitseed') ?? W.__demokitSeed;
    if (seed != null && seed !== '') {
      let s = (Number(seed) >>> 0) || 1;
      Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    }
  } catch {}

  // —— 帧状态 ——
  let frameNo = 0, frame0 = 0, t0 = vnow(), curT = t0, inFrame = false, lastStalled = false;
  let stallUntil = -1, busyUntil = -1, stallIdx = 0, ranMain = false;
  let pattern = [25, 0, 17, 33, 0, 25, 8, 17, 0, 33, 25, 0, 17];   // 主线程每干完一帧活被扣住的虚拟毫秒（固定序列，逐帧看每次一样）
  let busyWindow = 700;
  let afterCallbacks = null;
  const listeners = new Set();

  // —— rAF ——
  let seq = ID0;
  const queue = new Map();                 // 接管时排着的回调：id → cb
  const passing = new Map();               // 透传时交给浏览器的：id → { cb, rid }
  function passOn(id, cb) {
    passing.set(id, { cb, rid: real.raf((ts) => { passing.delete(id); cb(toV(ts)); }) });
  }
  W.requestAnimationFrame = function requestAnimationFrame(cb) {
    const id = ++seq;
    if (mode === 'pass') passOn(id, cb);
    else { queue.set(id, cb); wake(); }
    return id;
  };
  W.cancelAnimationFrame = function cancelAnimationFrame(id) {
    if (id < ID0) return real.caf(id);
    const p = passing.get(id);
    if (p) { real.caf(p.rid); passing.delete(id); return; }
    queue.delete(id);
  };

  // —— 计时器：到期时间一律记虚拟时间 ——
  let tseq = ID0;
  const timers = new Map();                // id → { cb, args, due, every, rid }
  function armNative(id, t) {
    if (t.rid) real.clearTimeout(t.rid);
    t.rid = real.setTimeout(() => { t.rid = 0; fireTimer(id); }, Math.max(0, (t.due - vnow()) / scale));
  }
  function fireTimer(id) {
    const t = timers.get(id);
    if (!t) return;
    if (t.every != null) { t.due += Math.max(t.every, 4); if (mode === 'pass') armNative(id, t); }
    else timers.delete(id);
    try { t.cb.apply(W, t.args); } catch (e) { console.error(e); }
  }
  function addTimer(cb, ms, args, every) {
    if (typeof cb !== 'function') return real.setTimeout(cb, ms, ...args);   // 字符串形式不接管
    const id = ++tseq;
    const t = { cb, args, due: vnow() + Math.max(0, +ms || 0), every, rid: 0 };
    timers.set(id, t);
    if (mode === 'pass') armNative(id, t);
    else wake();
    return id;
  }
  W.setTimeout = function setTimeout(cb, ms, ...args) { return addTimer(cb, ms, args, null); };
  W.setInterval = function setInterval(cb, ms, ...args) { return addTimer(cb, ms, args, Math.max(0, +ms || 0)); };
  W.clearTimeout = W.clearInterval = function clearTimer(id) {
    if (id == null) return;
    if (id < ID0) { real.clearTimeout(id); return; }
    const t = timers.get(id);
    if (!t) return;
    if (t.rid) real.clearTimeout(t.rid);
    timers.delete(id);
  };
  function runTimers(T) {
    for (let guard = 0; guard < 2000; guard++) {
      let id = null, best = Infinity;
      for (const [k, t] of timers) if (t.due <= T && t.due < best) { best = t.due; id = k; }
      if (id == null) return;
      ranMain = true;
      fireTimer(id);
    }
  }

  // —— 动画：接管时全部暂停，按 T 拨 currentTime ——
  const managed = new Map();               // Animation → { at, ct, rate, comp, end }；at 为空 = 下一帧才算开始
  // 刚被拨到终点的动画个数。动画的 finish 事件只在浏览器真出一帧时派发（规范：update animations and send events 是渲染步骤的一部分），
  // Svelte 过渡靠 onfinish 接力、卸旧元素，逐帧时不等一帧真画面，下一步就看不到这些变化，重演结果还会随机器快慢不同
  let pendingFinish = 0;
  const COMP = new Set(['transform', 'opacity', 'filter', 'translate', 'rotate', 'scale', 'backdrop-filter', 'backdropFilter']);
  const META = new Set(['offset', 'computedOffset', 'easing', 'composite']);
  let exclude = '[data-kit-ui]';           // 样稿外框自己的控件不归这只表管
  const AP = typeof Animation !== 'undefined' ? Animation.prototype : null;
  const ctDesc = AP && Object.getOwnPropertyDescriptor(AP, 'currentTime');
  const getCT = (a) => { try { return ctDesc.get.call(a); } catch { return null; } };
  const setCT = (a, v) => { try { ctDesc.set.call(a, v); } catch {} };
  const orig = AP ? { pause: AP.pause, play: AP.play, finish: AP.finish } : {};

  function mine(a) {
    if (!a.effect) return false;
    if (a.timeline && a.timeline !== document.timeline) return false;   // 滚动驱动的动画不按时间走
    const t = a.effect.target;
    return !(exclude && t && t.closest && t.closest(exclude));
  }
  function onCompositor(a) {
    try {
      if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) return COMP.has(a.transitionProperty);
      const props = new Set();
      for (const k of a.effect.getKeyframes()) for (const p in k) if (!META.has(p)) props.add(p);
      for (const p of props) if (!COMP.has(p)) return false;
      return true;                         // 空关键帧（只占时长的延时）不画东西，算哪边都一样
    } catch { return false; }
  }
  function endOf(a) { try { return a.effect.getComputedTiming().endTime; } catch { return Infinity; } }
  function adopt(a) {
    if (managed.has(a) || !mine(a)) return;
    const ct = getCT(a);
    orig.pause.call(a);
    managed.set(a, { at: inFrame || manual ? curT : null, ct: ct ?? 0, rate: a.playbackRate || 1, comp: onCompositor(a), end: endOf(a) });
  }
  function sweep() {
    if (!document.getAnimations) return;
    let list;
    try { list = document.getAnimations(); } catch { return; }   // 顺带强制算一次样式：刚改的样式在这里起出 CSS 过渡
    for (const a of list) if (a.playState === 'running') adopt(a);
  }
  function advance(T, stalled) {
    for (const [a, r] of managed) {
      if (a.playState === 'idle' || (a.effect && a.effect.target && !a.effect.target.isConnected)) { managed.delete(a); continue; }
      if (stalled && !r.comp) continue;
      if (r.at == null) r.at = T;
      const ct = r.ct + (T - r.at) * r.rate;
      if (Number.isFinite(r.end) && (r.rate > 0 ? ct >= r.end : ct <= 0)) {
        managed.delete(a);
        try { orig.finish.call(a); pendingFinish++; } catch {}
        continue;
      }
      setCT(a, ct);
    }
  }
  function releaseAll() {
    const T = vnow();
    for (const [a, r] of managed) {
      if (r.at == null) r.at = T;
      const ct = r.ct + (T - r.at) * r.rate;
      try {
        if (Number.isFinite(r.end) && (r.rate > 0 ? ct >= r.end : ct <= 0)) { orig.finish.call(a); continue; }
        setCT(a, ct);
        orig.play.call(a);
        // CSS 里本来写着 animation-play-state: paused 的，别放跑
        if (typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation && a.effect.target) {
          const cs = getComputedStyle(a.effect.target);
          const names = cs.animationName.split(',').map((s) => s.trim());
          const states = cs.animationPlayState.split(',').map((s) => s.trim());
          const i = names.indexOf(a.animationName);
          if (i >= 0 && (states[i] || states[states.length - 1]) === 'paused') orig.pause.call(a);
        }
      } catch {}
    }
    managed.clear();
  }
  if (AP) {
    // 页面自己控制动画时让出来：自己暂停的就停着；play / reverse 之类之后按新的状态重新接过来
    AP.pause = function pause() { managed.delete(this); return orig.pause.call(this); };
    for (const m of ['play', 'reverse', 'updatePlaybackRate']) {
      const o = AP[m];
      if (!o) continue;
      AP[m] = function (...x) { managed.delete(this); const r = o.apply(this, x); if (mode !== 'pass' && this.playState === 'running') adopt(this); return r; };
    }
    for (const m of ['finish', 'cancel']) {
      const o = AP[m];
      if (o) AP[m] = function (...x) { managed.delete(this); return o.apply(this, x); };
    }
    Object.defineProperty(AP, 'currentTime', {
      configurable: true, enumerable: true, get: ctDesc.get,
      set(v) { setCT(this, v); const r = managed.get(this); if (r) { r.at = curTime(); r.ct = v ?? 0; } },
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...x) {
      const a = animate.apply(this, x);
      if (mode !== 'pass') adopt(a);      // 新建的 WAAPI 动画一出生就接过来，一刻也不让它按真实时间跑
      return a;
    };
  }
  const curTime = () => (manual ? vManual : inFrame ? curT : vnow());

  // —— 一帧 ——
  function frame(T) {
    frameNo++;
    curT = T;
    if (ranMain) { ranMain = false; stallUntil = busy && T < busyUntil ? T + pattern[stallIdx++ % pattern.length] : -1; }
    const stalled = busy && T < stallUntil;
    lastStalled = stalled;
    sweep();
    advance(T, stalled);
    if (!stalled) {
      inFrame = true;
      try {
        runTimers(T);
        if (queue.size) {
          ranMain = true;
          const cbs = [...queue.values()];
          queue.clear();                   // 回调里新请求的帧排到下一帧，和浏览器一样
          for (const cb of cbs) { try { cb(T); } catch (e) { console.error(e); } }
        }
        if (afterCallbacks) { try { afterCallbacks(); } catch (e) { console.error(e); } }
        sweep();                           // 回调里改样式新起的过渡：同一帧接过来，从 0 开始画
      } finally { inFrame = false; }
    }
    if (listeners.size) { const s = snapshot(); for (const fn of listeners) { try { fn(s); } catch {} } }
  }

  let pumpId = 0, guardId = 0;
  function pump(ts) {
    pumpId = 0;
    if (mode !== 'live') return;
    frame(toV(ts));
    pumpId = real.raf(pump);               // 接管期间每帧都转：受管动画要逐帧拨
  }
  function wake() { if (mode === 'live' && !pumpId) pumpId = real.raf(pump); }
  // 逐帧时浏览器照样出帧：页面上新冒出来的动画要立刻按住，否则它会按真实时间偷偷往前走
  function guard() { guardId = 0; if (mode !== 'manual') return; sweep(); guardId = real.raf(guard); }

  function apply() {
    const next = manual ? 'manual' : busy || scale !== 1 ? 'live' : 'pass';
    if (next === mode) { wake(); return; }
    const prev = mode;
    mode = next;
    if (prev === 'pass') {
      for (const [id, p] of passing) { real.caf(p.rid); queue.set(id, p.cb); }
      passing.clear();
      for (const t of timers.values()) if (t.rid) { real.clearTimeout(t.rid); t.rid = 0; }
      sweep();
    }
    if (next === 'pass') {
      if (pumpId) { real.caf(pumpId); pumpId = 0; }
      if (guardId) { real.caf(guardId); guardId = 0; }
      const cbs = [...queue]; queue.clear();
      for (const [id, cb] of cbs) passOn(id, cb);
      releaseAll();
      resyncIfIdle();
      for (const [id, t] of timers) armNative(id, t);
      return;
    }
    if (next === 'live') { if (guardId) { real.caf(guardId); guardId = 0; } wake(); }
    else { if (pumpId) { real.caf(pumpId); pumpId = 0; } if (!guardId) guardId = real.raf(guard); }
  }
  // 慢放过以后虚拟时间落后于真实时间。回到 1× 时如果没有东西在动，就把差补上，免得 performance.now 和事件时间戳长期对不上
  function resyncIfIdle() {
    if (passing.size || managed.size) return;
    const before = vnow();
    vBase = rBase = real.now();
    const d = vnow() - before;
    for (const t of timers.values()) t.due += d;
    t0 += d; curT += d;
  }

  function snapshot() {
    const now = manual ? vManual : mode === 'pass' ? vnow() : curT;
    return { mode, scale, manual, busy, t: Math.max(0, now - t0), now, frame: frameNo - frame0, stalled: lastStalled, queued: queue.size + passing.size, animating: managed.size, timers: timers.size };
  }
  function isIdle() {
    if (queue.size || passing.size || pendingFinish) return false;
    for (const r of managed.values()) if (Number.isFinite(r.end)) return false;
    // 一会儿就要到期的计时器（动作里用 setTimeout 分步演的后几步）也算「还在动」；常驻的 setInterval 不算
    const now = manual ? vManual : vnow();
    for (const t of timers.values()) if (t.every == null && t.due - now <= 1500) return false;
    return true;
  }

  // 让出一个宏任务：微任务（Svelte 的更新、await 的后续）和排队的事件（动画的 finish）都在这里跑完
  const mc = new MessageChannel();
  const waiting = [];
  mc.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
  const yieldTask = () => new Promise((r) => { waiting.push(r); mc.port2.postMessage(0); });
  // 逐帧走一步之后：有动画刚走完就等浏览器真出一帧，让 finish 事件派发出去（见 pendingFinish）
  async function afterStep() {
    await yieldTask();
    if (pendingFinish) { await new Promise((r) => real.raf(() => r())); pendingFinish = 0; await yieldTask(); }
  }

  const api = {
    FRAME,
    real,
    now: () => (manual ? vManual : vnow()),
    get state() { return snapshot(); },
    get mode() { return mode; },
    setScale(s) {
      s = +s || 1;
      if (!manual) { const v = vnow(); vBase = v; rBase = real.now(); }
      scale = s;
      apply();
    },
    setManual(on) {
      on = !!on;
      if (on === manual) return;
      if (on) { vManual = vnow(); manual = true; }
      else { vBase = vManual; rBase = real.now(); manual = false; }
      apply();
    },
    setBusy(on, opts = {}) {
      busy = !!on;
      if (Array.isArray(opts.pattern) && opts.pattern.length) pattern = opts.pattern.slice();
      if (opts.window != null) busyWindow = +opts.window;
      stallUntil = -1;
      apply();
    },
    // 一次动作的计时零点；卡顿仿真的窗口也从这里起
    mark() {
      t0 = manual ? vManual : inFrame ? curT : vnow();
      frame0 = frameNo;
      busyUntil = t0 + busyWindow; stallIdx = 0; stallUntil = -1; ranMain = false;
    },
    // 逐帧往前走一步（同步；要让微任务、事件跟上用 run()）
    step(ms = FRAME) {
      if (!manual) api.setManual(true);
      vManual += ms;
      frame(vManual);
    },
    // 逐帧走过一段虚拟时间，每帧之间让出一次宏任务
    async run(ms, { frame: f = FRAME, onFrame } = {}) {
      if (!manual) api.setManual(true);
      const n = Math.max(0, Math.round(ms / f));
      for (let i = 0; i < n; i++) { api.step(f); await afterStep(); if (onFrame) await onFrame(i + 1); }
    },
    // 走到没有东西在动为止（无限循环的动画、常驻的帧循环不算在内，最多走 maxMs）
    async settle(maxMs = 2000) {
      const was = busy; busy = false;
      if (!manual) api.setManual(true);
      await yieldTask();
      let idleRun = 0;
      for (let t = 0; t < maxMs; t += FRAME) {
        if (isIdle()) { if (++idleRun >= 3) break; } else idleRun = 0;
        api.step(); await afterStep();
      }
      busy = was;
    },
    // 逐帧模式下刚触发了动作：新起的动画立刻按在第 0 毫秒
    adopt() { if (mode !== 'pass') sweep(); },
    // 逐帧模式下刚触发了动作：在同一时刻先跑一轮 rAF 回调再出画面。浏览器里点击之后的第一帧也是先跑 rAF 回调、再画到屏幕上，
    // 不这样的话会截到一帧现实中不存在的画面（组件挂上了、还没在回调里摆好位置）
    flush() {
      if (mode !== 'manual') return;
      const n = frameNo;
      frame(vManual);
      frameNo = n;
    },
    idle: isIdle,
    yieldTask,
    onFrame(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setAfterCallbacks(fn) { afterCallbacks = fn || null; },
    setExclude(sel) { exclude = sel || ''; },
  };
  Object.defineProperty(W, '__demokitClock', { value: api, configurable: false, enumerable: false, writable: false });
})();
