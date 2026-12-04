<script>
  // 插件动作的小弹出菜单（消息操作排的「⋯」，ctx.ui.messageAction）：锚在按钮旁，fixed 定位、贴边收进视口；
  // 点外面 / Esc / 安卓返回收起。行 = 插件给的图标 + 文字，右侧小字标出自哪个插件。
  // 尺寸、进退场、方向键、关后焦点回「⋯」按钮：全站菜单那一套（app.css 的 --mm-*、lib/menuMotion.js）。
  import { pushBackLayer } from '../../lib/nav.js';
  import { menuPop, menuNav, backdropOut } from '../../lib/menuMotion.js';
  import { uiIcon } from '../../lib/pluginUi.svelte.js';
  import { t } from '../../lib/i18n.js';

  // anchor：触发按钮的 DOMRect；items：[{ plugin, pluginName, id, label, icon }]
  let { anchor, items = [], onPick, onClose } = $props();

  const W = 236;
  const ROW = 40;   // 只用来估高度决定往上还是往下开：按触屏行高估，宁可宽裕
  const pos = $derived.by(() => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const h = Math.min(items.length * ROW + 12, 300);
    const left = Math.max(8, Math.min(anchor.left, vw - W - 8));
    const below = vh - anchor.bottom - 8 >= h || anchor.top < h + 8;
    return below ? `left:${left}px;top:${anchor.bottom + 4}px` : `left:${left}px;bottom:${vh - anchor.top + 4}px`;
  });

  $effect(() => pushBackLayer(() => onClose?.()));
</script>

<button class="pm-bd" data-mm-bd aria-label={t('关闭')} tabindex="-1" onclick={() => onClose?.()} out:backdropOut></button>
<div class="pm mm-stagger" role="menu" style={pos} use:menuNav={{ onClose }} transition:menuPop={{ at: anchor }}>
  {#each items as a (a.plugin + '/' + a.id)}
    <button class="pm-i" role="menuitem" title={a.pluginName} onclick={() => { onPick?.(a); onClose?.(); }}>
      <span class="pm-ic" aria-hidden="true">{@html uiIcon(a.icon)}</span>
      <span class="pm-lab">{a.label}</span>
      <span class="pm-from">{a.pluginName}</span>
    </button>
  {/each}
</div>

<style>
  .pm-bd { position: fixed; inset: 0; z-index: 70; border: 0; background: transparent; cursor: default; }
  .pm {
    position: fixed; z-index: 71; width: 236px; max-width: calc(100vw - 16px); max-height: 300px; overflow-y: auto; padding: var(--mm-pad);
    background: var(--q-card); border-radius: var(--mm-radius); box-shadow: var(--q-shadow);
    display: flex; flex-direction: column;
  }
  .pm-i { flex: none; display: flex; align-items: center; gap: var(--mm-gap); min-height: var(--mm-row-h); padding: 0 var(--mm-row-px); border-radius: var(--mm-row-r);
    width: 100%; text-align: left; color: var(--text); font-size: var(--mm-fs); transition: background-color 60ms ease; }
  .pm-i:active { background: var(--hover); }
  @media (hover: hover) { .pm-i:hover { background: var(--hover); } }
  .pm-i:focus-visible { outline: none; background: var(--hover); }
  /* 点中的那一行先亮一下，菜单退场那段时间里一直亮着（menuNav 运行时挂的类） */
  .pm-i:global(.mm-picked) { background: var(--hover-strong); }
  .pm-ic { width: 17px; height: 17px; flex: none; display: flex; color: var(--serif); }
  .pm-ic :global(svg) { width: 100%; height: 100%; }
  .pm-lab { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .pm-from { flex: none; max-width: 40%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11.5px; color: var(--muted); }
</style>
