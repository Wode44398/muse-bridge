// 玻璃头一次露面有三笔一次性的开销：位移图现算、画布首次分配、投影和滤镜的着色器首次编译（冷启动后加起来两三百毫秒，
// 正好落在弹出的头两帧）。这里登记一场排练，等页面闲下来先付掉（lib/liquid/warm.js：没人碰、没有动画才演，一碰就收手）。
// 演的就是 slab 本身、放在它真正露面的位置，只是每一层都淡到差不多一个色阶：着色器按画法编，换替身画不出同一批。
import { warmAct } from '../../lib/liquid/warm.js';
import { env } from './env.svelte.js';
import { slab } from './slab.js';

const FAINT = 0.004;      // 合成器跳过不透明度为 0 的层，得留一点点

/** name：哪一处的玻璃。size()：slab.fit 的四个参数；at：露面的位置（样式）。返回注销函数。明暗、原生壁纸换了要重新登记 */
export function rehearseSlab(name, size, at) {
  const key = `notice|${name}|${env.dark ? 'dark' : 'light'}|${env.native ? 'native' : 'web'}`;
  return warmAct(key, () => document.body, function* () {
    if (env.native && !env.still) return false;      // 定格图还没到，这时画的是纯色底，不是真露面时的那一套
    const [w, h, r, ref] = size(), host = document.createElement('div');
    Object.assign(host.style, { position: 'fixed', width: '0', height: '0', zIndex: '340', pointerEvents: 'none', ...at });
    host.setAttribute('aria-hidden', 'true'); document.body.append(host);
    const g = slab(host);
    try {
      g.fit(w, h, r, ref); g.look(env);
      for (const e of host.children) e.style.opacity = FAINT;      // 写在每一层自己身上：外层带不透明度的话滤镜采不到页面
      yield;
      // 一滴 → 摊到一半（带弓起）→ 停稳的卡，和真露面时走的画法一样
      for (const [k, bow] of [[0, 0], [0.5, 2], [1, 0]]) {
        const hw = (ref + (w - ref) * k) / 2, o = host.getBoundingClientRect();
        g.draw({ sh: { box: [w / 2, ref / 2, hw, ref / 2], bow: [bow, bow, -bow, -bow], touch: [0, 0, 0] }, r: k < 1 ? ref / 2 : r, origin: { x: o.left, y: o.top }, lift: 0.8, gain: 1 });
        yield; yield;
      }
    } finally { g.destroy(); host.remove(); }
  }).off;
}
