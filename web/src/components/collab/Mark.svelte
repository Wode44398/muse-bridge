<script>
  // 一家 agent 的标志 + 一圈状态环。环是这张通览唯一的状态语言：
  //   运行中（一段弧绕着转）/ 待用户处理（整圈常亮：琥珀 = 待批准或待回复，蓝 = 已完成未读，红 = 失败）/
  //   本体已停、后台任务仍在运行（虚线圈缓慢旋转）/ 规划者等待回报（环按成员数分段：已回报的段是实色，进行中的段较淡）/
  //   已回报（细的整圈、标志减淡）/ 没有动静（没有环、标志减淡）/
  //   已暂停（规划者的分段环、组员的虚线圈都停住不动，标志减淡）。
  // 状态之间不换图：同一段弧变长、变色（运行中 → 待处理是那段弧从原地走完一整圈），转动只暂停、不归位。
  // 四家都用各自的 agent 标志：Claude 是 Clawd（Claude Code 的小人），不用星芒——星芒是模型的标志。
  // agent 为空（规划者空缺的那一行）时只有环、没有标志。
  // 四个分页里另有两种只画一半的用法（缺省都不开，主页通览不用）：
  //   bare      只画标志、不画环（文件夹行右侧「和谁共用」、往来卡卡头的来源）；
  //   ringOnly  只画按成员分段的环、不画标志（输入框上协作芯片的进度；segs 必须给）。
  import { markSrc, CLAWD } from '../../lib/collab/agents.js';
  let { agent = '', st = 'run', size = 28, dark = false, segs = null, bare = false, ringOnly = false } = $props();
  const tally = $derived(!bare && (st === 'bg' || st === 'paused' || ringOnly) && segs && segs.length ? segs : null);
  const n = $derived(tally ? tally.length : 0);
  const gap = $derived(n > 1 ? (n > 5 ? 5.5 : 7) : 0);
  const len = $derived(n ? Math.max(1.5, 100 / n - gap) : 0);
  const tone = (x) => (x === 'seen' || x === 'done' ? 'in' : x === 'need' ? 'need' : x === 'err' ? 'err' : 'out');
  // 转动的相位对着同一个钟（挂上时按当前时刻倒推起点）：同一个状态的标志换一个节点接着画时（通知块 → 详情卡 → 通知块），
  // 转着的弧接在原来的角度上，不跳回起点。只在浏览器里设（服务端渲染出来的不带）
  let el = $state();
  $effect(() => {
    if (!el || typeof performance === 'undefined') return;
    const now = performance.now();
    el.style.setProperty('--mk-ph-a', -(now % 1500).toFixed(0) + 'ms');
    el.style.setProperty('--mk-ph-b', -(now % 9000).toFixed(0) + 'ms');
  });
</script>

