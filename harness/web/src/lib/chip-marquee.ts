// 输入栏芯片的跑马灯（模型名太长时用）：放得下 = 原样；放不下 = 右缘渐隐（不用省略号），
// 并且自己循环滚动播放——手机没有悬停，侧栏那套「悬停静止才滚」（lib/marquee.js）在这里用不上：
//   停 2.4s → 匀速 32px/s 滚到尾（尾字正好停在右侧渐隐区起点，整串都看得到）→ 停 1.8s
//   → 淡出 0.22s、瞬时回到开头、淡入 → 再停 2.4s……
// 滚动期间左缘也渐隐 10px（像侧栏开滚后那样），回到开头摘掉。
// 不在视口里 / 页面切到后台 / 系统要求减少动态效果：不滚，只留右缘渐隐。
// 结构约定：node = 外层遮罩（会被设成 overflow:hidden、min-width:0），firstElementChild = 内层文字。
// 视觉全部由下面注入的一张全局样式按 data-cmq / data-ov / data-run / data-back 驱动；
// 基础规则包在 :where() 里（零优先级），组件自己的 display 等写法照样盖得过。
// 这是 bridge 前端 web/src/lib/chipMarquee.js 的同规格 TS 副本（dimensio 前端是另一个包，引不到那边）；
// 改规格两处一起改。

const CSS = `
:where([data-cmq]) { overflow: hidden; min-width: 0; white-space: nowrap; }
:where([data-cmq] > *) { display: inline-block; white-space: nowrap; vertical-align: top; transition: opacity .22s ease; }
[data-cmq][data-ov] {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--cmq-f, 18px)), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - var(--cmq-f, 18px)), transparent); }
[data-cmq][data-ov][data-run] {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - var(--cmq-f, 18px)), transparent);
  mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - var(--cmq-f, 18px)), transparent); }
[data-cmq][data-run] > * { transform: translateX(calc(-1 * var(--cmq-x, 0px))); transition: transform var(--cmq-dur, 0s) linear, opacity .22s ease; }
[data-cmq][data-back] > * { opacity: 0; }
`;

const FADE = 18;       // 右缘渐隐宽（与 CSS 的 --cmq-f 默认值一致）
const SPEED = 32;      // px/s：自己播放的，比侧栏悬停跑马灯（50）慢一点，扫一眼读得完
const LEAD = 2400;     // 每轮开滚前停在开头
const HOLD = 1800;     // 滚到尾停住
const FADE_MS = 220;   // 回开头的淡出 / 淡入

let injected = false;
function inject() {
  if (injected || typeof document === 'undefined') return;
  injected = true;
  const s = document.createElement('style');
  s.dataset.chipMarquee = '';
  s.textContent = CSS;
  document.head.appendChild(s);
}

const reducedMq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export function chipMarquee(node: HTMLElement): { destroy(): void } {
  inject();
  node.dataset.cmq = '';
  let inner = node.firstElementChild as HTMLElement | null;
  let ov = 0, seen = true, timer: ReturnType<typeof setTimeout> | 0 = 0;
  let phase: 'idle' | 'lead' | 'run' | 'back' = 'idle';

  const fadeW = () => parseFloat(getComputedStyle(node).getPropertyValue('--cmq-f')) || FADE;
  const clear = () => { if (timer) clearTimeout(timer); timer = 0; };
  const reset = () => {
    clear(); phase = 'idle';
    delete node.dataset.run; delete node.dataset.back;
  };
  const canRun = () => ov > 1 && seen && !document.hidden && !reducedMq?.matches;

  const schedule = () => {
    clear();
    if (!canRun()) return;
    phase = 'lead';
    timer = setTimeout(run, LEAD);
  };
  function run(): void {
    if (!canRun()) { reset(); return; }
    const dist = ov + fadeW();
    const dur = Math.max(1.2, dist / SPEED);
    node.style.setProperty('--cmq-x', dist + 'px');
    node.style.setProperty('--cmq-dur', dur.toFixed(2) + 's');
    node.dataset.run = '';
    phase = 'run';
    timer = setTimeout(back, dur * 1000 + HOLD);
  }
  function back(): void {
    phase = 'back';
    node.dataset.back = '';
    timer = setTimeout(() => {
      delete node.dataset.run;          // 摘掉 → transform 的过渡也一起没了，瞬时回到开头（此刻是透明的）
      requestAnimationFrame(() => {
        if (phase !== 'back') return;   // 这一帧之间被复位过（换了字 / 滚出视口）
        delete node.dataset.back;       // 淡入
        phase = 'idle';
        schedule();
      });
    }, FADE_MS);
  }

  const measure = () => {
    inner = node.firstElementChild as HTMLElement | null;
    if (!inner) { ov = 0; delete node.dataset.ov; reset(); return; }
    ov = inner.offsetWidth - node.clientWidth;   // offsetWidth 不受 transform 影响
    if (ov > 1) {
      node.dataset.ov = '';
      if (phase === 'idle') schedule();
      else if (phase === 'run') {               // 正滚着变了宽（转屏、键盘弹起、旁边芯片变化）：按新宽度改终点
        const dist = ov + fadeW();
        node.style.setProperty('--cmq-x', dist + 'px');
      }
    } else {
      delete node.dataset.ov;
      reset();
    }
  };

  const ro = new ResizeObserver(() => measure());
  ro.observe(node);
  if (inner) ro.observe(inner);
  // 文字换了（换模型、Codex 逐字滚的那组 span）：复位，从头再等一轮
  const mo = new MutationObserver(() => {
    reset();
    const now = node.firstElementChild as HTMLElement | null;
    if (now && now !== inner) ro.observe(now);
    measure();
  });
  mo.observe(node, { childList: true, characterData: true, subtree: true });
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((es) => {
        seen = es[es.length - 1].isIntersecting;
        if (!seen) reset(); else if (phase === 'idle') schedule();
      })
    : null;
  io?.observe(node);
  const onVis = () => { if (document.hidden) reset(); else if (phase === 'idle') schedule(); };
  document.addEventListener('visibilitychange', onVis);
  const onMotion = () => { reset(); measure(); };
  reducedMq?.addEventListener?.('change', onMotion);

  measure();

  return {
    destroy() {
      reset(); ro.disconnect(); mo.disconnect(); io?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      reducedMq?.removeEventListener?.('change', onMotion);
    },
  };
}
