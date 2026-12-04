<!-- Clawd 的节目单（长按 / 右键他）：按分组点播动作，顺带三个开关。从他身上长出来，头顶放不下就开在脚下。 -->
<script>
  // 尺寸、进退场、Esc、关后焦点：全站菜单那一套（app.css 的 --mm-*、lib/menuMotion.js）。
  import { pushBackLayer } from '../../lib/nav.js';
  import { menuPop, menuNav, backdropOut } from '../../lib/menuMotion.js';
  import { ACTS, GROUPS } from '../../lib/clawdPet/acts.js';
  import { t, tc } from '../../lib/i18n.js';

  // anchor：他的身子在视口里的矩形；sprites / dpr：画小图用；scene：Claude 此刻在做什么（'idle' = 没在干活）
  let { anchor, sprites, dpr = 1, scene = 'idle', quiet = false, sound = false, onPick, onQuiet, onSound, onAway, onClose } = $props();

  const DOING = {
    think: () => t('陪 Claude 想事情'), read: () => t('陪 Claude 读文件'), search: () => t('帮 Claude 找东西'), web: () => t('陪 Claude 上网查'),
    code: () => t('陪 Claude 跑命令'), write: () => t('陪 Claude 改代码'), compose: () => t('陪 Claude 写东西'), plan: () => t('陪 Claude 列计划'),
    agents: () => t('看 Claude 派活'), mcp: () => t('陪 Claude 调连接器'), draw: () => t('等 Claude 画出来'), listen: () => t('听 Claude 做的声音'),
    upload: () => t('帮你搬文件'), compact: () => t('陪 Claude 理上下文'), bg: () => t('等后台任务'), blocked: () => t('在等你'), limit: () => t('等额度恢复'),
  };
  const doing = $derived(DOING[scene] ? DOING[scene]() : quiet ? t('安静待着') : t('闲着'));

  let group = $state(GROUPS[0][0]);
  const tiles = $derived(Object.values(ACTS).filter((a) => a.group === group));

  // 位置：对着他居中，贴边收进视口；头顶够高（或者比脚下宽裕）就往上开
  const W = 340, NEED = 320;
  const place = (() => {
    const vw = window.innerWidth, vh = window.innerHeight, w = Math.min(W, vw - 16);
    const left = Math.round(Math.max(8, Math.min(anchor.left + anchor.width / 2 - w / 2, vw - w - 8)));
    const up = anchor.top - 18 >= NEED || anchor.top >= vh - anchor.bottom;
    const room = Math.max(160, (up ? anchor.top : vh - anchor.bottom) - 18);
    return { up, style: `left:${left}px;width:${w}px;max-height:${room}px;` + (up ? `bottom:${Math.round(vh - anchor.top + 10)}px` : `top:${Math.round(anchor.bottom + 10)}px`) };
  })();

  // 小图：每张 34 格宽，放大成整数倍设备像素（不糊），最宽 68 像素
  function thumb(node, th) {
    const s = Math.max(1, Math.floor(68 * dpr / 34)), cv = sprites.thumb(th[0], th[1], s);
    cv.style.width = cv.width / dpr + 'px'; cv.style.height = cv.height / dpr + 'px';
    node.appendChild(cv);
  }

  // 页签下面那块底色跟着选中的页签滑过去；换分组时格子区从现在的高度长（缩）到新的高度
  let tabsEl = $state(), gridEl = $state(), ink = $state(''), gridH = $state('');
  $effect(() => {
    group;
    const tab = tabsEl && tabsEl.querySelector('[aria-selected="true"]');
    if (tab) { ink = `width:${tab.offsetWidth}px;transform:translateX(${tab.offsetLeft}px)`; try { tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {} }
    if (gridEl) gridH = gridEl.offsetHeight + 'px';
  });

  $effect(() => pushBackLayer(() => onClose?.()));

  // 节目单是长按他打开的：松手那一下的 click 会落在刚铺上来的遮罩上，不能算「点外面关掉」。遮罩自己收到过一次按下之后才认
  let armed = false;
</script>

<button class="cm-bd" data-mm-bd aria-label={t('关闭')} tabindex="-1" onpointerdown={() => (armed = true)} onclick={() => { if (armed) onClose?.(); }} oncontextmenu={(e) => { e.preventDefault(); onClose?.(); }} out:backdropOut></button>
<div class="cm" role="dialog" tabindex="-1" aria-label={t('Clawd 的节目单')} style={place.style} oncontextmenu={(e) => e.preventDefault()}
  use:menuNav={{ onClose }} transition:menuPop={{ at: anchor }}>
  <div class="cm-head">
    <span class="cm-name">Clawd</span>
    <span class="cm-doing">{doing}</span>
    <button class="cm-opt" type="button" aria-pressed={quiet} title={t('少动一点：不自己找节目演')} onclick={() => onQuiet?.(!quiet)}>{t('安静')}</button>
    <button class="cm-opt" type="button" aria-pressed={sound} title={t('动作带一点音效')} onclick={() => onSound?.(!sound)}>{tc('clawd', '声音')}</button>
    <button class="cm-opt" type="button" title={t('只露半个脑袋，点他一下再出来')} onclick={() => onAway?.()}>{t('回屋')}</button>
  </div>
  <div class="cm-tabs" role="tablist" bind:this={tabsEl}>
    <span class="cm-ink" style={ink} aria-hidden="true"></span>
    {#each GROUPS as [id, label] (id)}
      <button class="cm-tab" type="button" role="tab" aria-selected={group === id} onclick={() => (group = id)}>{label()}</button>
    {/each}
  </div>
  <div class="cm-body" style:height={gridH}>
    <div class="cm-grid mm-stagger" role="menu" aria-label={t('动作')} bind:this={gridEl}>
      {#each tiles as a (a.id)}
        <button class="cm-tile" type="button" role="menuitem" onclick={() => onPick?.(a.id)}>
          <span class="cm-th" use:thumb={a.thumb} aria-hidden="true"></span>
          <span class="cm-lab">{a.label()}</span>
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .cm-bd { position: fixed; inset: 0; z-index: 70; border: 0; background: transparent; cursor: default; }
  .cm {
    position: fixed; z-index: 71; display: flex; flex-direction: column; overflow: hidden;
    background: var(--q-card); border-radius: 14px; box-shadow: var(--q-shadow); color: var(--text); font-size: 13px; line-height: 18px;
  }
  .cm-head { flex: none; display: flex; align-items: center; gap: 6px; padding: 10px 8px 6px 14px; }
  .cm-name { font-weight: 600; font-size: 14px; }
  .cm-doing { flex: 1; min-width: 0; margin-left: 2px; color: var(--muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .cm-opt, .cm-tab { flex: none; height: 28px; padding: 0 9px; border: 0; border-radius: 8px; background: none; color: var(--muted); font: inherit; white-space: nowrap;
    transition: background-color var(--mo-micro) var(--ea-std), color var(--mo-micro) var(--ea-std); }
  .cm-opt:active { background: var(--hover); color: var(--text); }
  .cm-opt[aria-pressed="true"] { background: var(--hover-strong); color: var(--text); }
  /* 七个页签在 340 宽里正好排满（中文）；英文更长，横向滑 */
  .cm-tabs { flex: none; position: relative; display: flex; gap: 2px; padding: 0 6px; overflow-x: auto; scrollbar-width: none; }
  .cm-tabs::-webkit-scrollbar { display: none; }
  .cm-tab { position: relative; z-index: 1; padding: 0 8px; }
  .cm-tab[aria-selected="true"] { color: var(--text); }
  .cm-ink { position: absolute; left: 0; top: 0; height: 28px; border-radius: 8px; background: var(--hover-strong);
    transition: transform var(--mo-quick) var(--ea-mm-out), width var(--mo-quick) var(--ea-mm-out); }
  /* 格子区的高度写死成量出来的数，换分组时才有得过渡；格子多到放不下（屏太矮）就在里面滚 */
  .cm-body { flex: 0 1 auto; min-height: 0; overflow-x: hidden; overflow-y: auto; transition: height var(--mo-quick) var(--ea-mm-out); }
  .cm-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; padding: 8px; align-items: end; }
  .cm-tile { display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; padding: 6px 2px 5px; border: 0; border-radius: 10px; background: none;
    color: var(--muted); font-size: 12px; line-height: 16px; transition: background-color 60ms ease, color 60ms ease; }
  .cm-tile:active { background: var(--hover); color: var(--text); }
  .cm-tile:focus-visible { outline: none; background: var(--hover); color: var(--text); }
  .cm-tile:global(.mm-picked) { background: var(--hover-strong); color: var(--text); }
  .cm-opt:focus-visible, .cm-tab:focus-visible { outline: none; background: var(--hover); color: var(--text); }
  @media (hover: hover) {
    .cm-opt:hover:not([aria-pressed="true"]) { background: var(--hover); color: var(--text); }
    .cm-tab:hover { color: var(--text); }
    .cm-tile:hover { background: var(--hover); color: var(--text); }
  }
  .cm-th { display: flex; align-items: flex-end; justify-content: center; min-height: 38px; }
  .cm-th :global(canvas) { display: block; image-rendering: pixelated; }
  .cm-lab { max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) { .cm-ink, .cm-body { transition: none; } }
</style>