<span class="mk" bind:this={el} class:tally={!!tally} class:bare class:ringOnly data-st={bare || ringOnly ? undefined : st} data-agent={agent || undefined} style:--S={size + 'px'}>
  <svg class="ring a" viewBox="0 0 28 28" aria-hidden="true"><circle class="arc" cx="14" cy="14" r="12.4" pathLength="100" /></svg>
  <svg class="ring b" viewBox="0 0 28 28" aria-hidden="true"><circle class="dash" cx="14" cy="14" r="12.4" pathLength="100" /></svg>
  {#if tally}
    <svg class="ring t" viewBox="0 0 28 28" aria-hidden="true">
      {#each tally as x, i (i)}
        <circle class="sg" data-tone={tone(x)} cx="14" cy="14" r="12.4" pathLength="100"
          stroke-dasharray="{len} {100 - len}" stroke-dashoffset={-(i * 100 / n + (100 / n - len) / 2)} />
      {/each}
    </svg>
  {/if}
  <span class="gl">
    {#if agent === 'claude'}
      <svg viewBox={CLAWD.viewBox} aria-hidden="true"><path fill={CLAWD.fill} d={CLAWD.body} /><path fill={CLAWD.eyeFill} d={CLAWD.eyes} /></svg>
    {:else if agent}
      <img src={markSrc(agent, dark)} alt="" draggable="false" />
    {/if}
  </span>
</span>

<style>
  .mk { position: relative; flex: none; width: var(--S); height: var(--S); display: grid; place-items: center;
        transition: width .34s cubic-bezier(.2, .9, .25, 1), height .34s cubic-bezier(.2, .9, .25, 1); }
  .ring { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .ring.a { animation: mk-spin 1.5s linear var(--mk-ph-a, 0s) infinite; animation-play-state: paused; }
  .ring.b { animation: mk-spin 9s linear var(--mk-ph-b, 0s) infinite; animation-play-state: paused; opacity: 0; transition: opacity .3s; }
  .ring.t { transform: rotate(-90deg); }
  /* 环的粗细留了三个口子（--mk-sw / --mk-sw-on / --mk-sw-seen）：页内的行小一号，环略粗一点才压得住（inpage/pageTokens.css）；主页不定义，照原值 */
  .arc, .dash, .sg { fill: none; stroke-width: var(--mk-sw, 1.7); stroke-linecap: round; }
  .arc { stroke: var(--c-run); stroke-dasharray: 0 100; opacity: 0;
         transition: stroke-dasharray .52s cubic-bezier(.3, 0, .2, 1), stroke .3s linear, opacity .25s linear, stroke-width .3s; }
  .dash { stroke: var(--c-run); stroke-dasharray: 2.6 5.733; }
  /* 分段：一段 = 一名成员。已回报 = 实色；进行中 = 较淡、缓慢呼吸；待处理 / 失败沿用各自的颜色 */
  .sg { stroke: var(--c-seen); transition: stroke .5s linear, opacity .5s linear; animation: mk-fade .3s linear both; }
  .sg[data-tone='out'] { animation: mk-fade .3s linear both, mk-breathe 2.6s ease-in-out .3s infinite; }
  .sg[data-tone='in'] { stroke: var(--c-in); }
  .sg[data-tone='need'] { stroke: var(--c-need); }
  .sg[data-tone='err'] { stroke: var(--c-err); }

  [data-st='run'] .ring.a { animation-play-state: running; }
  [data-st='run'] .arc { stroke-dasharray: 24 76; opacity: 1; }
  [data-st='bg']:not(.tally) .ring.b { animation-play-state: running; opacity: .9; }
  [data-st='need'] .arc { stroke-dasharray: 100 0; opacity: 1; stroke: var(--c-need); stroke-width: var(--mk-sw-on, 2); }
  [data-st='done'] .arc { stroke-dasharray: 100 0; opacity: 1; stroke: var(--c-done); stroke-width: var(--mk-sw-on, 2); }
  [data-st='err'] .arc { stroke-dasharray: 100 0; opacity: 1; stroke: var(--c-err); stroke-width: var(--mk-sw-on, 2); }
  [data-st='seen'] .arc { stroke-dasharray: 100 0; opacity: 1; stroke: var(--c-seen); stroke-width: var(--mk-sw-seen, 1.4); }

  .gl { width: 60%; height: 60%; display: grid; place-items: center; transition: opacity .3s; }
  .gl :global(svg), .gl img { width: 100%; height: 100%; display: block; object-fit: contain; }
  [data-agent='claude'] .gl { width: 66%; height: 66%; }
  [data-agent='agy'] .gl { width: 56%; height: 56%; }
  [data-st='paused']:not(.tally) .ring.b { opacity: .55; }
  [data-st='paused'] .sg[data-tone] { animation: mk-fade .3s linear both; }
  [data-st='seen'] .gl, [data-st='idle'] .gl, [data-st='paused'] .gl { opacity: .5; }
  /* 只画标志 / 只画分段环：用不着的那几层藏掉（节点照留，主页通览那边的结构一个字不变） */
  .bare .ring, .ringOnly .ring.a, .ringOnly .ring.b, .ringOnly .gl { display: none; }
  /* 只画标志：铺满；Antigravity 那一枚四周留白少，收一点才和另外几家一样大 */
  .bare .gl { width: 100%; height: 100%; }
  .bare[data-agent='agy'] .gl { width: 88%; height: 88%; }
  /* 只画分段环：尺寸小（14 上下），段要粗才看得出几段 */
  .ringOnly .sg { stroke-width: 3.4; }

  @keyframes mk-spin { to { transform: rotate(360deg); } }
  @keyframes mk-fade { from { opacity: 0; } }
  @keyframes mk-breathe { 50% { opacity: .45; } }
  @media (prefers-reduced-motion: reduce) { .ring.a, .ring.b { animation: none; } .sg[data-tone='out'] { animation: none; } }
</style>
