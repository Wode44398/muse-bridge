// 直达、搜索跳过来以后，把那一行摆到眼前并亮一下（加 data-hit，画法在 compat.css，不靠哪个控件）。
// 目标行可能晚到（面板懒加载、数据没回来），上面的内容也还在长：等它出现，出现后滚到视野上方三分之一处，
// 内容撑高时接着对齐；用户一动手就停。
import { landingTop } from '../../components/admin/landing.js';

const WAIT = 5000, HOLD = 4000, FLASH = 1600;
const TAKEN = ['pointerdown', 'wheel', 'touchstart', 'keydown'];

/**
 * @param {HTMLElement} box 滚动容器
 * @param {string} id 行 id，或本页某一节的 id
 * @returns {() => void} 提前收掉
 */
export function land(box, id) {
  const sel = `[data-row="${CSS.escape(id)}"], [data-sec="${CSS.escape(id)}"]`;
  let ro = null, mo = null, node = null, wait = 0;
  /** @type {ReturnType<typeof setTimeout>[]} */
  const timers = [];
  const align = () => {
    if (!node?.isConnected) return;
    const inset = (parseFloat(getComputedStyle(box).paddingTop) || 0) + box.clientHeight / 3;
    box.scrollTop = landingTop({ scrollTop: box.scrollTop, boxTop: box.getBoundingClientRect().top, nodeTop: node.getBoundingClientRect().top, inset });
  };
  const hold = () => { ro?.disconnect(); for (const ev of TAKEN) window.removeEventListener(ev, hold, true); };
  const stop = () => { hold(); mo?.disconnect(); mo = null; timers.forEach(clearTimeout); node?.removeAttribute('data-hit'); };
  const found = () => {
    node = /** @type {HTMLElement | null} */ (box.querySelector(sel));
    if (!node) return false;
    mo?.disconnect(); mo = null; clearTimeout(wait);
    align();
    ro = new ResizeObserver(align);
    ro.observe(box.firstElementChild || box);
    node.removeAttribute('data-hit'); void node.offsetWidth; node.setAttribute('data-hit', '');
    timers.push(setTimeout(hold, HOLD), setTimeout(() => node?.removeAttribute('data-hit'), FLASH));
    return true;
  };
  for (const ev of TAKEN) window.addEventListener(ev, hold, { capture: true, passive: true });
  if (!found()) {
    mo = new MutationObserver(found);
    mo.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-row'] });
    wait = setTimeout(stop, WAIT); timers.push(wait);
  }
  return stop;
}
