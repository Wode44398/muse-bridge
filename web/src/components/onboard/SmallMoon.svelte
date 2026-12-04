<script>
  // 小月桥：水线 + 五段拱石（读成一笔）+ 两半倒影。桥加倒影合起来是一轮满月，正是应用图标。
  //   play='pen'：拱从左脚一笔画到右脚（首启「第一次见面」）；
  //   play='paint'：拱已在，倒影从两只桥脚往下画、在底部合上，整轮月亮轻轻鼓一下（连上了）；
  //   play='refl'：只把倒影画出来，不鼓（登录页，满月是「这台服务器认得你」）。
  // refl=false 时倒影先藏着，等 paint / refl 画出来。
  import { onMount } from 'svelte';
  import { archSegs, reflHalves, SMALL as G } from '../../lib/onboard/moon.js';
  import { anim, draw, penKeyframes, HIDE, SP } from '../../lib/onboard/motion.js';

  let { play = 'none', refl = false, delay = 0 } = $props();
  let el = $state();
  const gid = 'obm' + Math.random().toString(36).slice(2, 8);   // 同页有好几枚时渐变 id 不能撞
  const segs = archSegs(G.cx, G.wy, G.R, 0);
  const halves = reflHalves(G.cx, G.wy, G.R);
  const showRefl = refl || play === 'paint' || play === 'refl';

  onMount(() => {
    if (play === 'pen') el.querySelectorAll('.ps').forEach((p, i) => anim(p, penKeyframes(i, segs.length), { dur: 760, delay: 140 + delay, ease: 'linear' }));
    if (play === 'paint' || play === 'refl') el.querySelectorAll('.pr').forEach((p) => draw(p, { dur: play === 'paint' ? 640 : 600, delay: (play === 'paint' ? 320 : 300) + delay, ease: 'cubic-bezier(.05,.7,.1,1)' }));
    if (play === 'paint') anim(el, [{ transform: 'scale(1)' }, { transform: 'scale(1.08)', offset: 0.35 }, { transform: 'scale(1)' }], { dur: SP.pop.dur + 160, delay: 900 + delay, ease: 'cubic-bezier(.3,1.2,.5,1)' });
  });
</script>

<svg class="pmoon" bind:this={el} viewBox="0 0 {G.w} {G.h}" width={G.w} height={G.h} aria-hidden="true">
  <defs>
    <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="currentColor" stop-opacity=".6" />
      <stop offset="1" stop-color="currentColor" stop-opacity=".14" />
    </linearGradient>
  </defs>
  <path class="water" d="M{G.cx - G.half} {G.wy}L{G.cx + G.half} {G.wy}" />
  {#each segs as d, i (i)}<path class="ps" {d} pathLength="1" />{/each}
  {#each halves as d, i (i)}<path class="pr" {d} pathLength="1" stroke="url(#{gid})" style:stroke-dashoffset={showRefl ? 0 : HIDE} />{/each}
</svg>

<style>
  .pmoon { display: block; overflow: visible; color: var(--ob-tx); transform-origin: 56px 52px; }
  .water { stroke: currentColor; stroke-opacity: .32; stroke-width: 1.3; stroke-linecap: round; fill: none; }
  .ps { stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; fill: none; stroke-dasharray: 1 2; stroke-dashoffset: 0; }
  .pr { stroke-width: 2; stroke-linecap: round; fill: none; stroke-dasharray: 1 2; }
</style>
