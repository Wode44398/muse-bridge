<script>
  // Claude 页左缘的侧栏把手（触屏）：一根竖着的小圆条，按住横向拖＝把侧栏跟手拉出来 / 推回去。
  // 拖的逻辑在 lib/claudePage/sidePull.svelte.js，这里只画把手、接指针，并把自己占的那一小块报给系统
  //（lib/backGestureExclusion.js）——它贴着屏幕左缘，不报的话一按就被安卓的侧滑返回抢走。
  //
  // 宿主把它挂在 .panes 里（.panes 的左缘＝常驻侧栏的右缘），侧列档里侧栏多宽它就跟到哪；手机档侧栏是
  // 盖上来的抽屉、.panes 不动，由 shift 把它带到抽屉右缘上。
  //   open：侧栏此刻是否开着；shift：手机档里随抽屉走的位移（px）；front：正骑在抽屉和遮罩上（抬层、加深）；
  //   column：侧列档；onToggle：键盘 / 读屏的开合。
  import { ui } from '../../lib/state.svelte.js';
  import { layout } from '../../lib/layout.svelte.js';
  import { tc } from '../../lib/i18n.js';
  import { setBackExclusion } from '../../lib/backGestureExclusion.js';

  let { pull, open = false, shift = 0, front = false, column = false, onToggle } = $props();
  let el = $state();

  // 把手盖着的那一小块底下是什么（正文左缘的复制键之类）
  function below(x, y) {
    if (!el) return null;
    el.style.pointerEvents = 'none';
    const hit = document.elementFromPoint(x, y);
    el.style.pointerEvents = '';
    return hit;
  }
  function onUp(e) {
    if (pull.up(e) !== 'tap') return;
    // 没拖、只是点了一下：底下有能点的东西就算点它的，把手不该吃掉这一下；什么都没有才探一下头，提示这里能拉
    const hit = below(e.clientX, e.clientY)
      ?.closest?.('button, a[href], input, textarea, select, summary, label, [role="button"], [contenteditable="true"]');
    if (!hit) { pull.nudge(); return; }
    if (hit.matches('input, textarea, select, [contenteditable="true"]')) hit.focus();
    else hit.click();
  }
  // 指针的轻点已经在 onUp 里处理；这里只认键盘和读屏发的点击（detail 为 0）
  function onClick(e) { if (e.detail === 0) onToggle?.(!open); }
  function onKey(e) {
    if (e.key === 'ArrowRight' && !open) { e.preventDefault(); onToggle?.(true); }
    else if (e.key === 'ArrowLeft' && open) { e.preventDefault(); onToggle?.(false); }
  }

  // —— 系统返回手势排除区 ——
  // 只在把手真的露在最上面时报：换了页（本页 display:none）、被设置 / 搜索 / 弹窗盖住时清掉。
  // 盖住它的东西五花八门，没法逐个订阅，所以每次交互收尾和系统返回之后量一次「把手中心点最上面是不是它自己」。
  let timer = 0;
  function sync() {
    // 正被带着走时不量（位置还在变）；落定后 live 变回 false 会再排一次
    if (!el || document.hidden || pull.live) return;
    // 本页休眠着（人在别的分页）：把手不在屏上，不用量。这一步只看类名、不碰排版——
    // 原先不管人在哪页，每次点按抬手后 340ms 都量一次（强制排版 + 命中测试），正好落在别的页刚点开的菜单动画中间
    if (el.closest('.dormant')) { setBackExclusion(null); return; }
    const r = el.getBoundingClientRect();
    // 侧栏开着时把手在侧栏右缘上，离屏幕边缘远，系统手势够不着，不用占排除区的额度
    if (r.width < 1 || r.height < 1 || r.left > 40) { setBackExclusion(null); return; }
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    setBackExclusion(top && el.contains(top) ? r : null);
  }
  // 等开合 / 转场的过渡走完再量
  const later = () => { clearTimeout(timer); timer = setTimeout(sync, 340); };
  $effect(() => {
    void [open, front, column, pull.live, layout.w, layout.h, ui.screen, ui.morphing, ui.settingsOpen, ui.routinesOpen, ui.loginOpen];
    later();
  });
  $effect(() => {
    const evs = ['pointerup', 'pointercancel', 'keyup', 'resize', 'popstate', 'bridge:back', 'visibilitychange'];
    for (const n of evs) addEventListener(n, later, true);
    return () => {
      for (const n of evs) removeEventListener(n, later, true);
      clearTimeout(timer);
      setBackExclusion(null);
    };
  });
</script>

<button class="spull" data-side-pull class:live={pull.live} class:held={pull.held} class:front class:column bind:this={el}
  style:--sp-shift={shift + 'px'} style:--sp-rub={pull.rub + 'px'}
  aria-label={open ? tc('claude', '收起侧栏') : tc('claude', '展开侧栏')} aria-expanded={open}
  onpointerdown={pull.down} onpointermove={pull.move} onpointerup={onUp} onpointercancel={pull.up} onlostpointercapture={pull.up}
  onclick={onClick} onkeydown={onKey}><span class="bar"></span></button>

<style>
  /* 触摸区 26×96，条本体 4×48、离左缘 10（取自 Claude 手机 App：4×49dp、左 10dp、状态栏以下那块区域的竖直正中）。
     层级：平时只压过正文和左上角的浮钮；侧列档要压过侧栏右缘那条调宽度的隐形条；骑在抽屉上时压过抽屉和遮罩。 */
  .spull {
    position: absolute; left: 0; top: calc(var(--sat) + (100% - var(--sat)) / 2);
    width: 26px; height: 96px; margin-top: -48px; padding: 0; z-index: 31;
    background: none; border: 0; outline: none;
    touch-action: none; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
    transform: translateX(var(--sp-shift, 0px));
    /* 没在拖时跟着抽屉自己的开合走：时长曲线同 .drawer 的 transform */
    transition: transform .26s cubic-bezier(.22, 1, .36, 1);
  }
  .spull.column { z-index: 46; }
  .spull.front { z-index: 52; }
  .spull.live { transition: none; }

  .bar {
    position: absolute; left: 10px; top: 50%; width: 4px; height: 48px; margin-top: -24px; border-radius: 999px;
    background: color-mix(in srgb, var(--text) 38%, transparent);
    transform: translateX(var(--sp-rub, 0px));
    /* 松手：回弹着变回细条；拖过头的那点位移也弹回去 */
    transition:
      left var(--mo-base) var(--ea-settle), width var(--mo-base) var(--ea-settle),
      height var(--mo-base) var(--ea-settle), margin-top var(--mo-base) var(--ea-settle),
      background-color var(--mo-quick) var(--ea-fade), transform var(--mo-base) var(--ea-settle);
  }
  /* 按住：加粗、变实色（官方同款），要干脆；位移此刻逐帧跟手，不过渡 */
  .spull.held .bar {
    left: 8px; width: 8px; height: 54px; margin-top: -27px; background: var(--text);
    transition:
      left var(--mo-tap) var(--ea-std), width var(--mo-tap) var(--ea-std),
      height var(--mo-tap) var(--ea-std), margin-top var(--mo-tap) var(--ea-std),
      background-color var(--mo-tap) var(--ea-fade), transform 0s;
  }
  /* 骑在遮罩上：底是压暗的正文，条加深一档才看得见（按住时本来就是实色） */
  .spull.front:not(.held) .bar { background: color-mix(in srgb, var(--text) 62%, transparent); }
  .spull:focus-visible .bar { background: var(--coral); }
  @media (prefers-reduced-motion: reduce) { .spull, .bar, .spull.held .bar { transition: none; } }
</style>
