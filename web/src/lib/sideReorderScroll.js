// 侧栏「拖项目块换位置」时保住列表的滚动位置（Claude / Codex / Antigravity 三个侧栏共用）。
//
// 拖起项目时各项目的会话行整体收起（只剩一行行项目，claude.ai 同款），列表一下子变短：滚动容器的 scrollTop
// 被浏览器钳到 0 附近，松手展开后不会自己回去——维护者：「鼠标稍微颤抖一下就触发了，然后再一松手就把列表滚动进度重置了」。
// 鼠标走的是 HTML5 原生拖拽，起拖门槛由浏览器定（几像素），手一抖就会拖起来。
//
// 做法：以「被拖的那一块」的标题行为锚——
//   · 收起后把列表滚到让它仍停在按下时的屏幕高度上：指针底下还是它自己，原地抖一下松手 = 落回原位、顺序不变；
//   · 展开后：顺序没变就回到拖之前的滚动位置（原样）；变了就让它停在松手时的屏幕高度上（落在哪看得见哪）。
// 另有 tremble(e)：松手点离起拖点不到 TREMBLE px 算手抖，调用方据此不改顺序（列表短、收起后锚对不回去时的兜底）。
//
// 用法（组件或 .svelte.js 里）：
//   const keep = createReorderScroll(() => 当前项目顺序的字符串);
//   起拖（鼠标 dragstart / 手指拿起）时 keep.begin(标题行元素, e)；
//   $effect.pre(() => keep.sync(projDragging))   —— pre：要在收起 / 展开改 DOM 之前量一次
import { tick, untrack } from 'svelte';

export const TREMBLE = 10;

function scrollParent(el) {
  for (let n = el?.parentElement; n && n !== document.body; n = n.parentElement) {
    let oy = '';
    try { oy = getComputedStyle(n).overflowY; } catch { continue; }
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight - n.clientHeight > 1) return n;
  }
  return null;
}
const topOf = (el) => el.getBoundingClientRect().top;
// 把列表滚到让 el 的上缘停在屏幕高度 y 上（滚不到就停在头 / 尾，浏览器自己钳）
function pin(sc, el, y) {
  if (!sc?.isConnected || !el?.isConnected) return;
  const d = topOf(el) - y;
  if (Math.abs(d) >= 0.5) sc.scrollTop += d;
}
// 收起 / 展开带过渡（会话行一段段退场 / 入场），列表高度要几百毫秒才定：这段时间里高度每变一次就再对齐一次。
// 高度没变而位置变了＝人在滚 / 贴边自动滚，不跟它抢。
const SETTLE_MS = 900;
function follow(job, align) {
  let lastH = -1;
  const t0 = performance.now();
  const step = () => {
    job.raf = 0;
    if (job.stop || !job.sc.isConnected) return;
    const h = job.sc.scrollHeight;
    if (h !== lastH) { lastH = h; align(); }
    if (performance.now() - t0 < SETTLE_MS) job.raf = requestAnimationFrame(step);
  };
  step();
}
const halt = (job) => { if (!job) return; job.stop = true; if (job.raf) cancelAnimationFrame(job.raf); job.raf = 0; };

export function createReorderScroll(order = () => '') {
  let pend = null;   // begin() 记下的、还没收起的那一次
  let live = null;   // 收起着的那一次
  let back = null;   // 展开后正在对齐的那一次
  let at = null;     // 起拖点（视口坐标）
  const ord = () => { try { return String(untrack(order)); } catch { return ''; } };
  return {
    begin(el, e = null) {
      const sc = el ? scrollParent(el) : null;
      pend = sc ? { sc, el, st0: sc.scrollTop, y0: topOf(el), ord: ord(), raf: 0, stop: false } : null;
      at = e && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : null;
    },
    sync(on) {
      if (on) {
        if (live || !pend) return;
        halt(back); back = null;
        const s = (live = pend);
        pend = null;
        tick().then(() => { if (live === s) follow(s, () => pin(s.sc, s.el, s.y0)); });
        return;
      }
      const s = live;
      live = null;
      if (!s) return;
      halt(s);
      at = null;
      const y = s.el.isConnected ? topOf(s.el) : null;   // 收起状态下它此刻在哪（松手处）
      const same = ord() === s.ord;
      const job = (back = { sc: s.sc, raf: 0, stop: false });
      tick().then(() => {
        if (back !== job) return;
        follow(job, same ? () => { job.sc.scrollTop = s.st0; } : () => { if (y != null) pin(s.sc, s.el, y); });
      });
    },
    tremble(e) {
      if (!at || !e || !(e.clientX || e.clientY)) return false;
      return Math.hypot(e.clientX - at.x, e.clientY - at.y) < TREMBLE;
    },
  };
}
