<script>
  // 主页通览的一块 = 一个项目组。样子是一条通知条（2026-12-13 维护者：「做成和 dock 同款形状轮廓和圆角，最接近 apple 官方消息通知条那样」）：
  // 和主页 Dock 同高（70）、同圆角（30，普通圆弧），里面两行——
  //   上一行：目标 ｜ 右边是工作空间名（叠在一起时带「n 个目标」）；一叠展开后工作空间名在上方的头里，这里换成时长；
  //   下一行：这个组眼下最要紧的事（成员待批准 / 待回复 / 失败时写那一条、前面带它的标志，否则写规划者在做什么，见 shape.js 的 frontLineOf）
  //           ｜ 右边一排成员的小标志，各带自己的状态环。
  // 左边是规划者的标志，环按成员数分段。成员不各占一行——点这一块变大看（GroupDetail）。
  // 原来是高 99 的三行方卡片（圆角 22、Figma 平滑圆角），工作空间名与成员的小标志另占块底一行。
  // 材质是玻璃（glass/engine.svelte.js；没有 WebGPU 时退回磨砂），上面盖一层墨（暗色主页）。
  // 节点上的 .row[data-sid] / .hit / .mk 是动效（FxLayer）与「长成分页、返回时收回」（lib/collab/open.js）认的那几处，
  // 成员的小标志是 .av[data-sid] .mk（分派的飞滴、回报的珠子落在这里）。
  //   act   点了做什么（只用于读屏的说法）：'fan' 展开这一叠 | 'grow' 查看详情
  //   bare  只画内容、不画底：详情卡变大 / 收回途中垫在里面的那一层（不挂 data-sid，免得和别处重名）。标志不画（详情卡自己的标志
  //         就在同一个位置，两枚叠着画时转着的弧是两段）；标题跟着 --tt-k 缩放（和详情卡的标题同步，见 GroupDetail）
  //   off   这一块现在看不见（叠在后面、正让位给详情卡）：玻璃不跟着画
  //   z     先后（原生画玻璃时用，见 glass/engine.svelte.js）：一叠里最前那块最大
  import { untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Mark from './Mark.svelte';
  import { agentName } from '../../lib/collab/agents.js';
  import { segsOf } from '../../lib/collab/viewCore.js';
  import { longPress } from '../../lib/longPress.js';
  import { frontLineOf, teamOf } from './shape.js';
  import { calm } from './calm.js';
  import { glass } from './glass/engine.svelte.js';
  import { CARD } from './glass/materials.js';
  import { t, tc } from '../../lib/i18n.js';

  // view / G：视图与这个组（lib/collab/viewCore.js）。ws：块底写的工作空间名（展开后的块不写，给空串）；n：这一叠有几个目标（最前那块才给）。
  // onpress(G, 按钮)；onmenu(组 id, { x, y, el, via })：长按 / 右键；
  // onarm(G, 按钮)：手指 / 鼠标刚按到这一块上（点了是看详情的才报）——详情卡趁按着的这几十毫秒先挂好、量好，放手那一帧就能动。
  let { view, G, now = 0, dark = false, ws = '', n = 0, act = 'grow', bare = false, off = false, quiet = false, z = 20, onpress = null, onmenu = null, onarm = null } = $props();

  let hit = $state(), inEl = $state(), hw = $state(0), hh = $state(0);
  const s = $derived(view.sess[G.planner]);
  const segs = $derived(segsOf(view, G));
  // 第二行右边的小标志：宽的排 5 个、窄屏（手机）排 3 个，多出来的写 +n；只多出一个时不写 +1，直接多排一个（占的地方一样）。
  // hw 在下面量，服务端渲染时是 0（按宽的算）
  const team = $derived.by(() => {
    const max = hw > 0 && hw < 420 ? 3 : 5;
    const t1 = teamOf(view, G, max + 1);
    return t1.more ? teamOf(view, G, max) : t1;
  });
  const TAGS = {
    permission: [t('待批准'), 'need'], question: [t('待回复'), 'need'], vacant: [t('待接任'), 'need'], pending: [t('待处理'), 'need'],
    done: [t('已完成'), 'done'], err: [t('失败'), 'err'],
  };
  const ACTS = {
    shell: tc('collab', '运行命令'), edit: tc('collab', '编辑'), read: tc('collab', '读取'), search: tc('collab', '检索'),
    view: tc('collab', '查看媒体'), plan: tc('collab', '规划'), wait: tc('collab', '等待'),
  };
  const line = $derived.by(() => {
    const l = frontLineOf(view, G);
    if (!l) return null;
    const tag = TAGS[l.tag];
    return { from: l.from, tag: tag ? tag[0] : '', tone: tag ? tag[1] : '', k: l.k, text: l.named ? ACTS[l.k] || '' : l.text, mono: l.mono };
  });
  // 暂停着、这一行又在写别的（规划者还在跑，或成员有失败的）：前面补上「已暂停」
  const halt = $derived(!!G.paused && line?.k !== 'pause');
  const lineKey = $derived((halt ? 'halt|' : '') + (line ? `${line.from}|${line.tag}|${line.k}|${line.text}` : ''));
  function since(t0) {
    const min = Math.floor(Math.max(0, now - t0) / 60000);
    if (min < 1) return tc('collab', '刚刚');
    if (min < 60) return t('{n} 分钟', { n: min });
    return t('{n} 小时', { n: Math.floor(min / 60) });
  }
  const foot = $derived(ws ? (n > 1 ? t('{name} · {n} 个目标', { name: ws, n }) : ws) : '');
  function down(e) {
    if (bare || act !== 'grow' || !onarm || e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return;
    onarm(G, hit);
  }
  const vacant = $derived(s?.need?.kind === 'vacant');
  const stateWord = $derived(!s ? '' : halt ? t('已暂停') : line?.tag ? (line.from ? t('{agent}{state}', { agent: agentName(line.from), state: line.tag }) : line.tag)
    : s.st === 'paused' ? t('已暂停') : s.st === 'bg' ? (s.step?.t || t('后台运行中')) : s.st === 'seen' ? t('已完成') : s.st === 'idle' ? t('空闲') : t('运行中'));
  const label = $derived(!s ? '' : act === 'fan'
    ? t('{name}：{n} 个目标。首个：{title}，{state}。展开', { name: ws, n, title: s.title, state: stateWord })
    : t('{title}，{state}。查看详情', { title: s.title, state: stateWord }));
  const d = (ms) => (quiet || calm() ? 1 : ms);
  // 只画内容的那一层（bare）不挂玻璃：它垫在详情卡里，底是详情卡自己的玻璃
  const glassHit = (node, o) => (untrack(() => bare) ? undefined : glass(node, o));
</script>

{#snippet glyph(k)}
  <svg class="ag" viewBox="0 0 14 14" aria-hidden="true">
    {#if k === 'shell'}<path d="M3 4.3 5.9 7 3 9.7M7.5 10h3.5" />
    {:else if k === 'edit'}<path d="M9.3 2.7 11.3 4.7 5.2 10.8 2.7 11.3 3.2 8.8Z" />
    {:else if k === 'read'}<path d="M3.7 2.3h4.2l2.4 2.4v7H3.7ZM5.6 7.2h2.8M5.6 9.3h2.8" />
    {:else if k === 'search'}<circle cx="6.1" cy="6.1" r="3.4" /><path d="M8.7 8.7 11.3 11.3" />
    {:else if k === 'view'}<rect x="2.1" y="3.1" width="9.8" height="7.8" rx="1.9" /><path class="f" d="M6 5.5v3L8.6 7Z" />
    {:else if k === 'plan'}<path d="M4 2.5v9M4 6c0 2.5 6 .9 6 3.5v2" />
    {:else if k === 'wait'}<circle cx="7" cy="7" r="4.7" /><path d="M7 4.4V7l1.9 1.1" />
    {:else if k === 'pause'}<path d="M5 3.7v6.6M9 3.7v6.6" />
    {:else if k === 'offline'}<path d="M1.9 5.7a7.3 7.3 0 0 1 2.7-1.8M6.8 3.4a7.3 7.3 0 0 1 5.3 2.3M4 8a4.3 4.3 0 0 1 2.4-1.2M8.8 7.2A4.3 4.3 0 0 1 10 8M3 2.4l7.8 9" /><circle class="f" cx="7" cy="10.6" r=".85" />
    {/if}
  </svg>
{/snippet}

{#if s}
  <div class="row nc" class:bare class:still={calm()} data-st={s.st} data-sid={bare ? undefined : s.id} data-g={bare ? undefined : G.id}
    use:longPress={{ disabled: bare || !onmenu, onTrigger: (i) => onmenu?.(G.id, i) }}>
    <!-- 不用 disabled：禁用的控件不派发指针与右键事件（长按菜单要用） -->
    <button type="button" class="hit" bind:this={hit} bind:clientWidth={hw} bind:clientHeight={hh} use:glassHit={{ off, z, ink: 'block', shadow: true, touch: true, calm, content: () => inEl }}
      tabindex={bare ? -1 : 0} aria-hidden={bare || undefined} aria-label={label} aria-expanded={act === 'fan' ? false : undefined}
      onpointerdown={down} onclick={() => { if (!bare) onpress?.(G, hit); }}>
      <span class="in" bind:this={inEl}>
      <span class="ic">{#if !bare}<Mark agent={s.agent} st={s.st} size={38} {segs} {dark} />{/if}</span>
      <span class="bd">
        <span class="l1">
          <span class="tt">{s.title}</span>
          {#if foot}<span class="ws">{foot}</span>{:else}<span class="tm">{s.t0 ? since(s.t0) : ''}</span>{/if}
        </span>
        <!-- 第二行一直留着（空着也留）：各块一样高，收起 / 展开换位时才是等比缩放，不把玻璃和字压扁 -->
        <span class="l2">
          <span class="l2w">
            {#key lineKey}
              <span class="l2-in" in:fly={{ y: 8, duration: d(260), delay: d(60), easing: cubicOut }} out:fly={{ y: -7, duration: d(140) }}>
                {#if halt}{@render glyph('pause')}<span class="tag">{t('已暂停')}</span>{/if}
                {#if line}
                  {#if line.from}<span class="from"><Mark agent={line.from} bare size={22} {dark} /></span>{/if}
                  {#if line.tag}<span class="tag" data-tone={line.tone}>{line.tag}</span>{/if}
                  {#if line.k}{@render glyph(line.k)}{/if}
                  <span class="obj" class:mono={line.mono}>{line.text}</span>
                {/if}
              </span>
            {/key}
          </span>
          {#if team.list.length}
            <span class="team" aria-hidden="true">
                {#each team.list as m (m.id)}<span class="av" data-sid={bare ? undefined : m.id}><Mark agent={m.agent} st={m.st} size={22} {dark} /></span>{/each}
                {#if team.more}<span class="more">+{team.more}</span>{/if}
            </span>
          {/if}
        </span>
      </span>
      </span>
    </button>
  </div>
{/if}

<style>
  .nc { position: relative; min-width: 0; border-radius: var(--nc-r, 30px); }
  /* 块：一条通知条，高与圆角同主页 Dock（--nc-h / --nc-r，CollabHome 按 glass/materials.js 的 CARD 设）。标志离左、上、下各 16，
     两行字整体居中。玻璃没画上时（没有 WebGPU）是这层磨砂；画上之后底、磨砂、投影都让给玻璃画布（见下面的全局规则） */
  .hit { position: relative; isolation: isolate; box-sizing: border-box; width: 100%; min-width: 0; height: var(--nc-h, 70px); padding: 0;
         border: 0; border-radius: var(--nc-r, 30px); color: var(--i-label); font: inherit; text-align: left; cursor: pointer;
         background: var(--nc-bg); -webkit-backdrop-filter: blur(26px) saturate(1.7); backdrop-filter: blur(26px) saturate(1.7);
         box-shadow: inset 0 .5px 0 var(--pl-rim), 0 0 0 .5px var(--pl-hair), 0 8px 26px var(--nc-drop);
         -webkit-tap-highlight-color: transparent; touch-action: manipulation; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
         transition: transform .55s cubic-bezier(.3, 1.35, .45, 1); }
  /* 字和图标自成一层：玻璃的形变由引擎画，这一层只跟着轻轻挪一点、缩一点（glass/jelly/path.js 写它的 transform） */
  .in { position: relative; box-sizing: border-box; width: 100%; height: 100%; display: flex; align-items: center; gap: 12px; padding: 0 18px 0 16px; }
  .hit:not([data-jelly]):active { transform: scale(.975); transition-duration: .1s; }
  .still .hit, .still .hit:not([data-jelly]):active { transition: none; transform: none; }
  .hit:focus-visible { outline: 2px solid var(--i-label2); outline-offset: 2px; }
  .bare .hit { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; cursor: default; }
  .bare .hit:not([data-jelly]):active { transform: none; }
  /* 玻璃画上了（整条写成全局：data-glass 是脚本加的属性，编译器看不见，局部写法会被当成没用的规则删掉）：
     形状、墨层、边光、投影、按下的亮都在画布里一步画完，样式这边一层都不再叠；画布比块大一圈（投影、弓起的边），块不能裁它 */
  :global(.nc > .hit[data-jelly]) { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; z-index: 1; transition: none; touch-action: pan-y; }
  :global(.nc > .hit[data-jelly]::before), :global(.nc > .hit[data-jelly]::after) { display: none !important; }
  /* 边光画上了（暗色主页，glass/rim.js 挂在块里的那张画布）：玻璃画不出来的退路上不再要那两道 CSS 描边，只留投影 */
  :global(.nc > .hit:not([data-glass='1']):has(> .gl-rim[data-on='1'])) { box-shadow: 0 8px 26px var(--nc-drop); }
  /* 墨层：盖在玻璃上面、内容下面，从上到下 顶部 → 拐点 → 底部（数在 glass/materials.js，暗色主页才有；明亮主页四个数都是 0） */
  .hit::before { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
                 background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-top, 0)) 0%, rgba(0, 0, 0, var(--ink-knee-a, 0)) var(--ink-knee, 80%), rgba(0, 0, 0, var(--ink-bot, 0)) 100%); }
  /* 悬停（鼠标）与按下：整块微微提亮一层 */
  .hit::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
                background: #fff; opacity: 0; transition: opacity .18s linear; }
  @media (hover: hover) and (pointer: fine) { .hit:hover::after { opacity: .045; } }
  .hit:active::after { opacity: .07; transition-duration: .06s; }
  .bare .hit::before, .bare .hit::after { display: none; }

  .ic { position: relative; flex: none; width: 38px; height: 38px; display: grid; place-items: center; }
  .bd { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .l1 { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
  .tt { flex: 1; min-width: 0; font-size: 15px; line-height: 20px; font-weight: 600; letter-spacing: -.2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 垫在详情卡里的那一层：标题跟着详情卡的标题一起放大（--tt-k，GroupDetail 每帧写），两份字的开头始终叠在同一处、同一个大小；
     详情那份全显出来之后这份才撤（--tt-o）——两份各半透明地叠着时整行字会暗一下。
     省略号照样要有：收回时这一层就是原块的替身，交还那一帧两边的字得一模一样。
     只提示 opacity、不提示 transform：提示了 transform 的层按放大时的倍率栅格化，缩回 1 时字是糊的，交还时会变清一下 */
  .bare .tt { transform: translateY(var(--tt-y, 0px)) scale(var(--tt-k, 1)); transform-origin: 0 76%; opacity: var(--tt-o, 1); will-change: opacity; }
  .bare .ws, .bare .tm, .bare .l2 { opacity: var(--rest-o, 1); will-change: opacity; }
  .tm { flex: none; font-size: 13px; line-height: 20px; color: var(--i-label3); font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* 上一行右边：工作空间名（· n 个目标）。最多占一半，目标才写得下 */
  .ws { flex: 0 1 auto; min-width: 0; max-width: 52%; font-size: 12.5px; line-height: 20px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 第二行：［成员的标志］［标签］［活动图形］对象 ｜ 成员的小标志一排。标签与环同色 */
  .l2 { display: flex; align-items: center; gap: 10px; height: 22px; margin-top: 2px; min-width: 0; }
  .l2w { position: relative; flex: 1; min-width: 0; height: 20px; overflow: hidden; }
  .l2-in { position: absolute; inset: 0; display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 14px; line-height: 20px; color: var(--nc-body); white-space: nowrap; }
  .from { flex: none; display: grid; place-items: center; width: 18px; height: 18px; margin-right: -1px; }
  .tag { flex: none; font-weight: 600; font-size: 13px; letter-spacing: .01em; }
  .tag[data-tone='need'] { color: var(--c-need-ink); }
  .tag[data-tone='done'] { color: var(--c-done-ink); }
  .tag[data-tone='err'] { color: var(--c-err-ink); }
  .ag { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; opacity: .7; }
  .ag .f { fill: currentColor; stroke: none; }
  .obj { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .obj.mono { font-family: var(--cv-mono); font-size: 12.75px; letter-spacing: 0; font-feature-settings: "calt" 0; }
  .team { flex: none; display: flex; align-items: center; gap: 3px; }
  .av { display: grid; place-items: center; width: 22px; height: 22px; }
  .more { margin-left: 3px; font-size: 12px; line-height: 16px; color: var(--i-label3); font-variant-numeric: tabular-nums; }
</style>
