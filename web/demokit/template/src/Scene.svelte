<script>
  // 样稿本体。外框经 props 传进来：variant（版本）、dark、device、params（调参面板的值）、kit（时钟、act）。
  // 导出的函数就是给 demo.config.js 里动作用的接口；reset() 可选，没有时外框会整个重挂来复位。
  //
  // 新版示范了样稿台推荐的写法：一个动画只有一个驱动——一根弹簧在 rAF 里逐帧推进，尺寸、圆角、投影、内容都读它的进度。
  // 弹簧按固定小步积分，帧间隔忽长忽短（卡顿）时轨迹也不变。
  let { variant, dark, params, kit } = $props();

  let target = $state(0);              // 0 收起，1 展开
  let p = $state(0);                   // 弹簧当前进度
  let v = 0, raf = 0, last = -1;
  const STEP = 1 / 240;

  function tick(t) {
    const dt = last < 0 ? 1 / 60 : Math.min(0.1, (t - last) / 1000);
    last = t;
    const k = params.stiffness, c = 2 * params.damping * Math.sqrt(k);
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      v += (-k * (p - target) - c * v) * h;
      p += v * h;
    }
    if (Math.abs(p - target) < 1e-4 && Math.abs(v) < 1e-3) { p = target; v = 0; raf = 0; last = -1; return; }
    raf = requestAnimationFrame(tick);
  }
  function go(to) {
    target = to;
    if (variant === 'old') { p = to; return; }   // 现状：交给 CSS 过渡
    if (!raf) { last = -1; raf = requestAnimationFrame(tick); }
  }
  export function open() { go(1); }
  export function close() { go(0); }
  export function reset() { cancelAnimationFrame(raf); raf = 0; last = -1; v = 0; p = target = 0; }

  function onclick() {
    const id = target ? 'close' : 'open';
    kit.act(id);
    go(target ? 0 : 1);
  }
  const h = $derived(64 + p * 196);
</script>

<div class="scene" class:dark>
  {#if variant === 'old'}
    <button type="button" class="card old" style:height="{target ? 260 : 64}px" {onclick}>
      <span class="ttl">点一下展开</span>
      {#if target}<span class="body">现状：高度走 CSS 过渡，内容一上来就整块显出来。</span>{/if}
    </button>
  {:else}
    <button type="button" class="card" style:height="{h}px" style:border-radius="{20 - p * 6}px"
      style:box-shadow="0 {2 + p * 14}px {8 + p * 36}px rgba(0,0,0,{0.12 + p * 0.14})" {onclick}>
      <span class="ttl">点一下展开</span>
      <span class="body" style:opacity={Math.max(0, Math.min(1, (p - 0.45) / 0.4))} style:transform="translateY({(1 - Math.min(1, p)) * 10}px)">
        新版：尺寸、圆角、投影和内容都跟着同一根弹簧走。
      </span>
    </button>
  {/if}
</div>

<style>
  .scene { position: absolute; inset: 0; display: grid; place-items: center; background: #f3f2ef; color: #1c1c1a; font: 15px/1.5 system-ui, sans-serif; }
  .scene.dark { background: #121213; color: #ecebe8; }
  .card { width: min(320px, 82%); display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 20px 22px; border: 0; border-radius: 20px;
    background: #fff; color: inherit; font: inherit; text-align: left; overflow: hidden; cursor: pointer; }
  .dark .card { background: #232325; }
  .card.old { transition: height .3s ease; box-shadow: 0 8px 30px rgba(0, 0, 0, .18); }
  .ttl { font-weight: 600; }
  .body { color: color-mix(in srgb, currentColor 70%, transparent); }
</style>
