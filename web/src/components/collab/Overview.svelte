<script>
  // 主页通览：只画正在协作的项目组（维护者 12-08、12-10）。一个项目组（目标）一块；同一个工作空间的几块叠成一叠（SpaceStack），
  // 像锁屏通知那样从 Dock 上方往上排。空着的协作空间、同一个文件夹里没在协作的普通对话、没开协作的工作空间、临时对话都不出现；
  // 什么都没有时 CollabHome 不挂这一层。
  //   · 一叠叠之间的先后：最急的在最上（有待处理的、失败的、在跑的、已完成未读的依次往下，shape.js 的 homeStacks）。
  //   · 宽屏：一叠一列，底边对齐 Dock 上沿、居中排开；各列底下都按两层卡边留位，最前那块才对得齐。
  // 这里照交来的画、只读不写：展开 / 收起、点块、长按都经入参交出去（哪一叠展开着、哪一块正变大成详情由 CollabHome 记）。
  // 返回时「收回到这一块」与动效认的标记在块上：.row[data-sid][data-g] 里的 .hit / .mk，一叠是 [data-ws]（lib/collab/open.js、FxLayer）。
  // 节点的先后 = 看上去从上到下（宽屏从左到右）的先后：读屏与键盘照这个顺序走。
  import SpaceStack from './SpaceStack.svelte';
  import { calm } from './calm.js';
  import { fanSpring, collapseSpring, MOTION, easeOutCubic } from './glass/motion.js';
  import { wake } from './glass/engine.svelte.js';
  import '../ios27/ink.css';

  // view：视图；stacks：[{ sp, groups: [G] }]（shape.js 的 homeStacks）；now：算时长用的表。
  // top / bottom：这一摞的上下边界（CSS 长度）。quiet：过渡不演。fans：{ 工作空间键: 展开着 }；hiddenG：正变大成详情的那个组。
  // onfan(工作空间键, 开没开)、ongrow(G, 按钮)、onarm(G, 按钮)：手指刚按到一块上（点了是看详情的才报）、
  // onblockmenu(组 id, { x, y, el, via })、onspacemenu(工作空间键, { x, y, el, via })。
  let { view, stacks = [], now = 0, dark = false, wide = false, top = null, bottom = null, quiet = false, fans = {}, hiddenG = '',
        onfan = null, ongrow = null, onarm = null, onblockmenu = null, onspacemenu = null } = $props();

  // 不演 = 主页不在眼前，或系统开了「减少动态效果」，或用户关了转场（calm.js）：过渡给 1ms（给 0 不出关键帧），状态直接到位
  const d = (ms) => (quiet || calm() ? 1 : ms);
  // 下面三段位移都带一条 outline-offset：有一样合成线程管不了的属性，这段动画就整段留在主线程上跑——块的位置和玻璃里透出的背景
  // 才在同一帧（交给合成线程的位移会比主线程画的玻璃早一帧，看上去是透出来的内容在抖，见 glass/engine.svelte.js 的规矩 ②）；
  // 再带一个 tick 逐帧叫醒引擎（Svelte 的过渡走 WAAPI，不改 DOM、也不发 animationstart，引擎不知道有东西在动）。
  // 新的一叠（liquid_glass_widgets 的 toast）：从自身高度的 −100% 滑进、easeOutCubic、前一半时间淡入
  const stIn = () => ({ duration: d(MOTION.enterMs), tick: wake, css: (r) => `opacity:${Math.min(1, r * 2).toFixed(3)}; transform: translateY(${((1 - easeOutCubic(r)) * -100).toFixed(2)}%); outline-offset: 0px;` });
  // 一叠离场（Kavsoft 的 .move(edge: .leading)）：往左滑出
  const stOut = () => { const sp = collapseSpring(); return { duration: d(sp.dur), tick: wake, css: (tt) => `transform: translateX(${(-120 * sp.ease(1 - tt)).toFixed(2)}%); opacity:${Math.min(1, tt * 3).toFixed(3)}; outline-offset: 0px;` }; };
  // 一叠叠之间换位
  function shift(node, { from, to }) {
    const dx = from.left - to.left, dy = from.top - to.top;
    const sp = fanSpring();
    return { duration: Math.abs(dx) + Math.abs(dy) < 0.5 ? 0 : d(sp.dur), easing: sp.ease, tick: wake, css: (tt, uu) => `transform: translate(${(uu * dx).toFixed(2)}px, ${(uu * dy).toFixed(2)}px); outline-offset: 0px;` };
  }
