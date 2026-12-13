// 列表 FLIP：照 wsMotion 的 M.flip（同一套弹簧、同一种「上一次没滑完从看得见的位置接着滑」），差别两处：
//   ① 关键帧里只有 transform，不带 transform-origin——带了整段动画就退回主线程跑，
//      同一刻合成线程上的别的动画（槽里新长出的按钮、提示条）在手机主线程忙时就和它错开。只做平移，原点无所谓。
//   ② lift：指定的那一项（市场卡片飞进「已安装」）路上托起一点，托起和平移在同一段动画里，不另起一段 scale。
import { flushSync } from 'svelte';
import { M } from '../../../lib/files/wsMotion.js';

/**
 * collect() 返回要追踪的元素（按 key 认「同一个东西」，默认 data-fk），mutate() 里改状态（这里 flushSync 落到 DOM）。
 * 留下来的从旧位置滑到新位置；新来的交给 enter(el, j)；走掉的交给 exit(旧节点, 旧矩形, j)。
 */
export function flip(collect, mutate, { key = (el) => el.dataset.fk, spring = 'soft', enter, exit, lift = '' } = {}) {
  const before = new Map();
  for (const el of collect()) if (el.isConnected) before.set(key(el), { el, r: el.getBoundingClientRect() });
  mutate();
  try { flushSync(); } catch {}
  const res = { moved: [], entered: [], left: [] }, seen = new Set();
  const els = [...collect()];
  for (const el of els) el.getAnimations().forEach((a) => { if (a.__flip) a.cancel(); });
  // 先把新位置全量完，再统一起动画（边量边动的话，后量的会把先动的那一段算进去）
  const jobs = [];
  for (const el of els) {
    const k = key(el);
    seen.add(k);
    const b = before.get(k);
    if (!b) res.entered.push(el);
    else jobs.push({ el, k, b, a: el.getBoundingClientRect() });
  }
  for (const { el, k, b, a } of jobs) {
    const dx = b.r.left - a.left, dy = b.r.top - a.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    res.moved.push(el);
    const frames = k === lift
      ? [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: `translate(${(dx * 0.5).toFixed(2)}px, ${(dy * 0.5).toFixed(2)}px) scale(1.025)`, offset: 0.4 }, { transform: 'none' }]
      : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }];
    const an = M.play(el, frames, k === lift ? { duration: 720, easing: M.EA.std, fill: 'backwards' } : { spring, fill: 'backwards' });
    if (an) an.__flip = true;
  }
  for (const [k, b] of before) if (!seen.has(k)) res.left.push(b);
  if (enter) res.entered.forEach((el, j) => enter(el, j));
  if (exit) res.left.forEach((b, j) => exit(b.el, b.r, j));
  return res;
}
