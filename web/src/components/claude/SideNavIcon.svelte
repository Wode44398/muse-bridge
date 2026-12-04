<script>
  // Claude 侧栏入口图标（主页 / 新对话 / 搜索 / 新建项目 / 新建临时对话 / 定时触发）：一张 20 网格、线宽 1.15、显示 18px，
  // 和项目行的 Anthropicons Projects 字形同粗同大（线宽是 wght 433 / opsz 20 下实测的笔画）。设计稿：
  // bridge build/bridge前端设计/claude-nav-icons-demo。
  // 动作由 svg 上一根已注册的 --cni-p（app.css @property，0→1）驱动：宿主按钮带 class「cni-host」，
  // 悬停 / 键盘聚焦 / 按下时这里把 --cni-p 推到 1。过渡挂在 svg 自己身上，所以每枚能有自己的进场时长和曲线，
  // 离场统一更短、走减速曲线；中途移开会从当前样子直接退回去。
  // sw：线宽（单位＝20 网格）。浮钮（收起侧栏时的新对话圆钮、手机顶栏）图标更大、周围字形更重，传 1.45。
  let { name, sw = 1.15 } = $props();
</script>

<svg class="cni cni-{name}" viewBox="0 0 20 20" aria-hidden="true" style:--cni-sw={sw + 'px'}>
  {#if name === 'home'}
    <!-- 月桥（bridge 自己的标）：悬停时倒影浮上来、两端合拢，和拱合成满月；水面随后收短退淡，免得停在悬停态时读成 ⊖ -->
    <path class="arch" d="M4.7 10.3A5.3 5.3 0 0 1 15.3 10.3"/><path class="water" d="M2.5 10.9H17.5"/><path class="refl" pathLength="100" d="M15.3 11.5A5.3 5.3 0 0 1 4.7 11.5"/>
  {:else if name === 'chat'}
    <!-- 气泡里是 Claude 的星芒：悬停时转过 60°（转完与原样重合），三根芒依次舒展一下，颜色走到陶土色 -->
    <path d="M7.57 15.67A6.7 6.7 0 1 0 4.33 12.43L3.4 16.6Z"/>
    <g class="spk"><line style="--d:0" x1="10.4" y1="6.9" x2="10.4" y2="12.3"/><line style="--d:.12" x1="8.06" y1="8.25" x2="12.74" y2="10.95"/><line style="--d:.24" x1="8.06" y1="10.95" x2="12.74" y2="8.25"/></g>
  {:else if name === 'search'}
    <!-- 镜片朝左上微微一抬，镜片里扫过一道反光 -->
    <g class="lens"><circle cx="8.7" cy="8.7" r="5.6"/><path class="glint" pathLength="100" d="M5.8 7.35A3.2 3.2 0 0 1 7.87 5.61"/><path d="M12.75 12.75L16.9 16.9"/></g>
  {:else if name === 'project'}
    <!-- 项目行那只盒子（几何照官方 Projects 字形量的）：两片盖依次掀开（终点照官方 ANIM 轴），里面的 ＋ 冒上来一点 -->
    <path class="lid1" d="M6 2.45H14"/><path class="lid2" d="M4.5 5.45H15.5"/>
    <path class="box" d="M4.4 8.45H15.6Q16.85 8.45 16.7 9.7L15.75 16Q15.55 17.45 14.1 17.45H5.9Q4.45 17.45 4.25 16L3.3 9.7Q3.15 8.45 4.4 8.45Z"/>
    <path class="plus" d="M10 11.3V14.7M8.3 13H11.7"/>
  {:else if name === 'temp'}
    <!-- 和新对话同一只气泡，尾角换成三颗点：悬停时从尾尖开始往外飘、淡成影子——「放久了会清理」 -->
    <path class="tb" d="M8.67 16.07A6.7 6.7 0 1 0 3.93 11.33"/>
    <circle class="dot" style="--d:.4; --o:6.75px 15.25px" cx="6.75" cy="15.25" r=".64"/>
    <circle class="dot" style="--d:.2; --o:5.05px 13.75px" cx="5.05" cy="13.75" r=".64"/>
    <circle class="dot" style="--d:0; --o:3.45px 16.55px" cx="3.45" cy="16.55" r=".64"/>
  {:else if name === 'clock'}
    <!-- 沿用原来的走针（claude.ai Scheduled 同款）：时针走一格 30°，分针整圈再 30°，两针同时落位 -->
    <circle cx="10" cy="10" r="6.9"/><path class="hh" d="M10 10L12.5 11.25"/><path class="mh" d="M10 10V6.2"/>
  {/if}
</svg>

<style>
  .cni { width: 18px; height: 18px; flex: none; overflow: visible; fill: none; stroke: currentColor; stroke-width: var(--cni-sw, 1.15px);
    stroke-linecap: round; stroke-linejoin: round;
    --cni-p: 0; --in: 300ms; --ein: cubic-bezier(.34, 1.3, .64, 1); --out: 200ms; --eout: cubic-bezier(.165, .84, .44, 1);
    transition: --cni-p var(--out) var(--eout), scale 220ms cubic-bezier(.34, 1.3, .64, 1); }
  .cni :global(*) { transform-box: view-box; }
  .cni-home { --in: 520ms; }
  .cni-chat { --in: 420ms; }
  .cni-search, .cni-project { --in: 340ms; }
  .cni-temp { --in: 560ms; --ein: cubic-bezier(.33, 0, .2, 1); --out: 260ms; }
  .cni-clock { --in: 600ms; --ein: cubic-bezier(.3, .9, .4, 1); --out: 420ms; --eout: cubic-bezier(.3, .9, .4, 1); }

  /* 什么时候演：鼠标悬停、键盘聚焦、按下（触屏按住多久演多久）；系统开了「减少动态效果」不演（官方 ANIM 轴同样只在 no-preference 下推） */
  @media (prefers-reduced-motion: no-preference) {
    @media (hover: hover) {
      :global(.cni-host:hover:not(:disabled)) .cni { --cni-p: 1; transition: --cni-p var(--in) var(--ein), scale 220ms cubic-bezier(.34, 1.3, .64, 1); }
    }
    :global(.cni-host:focus-visible) .cni, :global(.cni-host:active:not(:disabled)) .cni {
      --cni-p: 1; transition: --cni-p var(--in) var(--ein), scale 220ms cubic-bezier(.34, 1.3, .64, 1); }
    /* 按下：图标往回收一点（60ms），松手弹回 */
    :global(.cni-host:active:not(:disabled)) .cni { scale: .9; transition: --cni-p var(--in) var(--ein), scale 60ms ease-out; }
  }

  /* ① 月桥 */
  .arch { stroke-linecap: butt; }
  .water { --c: clamp(0, (var(--cni-p) - .3) / .7, 1); transform-origin: 10px 10.9px; transform: scaleX(calc(1 - .3 * var(--c))); opacity: calc(1 - .8 * var(--c)); }
  .refl { --c: clamp(0, (var(--cni-p) - .2) / .8, 1);
    stroke-dasharray: calc(75.6 + 24.4 * var(--c)) 200; stroke-dashoffset: calc(-12.2 * (1 - var(--c)));
    stroke-width: calc(var(--cni-sw, 1.15px) * (.74 + .26 * var(--c))); opacity: calc(.5 + .48 * var(--c));
    transform: translateY(calc(-1.2px * var(--cni-p))); }

  /* ② 新对话：全页的彩色仍只留给星芒 */
  .spk { transform-origin: 10.4px 9.6px; transform: rotate(calc(60deg * var(--cni-p)));
    stroke: color-mix(in oklab, var(--coral) calc(clamp(0, var(--cni-p), 1) * 100%), currentColor); }
  .spk line { transform-origin: 10.4px 9.6px; --l: clamp(0, (var(--cni-p) - var(--d)) / .7, 1); transform: scale(calc(1 + var(--l) * (1 - var(--l)))); }

  /* ③ 搜索 */
  .lens { transform-origin: 8.7px 8.7px; transform: rotate(calc(-11deg * var(--cni-p))) translate(calc(-.25px * var(--cni-p)), calc(-.25px * var(--cni-p))); }
  .glint { --c: clamp(0, (var(--cni-p) - .15) / .85, 1); stroke-dasharray: calc(100 * var(--c)) 200; opacity: calc(.75 * var(--c)); stroke-width: calc(var(--cni-sw, 1.15px) * .87); }

  /* ④ 新建项目 */
  .lid1 { --l: clamp(0, (var(--cni-p) - .1) / .9, 1.2); transform-origin: 10px 2.45px; transform: translate(calc(.9px * var(--l)), calc(-1.7px * var(--l))) rotate(calc(6.4deg * var(--l))); }
  .lid2 { --l: clamp(0, var(--cni-p) / .85, 1.2); transform-origin: 10px 5.45px; transform: translate(calc(.5px * var(--l)), calc(-.65px * var(--l))) rotate(calc(3deg * var(--l))); }
  .box { transform-origin: 10px 17.45px; transform: scale(calc(1 - .04 * var(--cni-p)), calc(1 - .03 * var(--cni-p))); }
  .plus { --l: clamp(0, (var(--cni-p) - .25) / .75, 1.2); transform: translateY(calc(-1.1px * var(--l))); }

  /* ⑤ 新建临时对话 */
  .tb { transform: translateY(calc(-.4px * var(--cni-p))); }
  .dot { fill: currentColor; stroke: none; --l: clamp(0, (var(--cni-p) - var(--d)) / .5, 1); opacity: calc(1 - .72 * var(--l));
    transform-origin: var(--o); transform: translate(calc(-.9px * var(--l)), calc(.9px * var(--l))) scale(calc(1 - .3 * var(--l))); }

  /* ⑥ 定时触发 */
  .hh { transform-origin: 10px 10px; transform: rotate(calc(30deg * var(--cni-p))); }
  .mh { transform-origin: 10px 10px; transform: rotate(calc(390deg * var(--cni-p))); }
</style>