</script>

<div class="ov collab-ink i27ink" class:dark class:wide style:--ov-top={top} style:--ov-bottom={bottom}>
  <!-- 手机上这一摞贴着 Dock、往上长：外层 column-reverse 只装这一个 .stack（滚动原点在底部，放不下时被推出去的是最上面的），
       .stack 里面照正序从上往下摆。宽屏时 .stack 不产生盒子（display: contents），一叠叠直接排进外层那一排 -->
  <div class="stack">
    {#each stacks as x (x.sp.id)}
      <div class="it" animate:shift in:stIn|global out:stOut|global>
        <SpaceStack sp={x.sp} groups={x.groups} {view} {now} {dark} {quiet} fan={!!fans[x.sp.id]} {hiddenG} reserve={wide}
          {onfan} {ongrow} {onarm} onmenu={onblockmenu} {onspacemenu} />
      </div>
    {/each}
  </div>
</div>

<style>
  /* 这一层与 .stack 都不能挂遮罩、透明度或滤镜：挂了它就成了块的磨砂（没有 WebGPU 时的退路）的取景边界，块采不到底下的壁纸。
     滚动容器会裁掉块的外投影，所以左右铺到屏幕边、往下多留一截再用内边距把内容挪回原位 */
  .ov { position: absolute; left: 0; right: 0; top: var(--ov-top, 64px); bottom: calc(var(--ov-bottom, 96px) - 64px); z-index: 5;
        padding: 0 12px 64px; box-sizing: border-box;
        display: flex; flex-direction: column-reverse; overflow-y: auto; overflow-x: hidden; scrollbar-width: none;
        pointer-events: none; font-family: var(--sans); user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .ov::-webkit-scrollbar { display: none; }
  /* 手机：这一摞本身。外层是 column-reverse，它是唯一的子项，所以贴着底、往上长、放不下时从底部滚起；里面正序从上往下 */
  .stack { flex: none; min-width: 0; display: flex; flex-direction: column; gap: 14px; padding-top: 4px; }
  .it { min-width: 0; pointer-events: none; }
  .it > :global(.stk) { flex: none; pointer-events: auto; }
  /* 开机入场：门开着的那一段藏着，之后由 lib/boot/landing.js 落位（同 Dock 与插件卡片） */
  :global(html[data-boot='hide']) .ov { visibility: hidden; }

  /* 宽屏：一叠一列，底边对齐 Dock 上沿，居中排开；两三列时各 400 宽，再多就一起变窄 */
  .ov.wide { left: 24px; right: 24px; bottom: var(--ov-bottom, 96px); padding: 0; flex-direction: row; align-items: flex-end; justify-content: center; gap: 16px; overflow: visible; }
  .ov.wide .stack { display: contents; }
  /* 每列自己也贴底往上长（column-reverse），展开得比屏幕高时被推出去的是最上面的、在列里滚动。
     同样给外投影留出余量（内边距 + 等量的负外边距，位置不变） */
  .ov.wide .it { box-sizing: content-box; flex: 0 1 400px; max-height: 100%; overflow-y: auto; scrollbar-width: none; display: flex; flex-direction: column-reverse;
                 padding: 30px 40px 70px; margin: -30px -40px -70px; }
  .ov.wide .it::-webkit-scrollbar { display: none; }
</style>
