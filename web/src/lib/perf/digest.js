// 性能监控 · 整理采到的东西（纯函数，单测 digest.test.js）。
// 进记录的只有代码位置、动画名、元素的标签与类名：地址里的参数、图片链接、文字内容一律不留。

/** 产物文件名：https://…/assets/app-main-Ab12.js?x=1 → app-main-Ab12.js；页面里的内联脚本 → index.html；认不出回 '' */
export function fileOf(url) {
  const s = String(url || '').split(/[?#]/)[0];
  if (!s || /^(blob|data):/.test(s)) return s ? s.slice(0, 4) : '';
  const f = s.slice(s.lastIndexOf('/') + 1);
  return (f || 'index.html').slice(0, 60);
}

/** 长帧里触发脚本的那个东西：'IMG[src=https://…?token=…].onload' 只留 'IMG[src].onload'。地址里自己也可能有方括号，截到最后一个；元素 id 里可能有会话号，不要 */
export const invokerOf = (s) => String(s || '').replace(/\[src=(.*\]|.*$)/, '[src]').replace(/https?:\/\/\S+/g, (u) => fileOf(u)).replace(/#[^.\s[]+/g, '').slice(0, 60);

/** 元素叫什么：标签 + 前两个类名（svelte 生成的 s- / svelte- 类不要） */
export function nameOf(el) {
  if (!el?.tagName) return '';
  const cls = [...(el.classList || [])].filter((c) => !/^(svelte-|s-)/.test(c)).slice(0, 2);
  return (el.tagName.toLowerCase() + cls.map((c) => '.' + c).join('')).slice(0, 60);
}

/** 调用栈里第一个不是监控自己的位置：'    at fn (https://…/a.js:1:234)' → 'a.js:1:234' */
export function callerOf(stack, skip = 2) {
  const lines = String(stack || '').split('\n').slice(skip);
  for (const l of lines) {
    const m = /\(?((?:https?|file|capacitor):[^\s()]+):(\d+):(\d+)\)?\s*$/.exec(l);
    if (m) return `${fileOf(m[1])}:${m[2]}:${m[3]}`;
  }
  return '?';
}

/** 合成线程自己就能播、不必每帧惊动网页主线程的属性 */
const CHEAP = new Set(['transform', 'translate', 'rotate', 'scale', 'opacity', 'filter', 'backdropFilter', 'offset', 'computedOffset', 'easing', 'composite']);
/** 一个动画动了哪些要主线程逐帧算的属性 */
export const costlyProps = (frames) => [...new Set((frames || []).flatMap((f) => Object.keys(f)))].filter((p) => !CHEAP.has(p)).slice(0, 4);

/** 按键累加，取最大的几个 */
export function tally() {
  const m = new Map();
  return {
    add(key, ms = 0) { const x = m.get(key); if (x) { x.n++; x.ms += ms; if (ms > x.max) x.max = ms; } else if (m.size < 200) m.set(key, { n: 1, ms, max: ms }); },
    get size() { return m.size; },
    /** [[键, 次数, 合计毫秒, 最长一次], …] */
    top(k, by = 'ms') { return [...m].sort((a, b) => b[1][by] - a[1][by]).slice(0, k).map(([key, v]) => [key, v.n, Math.round(v.ms * 10) / 10, Math.round(v.max)]); },
    clear() { m.clear(); },
  };
}

/** 一张长帧拆成几块：脚本、样式与布局（含脚本里被迫当场算的）、绘制前后剩下的 */
export function splitFrame(e) {
  const scripts = e.scripts || [];
  const js = scripts.reduce((a, s) => a + (s.duration || 0), 0);
  const forced = scripts.reduce((a, s) => a + (s.forcedStyleAndLayoutDuration || 0), 0);
  const style = e.styleAndLayoutStart ? Math.max(0, e.startTime + e.duration - e.styleAndLayoutStart) : 0;
  return { js: Math.max(0, js - forced), layout: forced + style, rest: Math.max(0, e.duration - js - style) };
}
