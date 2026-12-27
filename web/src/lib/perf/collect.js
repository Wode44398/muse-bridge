// 性能监控 · 网页这半边：谁在要帧、哪些动画在放、哪段脚本把画面卡住。只有安卓 App 里开了监控才加载（watch.svelte.js）。
// 攒在内存里，由原生记录器每段来取一次（window.__perf.take()），时间以它为准；换画面时主动交上去。
//
// 不能让监控自己成为耗电的原因：长帧、慢点击由浏览器通知，没有就不花钱；帧回调只抽查三十来分之一；
// 动画清单十秒数一次，手指在动时往后推，页面在后台时停。
import { callerOf, costlyProps, fileOf, invokerOf, nameOf, splitFrame, tally } from './digest.js';

const SNAP_MS = 10_000, FIRST_MS = 2_500, CALM_MS = 800, MAX_ANIMS = 80, MAX_LIST = 12;
const SELF = fileOf(import.meta.url);

export function createCollector(win = window) {
  const doc = win.document, clock = win.performance, now = () => clock.now();
  let scene = '', self = 0;
  const scripts = tally(), slow = tally(), rafs = tally();
  let frames, worst, rafCalls, rafPicked, res, snap;
  function reset() {
    frames = { n: 0, ms: 0, js: 0, layout: 0, rest: 0 }; worst = null; rafCalls = 0; rafPicked = 0; res = 0;
    scripts.clear(); slow.clear(); rafs.clear();
  }
  reset();

  /* —— 长帧与慢操作 —— */

  function onFrame(e) {
    const s = splitFrame(e);
    frames.n++; frames.ms += e.duration;
    for (const k of ['js', 'layout', 'rest']) frames[k] += s[k];
    let main = null;
    for (const x of e.scripts || []) {
      if (fileOf(x.sourceURL) === SELF) continue;   // 被抽查的帧回调外面包着我们的一层，浏览器把它算在这个文件头上，指不到真正的人
      const key = `${invokerOf(x.invoker)}|${fileOf(x.sourceURL)}:${x.sourceCharPosition ?? -1}|${String(x.sourceFunctionName || '').slice(0, 40)}`;
      scripts.add(key, x.duration);
      if (!main || x.duration > main.ms) main = { key, ms: x.duration };
    }
    if (!worst || e.duration > worst.ms) worst = { ms: Math.round(e.duration), js: Math.round(s.js), layout: Math.round(s.layout), by: main?.key || '' };
  }
  const watchers = [];
  function watch(type, fn, opt) {
    try {
      if (!win.PerformanceObserver?.supportedEntryTypes?.includes(type)) return;
      const o = new win.PerformanceObserver((l) => { const a = now(); for (const e of l.getEntries()) fn(e); self += now() - a; });
      o.observe({ type, ...opt });
      watchers.push(o);
    } catch { /* 这个 WebView 不认这一种，少一样数据而已 */ }
  }

  /* —— 帧回调是谁要的 —— */

  // 每隔 20–50 次抽一次：间隔随机，不然两个轮流要帧的循环会一直只抽到其中一个
  const gap = () => 20 + Math.floor(Math.random() * 30);
  let until = gap(), nativeRaf = null;
  function patchRaf() {
    nativeRaf = win.requestAnimationFrame;
    const raw = nativeRaf.bind(win);
    const wrapped = function requestAnimationFrame(cb) {
      rafCalls++;
      if (--until > 0 || typeof cb !== 'function') return raw(cb);
      until = gap(); rafPicked++;
      const a = now(), who = callerOf(new Error().stack);
      self += now() - a;
      return raw((t) => { const b = now(); try { cb(t); } finally { rafs.add(who, now() - b); } });
    };
    win.requestAnimationFrame = wrapped;
    return () => { if (win.requestAnimationFrame === wrapped) win.requestAnimationFrame = nativeRaf; };
  }

  /* —— 屏上正在放的动画 —— */

  const propsOf = new Map();
  function visible(el, w, h) {
    if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < w && r.top < h;
  }
  function takeSnap() {
    const a = now(), by = new Map();
    let hidden = 0, total = 0;
    try {
      const w = win.innerWidth, h = win.innerHeight;
      for (const an of doc.getAnimations()) {
        if (an.playState !== 'running') continue;
        if (++total > MAX_ANIMS) continue;
        const el = an.effect?.target;
        if (!el || !visible(el, w, h)) { hidden++; continue; }
        // 脚本起的（WAAPI）没有名字，靠它挂在哪个元素上认
        const label = an.animationName || (an.transitionProperty ? 'transition' : an.id || 'script');
        const key = `${label}@${nameOf(el)}`;
        if (!propsOf.has(key) && propsOf.size < 300) propsOf.set(key, costlyProps(an.effect.getKeyframes?.()));
        by.set(key, (by.get(key) || 0) + 1);
      }
    } catch { /* 正在换页，元素没了 */ }
    let video = 0;
    for (const v of doc.querySelectorAll('video')) if (!v.paused && !v.ended) video++;
    snap = {
      total, hidden, video, ...(by.size > MAX_LIST || total > MAX_ANIMS ? { cut: 1 } : {}),   // cut：没列全，汇总时不能把没列出的当成「没有」
      dom: doc.getElementsByTagName('*').length,
      on: [...by].sort((x, y) => y[1] - x[1]).slice(0, MAX_LIST).map(([k, n]) => [k, n, (propsOf.get(k) || []).join(',')]),
    };
    self += now() - a;
  }
  let timer = 0, touched = -1e9;
  const onTouch = () => { touched = now(); };
  function later(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (doc.hidden) return;                                        // 回到前台由 onVisible 接着排
      if (now() - touched < CALM_MS) return later(CALM_MS);          // 正在操作：别在这时候插一次强制布局
      takeSnap(); later(SNAP_MS);
    }, ms);
  }
  const onVisible = () => {
    if (!doc.hidden) return later(FIRST_MS);
    clearTimeout(timer);
    rafCalls = 0; rafPicked = 0; rafs.clear();   // 原生那边这一段已经收尾：留着会算到回来后的那一段头上，每秒次数就虚高了
  };

  /* —— 交给原生 —— */

  function take() {
    const out = { raf: { n: rafCalls, picked: rafPicked, by: rafs.top(8, 'n') } };
    if (frames.n) out.long = { ...Object.fromEntries(Object.entries(frames).map(([k, v]) => [k, Math.round(v)])), by: scripts.top(8), worst };
    if (slow.size) out.slow = slow.top(5, 'max');
    if (snap) out.anim = snap;
    if (res) out.res = res;
    const mem = clock.memory?.usedJSHeapSize;
    if (mem) out.heap = Math.round(mem / 1048576);
    out.self = Math.round(self * 10) / 10;
    self = 0;
    reset();
    return out;
  }

  let unpatch = null;
  return {
    start() {
      if (unpatch) return;
      unpatch = patchRaf();
      watch('long-animation-frame', onFrame);
      // 从碰到屏幕到画面有反应超过 100 毫秒的操作
      watch('event', (e) => { if (e.interactionId || e.name === 'pointerdown') slow.add(`${e.name}@${nameOf(e.target)}`, e.duration); }, { durationThreshold: 104 });
      watch('resource', () => { res++; });
      doc.addEventListener('visibilitychange', onVisible);
      win.addEventListener('pointerdown', onTouch, { capture: true, passive: true });
      win.addEventListener('touchmove', onTouch, { capture: true, passive: true });
      win.__perf = { take };
      later(FIRST_MS);
    },
    /** 换了画面。返回上一种画面攒下的数据；没变回 null */
    enter(next) {
      if (next === scene) return null;
      scene = next;
      const out = take();
      snap = null;
      if (!doc.hidden) later(FIRST_MS);
      return out;
    },
    take, takeSnap,
    stop() {
      unpatch?.(); unpatch = null;
      for (const o of watchers.splice(0)) o.disconnect();
      clearTimeout(timer);
      doc.removeEventListener('visibilitychange', onVisible);
      win.removeEventListener('pointerdown', onTouch, { capture: true });
      win.removeEventListener('touchmove', onTouch, { capture: true });
      if (win.__perf?.take === take) delete win.__perf;
    },
  };
}
