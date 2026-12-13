// 工作空间 · 桌面版工具栏的搜索：一枚圆钮拉成胶囊。只管物理和形状，不碰 DOM（fdLiquid.svelte.js 负责摆放与绘制）。
//   形状从头到尾是一条干净的胶囊（高 32、两端正半圆）：拉开途中让左端鼓成水滴、身体变细，读起来像根骨头，不像输入框。
//   展开：宽度弹簧 k340 ζ.82，到位只过冲一两像素再落定；宽过 110px 时 × 淡入长出来；占位字跟着宽度显出来，右边那一截留给 ×。
//   收起：字和 × 先回去，约 40ms 后左端才收；收成圆钮的那一刻轻轻弹一下（onPop）。
//   中途反向：同一组弹簧从当前宽度和速度换目标。
import { Spr, clamp, sstep } from '../../../lib/liquid/spr.js';

export const SEARCH_H = 32;

export function createSearchFx() {
  const s = {
    open: false,
    W: new Spr(SEARCH_H, 340, .82, .02),      // 宽度
    xs: new Spr(0, 520, .75, .001),           // × 的大小
    txt: new Spr(0, 380, 1, .002),            // 字的显形
    wf: 220, xShown: false, popped: true, wait: 0,
  };
  return {
    s,
    get open() { return s.open; },
    get width() { return Math.max(SEARCH_H, s.W.x); },
    /** 展开到 wf 宽 */
    expand(wf, reduce = false) {
      if (s.open) return;
      s.open = true; s.wf = wf; s.xShown = false; s.popped = false; s.wait = 0;
      s.W.set(340, .82).to(wf);
      if (reduce) { s.W.jump(wf); s.xs.jump(1); s.txt.jump(1); s.xShown = true; s.popped = true; }
    },
    collapse(reduce = false) {
      if (!s.open) return false;
      s.open = false; s.popped = false;
      s.txt.set(1600, 1).to(0); s.xs.set(900, 1).to(0);
      s.W.set(520, .9);
      s.wait = .04;
      if (reduce) { s.W.jump(SEARCH_H); s.xs.jump(0); s.txt.jump(0); s.wait = 0; s.popped = true; }
      return true;
    },
    reset() { s.open = false; s.wait = 0; s.W.jump(SEARCH_H); s.xs.jump(0); s.txt.jump(0); s.popped = true; },
    /** 推进一帧；onPop：收回圆钮那一刻（调用方给按钮一记小冲量）。返回还在不在动 */
    step(dt, onPop) {
      if (s.wait > 0) { s.wait -= dt; if (s.wait <= 0) s.W.to(SEARCH_H); }
      s.W.step(dt);
      const W = s.W.x;
      if (s.open) {
        if (!s.xShown && W > 110) { s.xShown = true; s.xs.set(520, .75).to(1); }
        s.txt.set(380, 1).to(sstep(60, s.wf * .8, W));
      } else if (!s.popped && W < SEARCH_H + 1.5 && s.wait <= 0) {
        s.popped = true;
        onPop?.();
      }
      s.xs.step(dt); s.txt.step(dt);
      return !(s.W.idle && s.xs.idle && s.txt.idle && s.wait <= 0);
    },
    /** 形状图元（同 lib/liquid/skin.js）：R＝右端，cy＝中线；sx / sy＝按压的缩放（绕形状中心）；g / a＝组号与不透明度 */
    prims(R, cy, { sx = 1, sy = 1, g = 0, a = 1 } = {}, out = []) {
      const w = Math.max(SEARCH_H, s.W.x), cx = R - w / 2;
      out.push({ x: cx - w * sx / 2, y: cy - SEARCH_H * sy / 2, w: w * sx, h: SEARCH_H * sy, r: SEARCH_H * sy / 2, g, a });
      return out;
    },
    /** 框里各件的样子：字的不透明度、× 的大小 */
    look() {
      const t = clamp(s.txt.x, 0, 1), xs = clamp(s.xs.x, 0, 1.2);
      return { text: t, caret: t > .6, x: xs, xOpacity: clamp(xs * 1.6, 0, 1), xHit: xs > .5 };
    },
  };
}
