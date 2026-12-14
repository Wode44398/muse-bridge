<script>
  // 主页通览的一叠 = 一个工作空间；里面一个项目组一块（锁屏上同一个 app 的通知叠在一起的那种）。
  //   收起（默认）：最急的那一块在最前，其余的在它后面露出卡边（最多两层）；最前那块的块底写「工作空间 · n 个目标」。
  //                只有一个目标时没有卡边。点这一叠 = 展开；只有一块时点了直接变大看详情。
  //   展开：上方出现工作空间名与「收起」，每个目标一块排下来；点哪块，哪块变大看详情（GroupDetail，由 Overview 挂）。
  // 叠起来的几何照 oaktreeapps/stacked_notification_cards：后面两张以底边为锚往下露 10 / 20 px、缩到 0.95 / 0.90，第 4 张起不显示。
  // 后面的块在收起时是透明的（只用来换位），看得见的卡边是单独画的两条——每层只画露在上一层外面的那一圈（clip-path 按平滑圆角路径算），
  // 半透明的玻璃不会叠出深一块。
  // 收起 / 展开、谁排到最前，都是同一组节点换位：先记下各块看得见的位置，DOM 换完再由脚本逐帧从旧位置推到新位置
  //（平移与缩放同一根弹簧；展开用 SwiftUI .bouncy、所有块一起动不错开，收起用临界阻尼，见 glass/motion.js）。
  // 不用 WAAPI / CSS 过渡推：每帧写完位置要当场 glassFlush()，块和玻璃里透出的背景才在同一帧（见 glass/engine.svelte.js 的规矩 ②）。
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import GoalBlock from './GoalBlock.svelte';
  import { longPress } from '../../lib/longPress.js';
  import { calm } from './calm.js';
  import { glass, drive, glassFlush, wake, glassState } from './glass/engine.svelte.js';
  import { CARD } from './glass/materials.js';
  import { squirclePath } from './glass/squircle.js';
  import { fanSpring, collapseSpring, MOTION, easeOutCubic } from './glass/motion.js';
  import { nextFrame } from './glass/frame.js';
  import { t } from '../../lib/i18n.js';

  // sp：工作空间 { id, name }；groups：这一叠的项目组（最急的在前，shape.js 的 stackGroups）；fan：展开着；
  // hiddenG：正在变大成详情的那一块（让位给详情卡）；reserve：底下总按两层卡边留位（宽屏几叠并排时，最前那块对得齐）。
  // onfan(工作空间键, 开没开)、ongrow(G, 按钮)、onarm(G, 按钮)、onmenu(组 id, i)、onspacemenu(工作空间键, i)。
  let { sp, groups = [], view, now = 0, dark = false, fan = false, hiddenG = '', reserve = false, quiet = false,
        onfan = null, ongrow = null, onarm = null, onmenu = null, onspacemenu = null } = $props();

  const n = $derived(groups.length);
  const fanned = $derived(fan && n > 1);
  const peeks = $derived(fanned ? 0 : Math.min(2, n - 1));
  function press(G, el) {
    if (!fanned && n > 1) onfan?.(sp.id, true);
    else ongrow?.(G, el);
  }

  // —— 换位（FLIP）——
  let root = $state();
  const layoutKey = $derived((fanned ? 'f' : 'c') + '|' + groups.map((g) => g.id).join(','));
  let firsts = null;
  // 旧位置取看得见的矩形（含还在跑的换位，中途反向也接得上）
  $effect.pre(() => {
    layoutKey;
    if (!root) { firsts = null; return; }
    firsts = new Map();
    for (const el of root.querySelectorAll(':scope > .pile > .slot')) { const r = el.getBoundingClientRect(); firsts.set(el.dataset.g, { x: r.left, y: r.top, w: r.width, h: r.height, o: +getComputedStyle(el).opacity }); }
  });
  let run = null;   // { stop, list, t0, D, spg, fanned }：stop 取消排着的下一帧（nextFrame，带定时器兜底）
  // 上一段换位被打断时走到哪、多快（进度与每秒进度）：展开途中点收起（或反过来）时新的一段带着这个速度起步——
  // 先顺着原来的势头再走一点、慢下来、再往回，不是当场从静止掉头
  let carry = null;
  // 换位正在演：收起途中后面的块还看得见（滑到前面那块底下才隐去），这一段它们的玻璃照常跟着画
  let shifting = $state(false);
  function stopRun() {
    if (!run) return;
    run.stop?.();
    const p = Math.min(1, (performance.now() - run.t0) / run.D);
    if (p < 1) { const e = run.spg.ease(p), e2 = run.spg.ease(Math.min(1, p + 0.004)); carry = { e, de: (e2 - e) / (0.004 * run.D / 1000), fanned: run.fanned, at: performance.now() }; }
    else carry = null;
    for (const a of run.list) { a.el.style.transform = ''; a.el.style.transformOrigin = ''; a.el.style.opacity = ''; }
    if (root) for (const el of root.querySelectorAll(':scope > .pile > .slot')) { el.style.clipPath = ''; el.style.willChange = ''; }
    run = null;
    shifting = false;
    drive(false);
  }
  $effect(() => () => stopRun());
  $effect(() => {
    layoutKey;
    const f = firsts;
    firsts = null;
    if (!f || !root) return;
    const pile = root.querySelector(':scope > .pile');
    if (!pile) return;
    stopRun();                                   // 上一段还在跑：旧位置已经记下了，先把它的内联变换清掉再量新位置
    if (quiet || calm()) return;                 // 不演：直接到位
    const pr = pile.getBoundingClientRect();
    if (!pr.width) return;                       // 主页不在眼前
    const list = [];
    for (const el of root.querySelectorAll(':scope > .pile > .slot')) {
      const old = f.get(el.dataset.g);
      if (!old || !old.w) continue;
      // 新位置：布局矩形（不含变换）加上新状态自己的变换——叠在后面的块以底边中点为原点下移 10 / 20、缩到 0.95 / 0.90；
      // 两端都写成「原点 0 0 的平移 + 缩放」
      const w = el.offsetWidth, h = el.offsetHeight, bx = pr.left + el.offsetLeft, by = pr.top + el.offsetTop;
      const i = Math.min(2, +el.style.getPropertyValue('--i') || 0), back = el.classList.contains('back');
      const s1 = back ? 1 - 0.05 * i : 1, ty = back ? 10 * i : 0;
      const ex = ((1 - s1) * w) / 2, ey = (1 - s1) * h + ty;
      const fx = old.x - bx, fy = old.y - by, fsx = old.w / w, fsy = old.h / h;
      if (Math.abs(fx - ex) < 0.5 && Math.abs(fy - ey) < 0.5 && Math.abs(fsx - s1) < 0.002) continue;
      list.push({ el, fx, fy, fsx, fsy, ex, ey, es: s1, o0: old.o, back });
    }
    if (!list.length) return;
    // 正好是把上一段反过来（展开 ↔ 收起）：新一段的全程 = 上一段已经走过的那截，初速 = −已有速度 / 已走进度（朝着离开新终点的方向）
    const c = carry;
    carry = null;
    const v0 = c && c.fanned !== fanned && performance.now() - c.at < 50 && c.e > 0.03 ? Math.max(-9, Math.min(9, Math.round((-c.de / c.e) * 2) / 2)) : 0;
    const spg = fanned ? fanSpring(v0) : collapseSpring(v0);
    drive(true);
    const t0 = performance.now(), D = spg.dur;
    run = { stop: null, list, t0, D, spg, fanned };
    shifting = true;
    const frame = () => {
      const tt = performance.now() - t0, p = Math.min(1, tt / D), e = spg.ease(p);
      for (const a of list) {
        const x = a.fx + (a.ex - a.fx) * e, y = a.fy + (a.ey - a.fy) * e;
        const sx = a.fsx + (a.es - a.fsx) * e, sy = a.fsy + (a.es - a.fsy) * e;
        a.el.style.transformOrigin = '0 0';
        a.el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        // 透明度：展开时后面的块马上显出来（140ms）；收起时滑到前面那块底下之后才隐去（隐去之后由卡边接上）
        const o = a.back ? (tt < 0.27 * D ? a.o0 : Math.max(0, a.o0 * (1 - (tt - 0.27 * D) / (0.33 * D)))) : Math.min(1, a.o0 + (1 - a.o0) * (tt / 140));
        // 换位途中被点开、正让位给详情卡的那一块：保持隐去（内联的透明度会压过 .lift）
        a.el.style.opacity = a.el.classList.contains('lift') ? '0' : o.toFixed(3);
      }
      if (glassState.native) occlude();
      glassFlush();
      if (p < 1) run.stop = nextFrame(frame);
      else { stopRun(); glassFlush(); }
    };
    frame();
  });

  // 原生画玻璃时（glassState.native）：玻璃全在 WebView 底下，压在后面那块上的块挡不住它的字——
  // 换位途中把后面每块被前面的块盖住的那一截按矩形裁掉（前面的块玻璃不透明，网页里本来也看不见那一截）。
  // 块在动、逐帧量；裁切只是矩形，配上 will-change 不用重新栅格化块里的内容
  function occlude() {
    const slots = [...root.querySelectorAll(':scope > .pile > .slot')];
    const rs = slots.map((el) => el.getBoundingClientRect());
    const vis = slots.map((el) => +getComputedStyle(el).opacity > 0.05);
    for (let j = 1; j < slots.length; j++) {
      const rj = rs[j], el = slots[j];
      let top = 0, bot = 0;
      for (let i = 0; i < j; i++) {
        const ri = rs[i];
        if (!vis[i] || ri.bottom <= rj.top || ri.top >= rj.bottom || ri.right <= rj.left || ri.left >= rj.right) continue;
        if (ri.top <= rj.top + 0.5) top = Math.max(top, ri.bottom - rj.top);
        else bot = Math.max(bot, rj.bottom - ri.top);
      }
      const sy = rj.height / (el.offsetHeight || 1);
      el.style.willChange = 'transform';
      el.style.clipPath = top > 0.5 || bot > 0.5 ? `inset(${(top / sy).toFixed(2)}px 0 ${(bot / sy).toFixed(2)}px 0)` : '';
    }
  }

  // 不演 = 主页不在眼前、系统「减少动态效果」或用户关了转场：过渡给 1ms（给 0 不出关键帧）
  const d = (ms) => (quiet || calm() ? 1 : ms);
  // 下面几段位移都带一条 outline-offset：有一样合成线程管不了的属性，这段动画就整段留在主线程上跑，块和玻璃里透出的背景才在同一帧；
  // 再带一个 tick：Svelte 的过渡走 WAAPI，不改 DOM、也不发 animationstart，引擎不知道有东西在动，逐帧叫它一声
  // 新来的一块（liquid_glass_widgets 的 toast）：500 ms，从自身高度的 −100% 滑进，easeOutCubic；前一半时间线性淡入
  const slotIn = () => ({ duration: d(MOTION.enterMs), tick: wake, css: (r) => `opacity:${Math.min(1, r * 2).toFixed(3)}; translate: 0 ${((1 - easeOutCubic(r)) * -100).toFixed(2)}%; outline-offset: 0px;` });
  // 看完离场（Kavsoft 的 .move(edge: .leading)）：整块往左滑出
  const slotOut = () => { const s = collapseSpring(); return { duration: d(s.dur), tick: wake, css: (tt) => `translate: ${(-120 * s.ease(1 - tt)).toFixed(2)}% 0; opacity:${Math.min(1, tt * 3).toFixed(3)}; outline-offset: 0px;` }; };

  // 展开后的头：往上浮 8px 进场
  const headIn = () => ({ duration: d(260), easing: cubicOut, tick: wake, css: (tt, uu) => `opacity:${tt.toFixed(3)}; translate: 0 ${(uu * 8).toFixed(2)}px; outline-offset: 0px;` });

  // 卡边：左右内缩按宽度算（缩放 0.95 / 0.90 → 每边 2.5% / 5%）；裁切 = 自己（平滑圆角）减去上一层的整块形状（evenodd）
  let pw = $state(0), ph = $state(0);
  const peekClip = $derived.by(() => {
    if (!(pw > 0 && ph > 0)) return { p1: null, p2: null };
    const sm = CARD.smooth, r0 = CARD.radius, r1 = r0 * 0.95, r2 = r0 * 0.9;
    const in1 = pw * 0.025, in2 = pw * 0.05;
    const w1 = pw - 2 * in1, h1 = r0 + 10, w2 = pw - 2 * in2, h2 = r1 + 10;
    const c1 = `${squirclePath(0, 0, w1, h1, r1, sm)} ${squirclePath(-in1, r0 - ph, pw, ph, r0, sm)}`;
    const c2 = `${squirclePath(0, 0, w2, h2, r2, sm)} ${squirclePath(in1 - in2, r1 - ph, w1, ph, r1, sm)}`;
    return { p1: `path(evenodd, '${c1}')`, p2: `path(evenodd, '${c2}')` };
  });
