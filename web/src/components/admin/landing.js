// 打开某一页时直接落在页内某一块（设置里的「公网访问」→「运行与网络」页的公网访问卡）。
// 上面几块的数据是异步到的，会把目标往下推，所以布局变一次就重新对齐一次；用户一动手，或过了 HOLD_MS，就不再管。
const HOLD_MS = 4000;
const TAKEN = ['pointerdown', 'wheel', 'touchstart', 'keydown'];

/** 滚动量该改成多少：目标顶边对到滚动区顶边下方 inset 处。 */
export const landingTop = ({ scrollTop, boxTop, nodeTop, inset = 0 }) => Math.max(0, Math.round(scrollTop + nodeTop - boxTop - inset));

/** Svelte action。on 为假时什么都不做。 */
export function landing(node, on) {
  if (!on) return;
  let box = node.parentElement;
  while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (!box) return;
  // 手机的顶栏浮在滚动区上面，滚动区用上内边距让开它；落点照样要让开
  const inset = (parseFloat(getComputedStyle(box).paddingTop) || 0) + 8;
  // 不用 scrollIntoView：页面正从右侧推入，它会把外层 overflow:hidden 的容器也横向滚一截
  const align = () => { box.scrollTop = landingTop({ scrollTop: box.scrollTop, boxTop: box.getBoundingClientRect().top, nodeTop: node.getBoundingClientRect().top, inset }); };
  const ro = new ResizeObserver(align);
  ro.observe(node.parentElement);
  const stop = () => { ro.disconnect(); clearTimeout(timer); for (const ev of TAKEN) window.removeEventListener(ev, stop, true); };
  const timer = setTimeout(stop, HOLD_MS);
  for (const ev of TAKEN) window.addEventListener(ev, stop, { capture: true, passive: true });
  return { destroy: stop };
}
