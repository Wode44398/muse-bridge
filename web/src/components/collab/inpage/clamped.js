// 量「收起着的正文有没有被截断」（往来卡的「展开」给不给）。全页一起量：先全部读完再统一回写。
// 不能一挂上就各量各的：子节点的 action 先于父节点跑，那时对话列表还没给屏幕外的轮次加上「跳过渲染」，读一次高度就把整段对话
// 全量排一遍，十几张卡交替着来几次，手机上切进工作组的会话会卡死十几秒。
// 也不能等到下一帧才量：各页切会话、加载更早之后在 tick() 之后定一次滚动位置，「展开」晚到会把正在看的内容顶走。
// 所以挂上时排进微任务（这一轮刷新做完、tick() 的等待者醒来之前），之后的宽度与内容变化交给共用的 ResizeObserver。
import { flushSync } from 'svelte';

const subs = new WeakMap();   // 节点 → 回写函数
const fresh = new Set();      // 刚挂上、还没量过的
let ro = null;

// 屏幕外被跳过渲染的（content-visibility）不量：读它会逼浏览器把那一段排出来。露出来时观察器会响
const shown = (n) => n.isConnected && (!n.checkVisibility || n.checkVisibility({ contentVisibilityAuto: true }));

function measure(nodes) {
  const got = [];
  for (const n of nodes) {
    const cb = subs.get(n);
    // 展开着的不量：没有截断可言，上一次的结论留着
    if (cb && n.classList.contains('clamp') && shown(n)) got.push([cb, n.scrollHeight > n.clientHeight + 1]);
  }
  for (const [cb, over] of got) cb(over);
}

function first() {
  const nodes = [...fresh];
  fresh.clear();
  measure(nodes);
  flushSync();   // 当场把「展开」插好，紧接着醒来的 tick() 等待者量到的就是终值
}

/** Svelte action：节点的尺寸或内容变了就回报 onmeasure(有没有被截断)。 */
export function clamped(node, onmeasure) {
  ro ||= new ResizeObserver((es) => measure(es.map((e) => e.target)));
  subs.set(node, onmeasure);
  if (!fresh.size) queueMicrotask(first);
  fresh.add(node);
  ro.observe(node);
  // 收起着时内容变了、盒子高度可能不变，观察器不会响：重新挂一次，让它在下一次排完版后回报
  const mo = new MutationObserver(() => { ro.unobserve(node); ro.observe(node); });
  mo.observe(node, { childList: true, characterData: true, subtree: true });
  return {
    update(fn) { subs.set(node, fn); },
    destroy() { mo.disconnect(); ro.unobserve(node); subs.delete(node); fresh.delete(node); },
  };
}