</script>

<section class="stk" class:fanned data-ws={sp.id} aria-label={sp.name} bind:this={root} bind:clientWidth={pw} style:--pk={fanned ? 0 : reserve ? 2 : peeks}
  style:--in1={(pw * 0.025).toFixed(2) + 'px'} style:--in2={(pw * 0.05).toFixed(2) + 'px'}>
  {#if fanned}
    <!-- 不做高度动画：头一出现就占好位置，下面各块的换位一次算准（高度一点点长会把换位再推一遍） -->
    <header class="sh" in:headIn out:fade={{ duration: d(100) }}
      use:longPress={{ disabled: !onspacemenu, onTrigger: (i) => onspacemenu?.(sp.id, i) }}>
      <span class="sn">{sp.name}</span>
      <button type="button" class="less" data-lp-ignore onclick={() => onfan?.(sp.id, false)} aria-label={t('收起「{name}」', { name: sp.name })}>
        <!-- 玻璃画在里面这一层：它自己按平滑圆角裁一次（墨层在里面），键本身不裁，焦点环才画得出来 -->
        <i class="lessg" use:glass={{ radius: 14, clip: 'host', z: 30, ink: 'less' }} aria-hidden="true"></i>
        <span>{t('收起')}</span>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 7.5 6 4.5 9 7.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
    </header>
  {/if}
  <div class="pile" class:fanned bind:clientHeight={ph}>
    {#if !fanned}
      <i class="peek p2" class:on={peeks >= 2} style:clip-path={peekClip.p2} in:fade={{ duration: d(160), delay: d(collapseSpring().dur * 0.4) }}
        use:glass={{ radius: CARD.radius * 0.9, off: peeks < 2, z: 0, ink: 'peek' }} aria-hidden="true"></i>
      <i class="peek p1" class:on={peeks >= 1} style:clip-path={peekClip.p1} in:fade={{ duration: d(160), delay: d(collapseSpring().dur * 0.4) }}
        use:glass={{ radius: CARD.radius * 0.95, off: peeks < 1, z: 1, ink: 'peek' }} aria-hidden="true"></i>
    {/if}
    {#each groups as G, i (G.id)}
      <div class="slot" class:back={!fanned && i > 0} class:lift={hiddenG === G.id} data-g={G.id} style:--i={i}
        aria-hidden={!fanned && i > 0 ? 'true' : undefined} inert={!fanned && i > 0} in:slotIn out:slotOut>
        <GoalBlock {view} {G} {now} {dark} {quiet} ws={fanned ? '' : sp.name} n={!fanned && i === 0 ? n : 0} act={!fanned && n > 1 ? 'fan' : 'grow'}
          off={(!fanned && i > 0 && !shifting) || hiddenG === G.id} z={20 - i} onpress={press} {onarm} {onmenu} />
      </div>
    {/each}
  </div>
</section>

<style>
  .stk { position: relative; display: flex; flex-direction: column; min-width: 0; }

  /* 展开后的头：工作空间名浮在壁纸上，右边一枚「收起」（同块的材质） */
  .sh { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 2px 8px 6px; }
  .sn { min-width: 0; font-size: 17px; line-height: 24px; font-weight: 650; letter-spacing: -.3px; color: var(--ghost-ink); text-shadow: var(--ghost-sh);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; user-select: none; -webkit-user-select: none; }
  .less { position: relative; isolation: isolate; flex: none; display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px 0 12px; border: 0; border-radius: 14px;
          background: var(--nc-bg); -webkit-backdrop-filter: blur(26px) saturate(1.7); backdrop-filter: blur(26px) saturate(1.7);
          box-shadow: inset 0 .5px 0 var(--pl-rim), 0 0 0 .5px var(--pl-hair);
          color: var(--i-label); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; -webkit-tap-highlight-color: transparent;
          transition: transform .5s cubic-bezier(.3, 1.4, .45, 1); }
  .less > * { position: relative; }
  .less > .lessg { position: absolute; inset: 0; z-index: -1; isolation: isolate; border-radius: inherit; pointer-events: none; }
  .less svg { width: 12px; height: 12px; color: var(--i-label2); }
  .less:active { transform: scale(.92); transition-duration: .09s; }
  .less:focus-visible { outline: 2px solid var(--i-label2); outline-offset: 2px; }
  /* 「收起」也盖墨层（小，整颗取顶部的浓度），白字才托得住。画在玻璃那一层的 ::after：排在玻璃画布（第一个子元素）后面才盖得住它，
     和画布一起被这一层的平滑圆角裁一次（不各裁各的，圆角上才不漏出一圈锯齿状的高光） */
  .lessg::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
               background: rgba(0, 0, 0, calc(var(--ink-top, 0) * .85)); }

  /* 收起：最前那块在文档流里，后面的块叠在它底下（透明，只用来换位）；卡边占的高度留在底下（10px 一层） */
  .pile { position: relative; margin-bottom: calc(var(--pk, 0) * 10px); }
  .slot { position: relative; z-index: calc(20 - var(--i)); }
  .slot.back { position: absolute; top: 0; left: 0; right: 0; opacity: 0; pointer-events: none;
               transform: translateY(calc(min(var(--i), 2) * 10px)) scale(calc(1 - min(var(--i), 2) * .05)); transform-origin: 50% 100%; }
  .slot.lift { opacity: 0; }
  /* 展开：每个目标一块，排成一列，块距 10（Kavsoft Interactive Toasts 的 VStack spacing） */
  .pile.fanned { display: flex; flex-direction: column; gap: 10px; }

  .peek { position: absolute; z-index: 0; isolation: isolate; pointer-events: none; opacity: 0;
          -webkit-backdrop-filter: blur(26px) saturate(1.7); backdrop-filter: blur(26px) saturate(1.7);
          box-shadow: inset 0 -.5px 0 var(--nc-peek-rim), inset .5px 0 0 var(--nc-peek-rim), inset -.5px 0 0 var(--nc-peek-rim); }
  .peek.on { opacity: 1; }
  /* 卡边露的是后面那块的底边：墨层取拐点 → 底部那一段 */
  .peek::after { content: ''; position: absolute; inset: 0; pointer-events: none;
                 background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-knee-a, 0)), rgba(0, 0, 0, var(--ink-bot, 0))); }
  /* 第一层（缩放 0.95）：每边内缩 --in1，比最前那块低 10px；第二层（0.90）再缩、再低 10px */
  .pile { --r1: calc(var(--r0, 22px) * .95); }
  .p1 { left: var(--in1); right: var(--in1); bottom: -10px; height: calc(var(--r0, 22px) + 10px); background: var(--nc-peek1); }
  .p2 { left: var(--in2); right: var(--in2); bottom: -20px; height: calc(var(--r1) + 10px); background: var(--nc-peek2); }
  /* 玻璃画上了：底与磨砂交给玻璃画布（整条全局：data-glass 是脚本加的） */
  :global(.stk .peek[data-glass='1']), :global(.stk .less:has(> .lessg[data-glass='1'])) { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; }
  :global(.stk .less > .lessg[data-glass='1']) { clip-path: var(--sq-clip, none); }
  :global(.stk .less > .lessg[data-glass='1']::after) { border-radius: 0; }
  /* 边光画上了（暗色主页，glass/rim.js）：退路上那几道 CSS 描边不要了 */
  :global(.stk .peek:not([data-glass='1']):has(> .gl-rim[data-on='1'])), :global(.stk .less:has(> .lessg:not([data-glass='1']) > .gl-rim[data-on='1'])) { box-shadow: none; }
  /* 原生画玻璃时墨层在原生那边 */
  :global(.nhg .stk .peek[data-glass='1']::after), :global(.nhg .stk .less > .lessg[data-glass='1']::after) { display: none; }
</style>
