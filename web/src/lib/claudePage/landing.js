// Claude 分页打开会话后的「落底期」：换上一整段对话后的一小段时间里，视口钉在最底，直到排版安定。
//
// 屏幕外的轮次用占位高度（Thread.svelte 的 .skip），滚到底以后落进视口的那几轮才按真实高度展开，图片、工具卡也会
// 晚到。只补滚固定的一两帧不够：展开若排在补滚之后，视口就停在「占位高度的底」，离真正的底差几屏。
// 平时的跟底（follow.js）接不住这一段，它有两道闸会误挡：人刚碰过正文的 700ms 内不跟；排版把 scrollTop 夹小
// 会被认成「人往上滚了」而放手。落底期里没有这两种歧义：除非人真的动手滚，否则一律到底。
//
// 高度又变了就顺延一点，有总时长上限；之后交回平时的跟底。

const HOLD = 1600;    // ms：至少钉这么久（手机上长会话的展开、晚到的排版都在这之内）
const QUIET = 500;    // ms：高度最近一次变化之后再钉这么久
const CAP = 4000;     // ms：总上限

/**
 * @param {{
 *   el: () => HTMLElement | null | undefined,   // 滚动容器
 *   toBottom: () => void,
 *   paused?: () => boolean,                     // 手指按着：这一帧不写，松手后接着钉
 *   growing?: () => boolean,                    // 正在流式输出：高度会一直变，不顺延，早点交给平滑跟底
 *   onEnd?: () => void,                         // 自己安定下来结束（不是被人打断）：调用方把平时跟底的基准接上
 *   raf?: (cb: FrameRequestCallback) => number, // 以下三项给单测换掉时钟与帧
 *   caf?: (id: number) => void,
 *   now?: () => number,
 * }} o
 */
export function createLanding(o) {
  const raf = o.raf || ((cb) => requestAnimationFrame(cb));
  const caf = o.caf || ((id) => cancelAnimationFrame(id));
  const clock = o.now || (() => performance.now());
  let frame = 0, on = false, t0 = 0, changedAt = 0, lastH = -1;

  function pin() {
    const el = o.el();
    if (!on || !el || !el.clientHeight || (o.paused && o.paused())) return;
    const h = el.scrollHeight;
    if (h !== lastH) { lastH = h; changedAt = clock(); }
    // 高 DPR 下 scrollTop 是小数、scrollHeight 取整，差 1px 以内就是到底了
    if (h - el.clientHeight - el.scrollTop > 1) o.toBottom();
  }
  function step() {
    frame = 0;
    if (!on) return;
    pin();
    const t = clock(), age = t - t0;
    const settling = !(o.growing && o.growing()) && t - changedAt < QUIET;
    if (age >= CAP || (age >= HOLD && !settling)) { on = false; if (o.onEnd) o.onEnd(); return; }
    frame = raf(step);
  }
  function stop() { on = false; if (frame) { caf(frame); frame = 0; } }

  return {
    start() {
      stop();
      on = true; t0 = changedAt = clock(); lastH = -1;
      frame = raf(step);
    },
    pin,    // 对话列变高变矮的当场（ResizeObserver，绘制之前）也钉一次，不露出中间位置
    stop,
    get active() { return on; },
  };
}
