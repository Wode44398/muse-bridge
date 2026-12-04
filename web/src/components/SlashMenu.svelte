<script>
  // 输入栏「/」命令菜单（纯渲染：过滤/键盘/选中都在 Composer 里）。行 = /名字 + 参数提示 +
  // 一行省略的描述；mousedown 拦掉默认行为，点选不会把焦点从输入框抢走。
  // 插件命令（ctx.ui.command，带 plugin / pluginName）排在前面，按插件分组、组头标插件名；内置命令跟在后面。
  // 尺寸与进退场是全站菜单那一套；条目不逐条进场——列表跟着每敲一个字重排，逐条进场会一直闪。
  // 键盘与焦点仍全在 Composer（焦点不离开输入框），menuNav 只管点中的那一行先亮一下。
  import { t, tr } from '../lib/i18n.js';
  import { menuPop, menuNav } from '../lib/menuMotion.js';
  let { items = [], active = 0, onPick, onHover } = $props();
  let listEl = $state();
  $effect(() => {
    const el = listEl && listEl.querySelectorAll('.sm-row')[active];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  });
  const keyOf = (c) => (c.plugin ? c.plugin + '/' : '') + c.name;
  // 从光标那儿长出来（「/」就在光标前）；量不到就退回定位父级（整个输入卡）
  function caret() {
    try {
      const r = getSelection()?.getRangeAt(0)?.getBoundingClientRect();
      return r && (r.width || r.height) ? r : null;
    } catch { return null; }
  }
</script>

<div class="sm" role="listbox" aria-label={t('斜杠命令')} bind:this={listEl}
  use:menuNav={{ keys: false, esc: false, focus: false, restore: null }} transition:menuPop={{ at: caret }}>
  {#each items as c, i (keyOf(c))}
    {#if c.plugin && (i === 0 || items[i - 1].plugin !== c.plugin)}
      <div class="sm-head" role="presentation">{c.pluginName || c.plugin}</div>
    {:else if !c.plugin && i > 0 && items[i - 1].plugin}
      <div class="sm-sep" role="presentation"></div>
    {/if}
    <button class="sm-row" class:on={i === active} role="option" aria-selected={i === active}
      onmousedown={(e) => e.preventDefault()} onclick={() => onPick && onPick(c)} onpointerenter={() => onHover && onHover(i)}>
      <span class="sm-ln">
        <span class="sm-name">/{c.name}{#if c.argumentHint}<span class="sm-arg"> {c.argumentHint}</span>{/if}</span>
        {#if c.description}<span class="sm-desc">{c.plugin ? c.description : tr(c.description)}</span>{/if}
      </span>
    </button>
  {/each}
</div>

<style>
  /* 全站菜单那一套：圆角 12、内边距 5、行高 32（触屏 40）、行圆角 8；进退场由 transition:menuPop 管 */
  .sm {
    position: absolute; left: 0; right: 0; bottom: calc(100% + 8px); z-index: 61;
    max-height: 46vh; overflow-y: auto; overscroll-behavior: contain; padding: var(--mm-pad);
    background: var(--q-card); border-radius: var(--mm-radius); box-shadow: var(--q-shadow);
  }
  /* 行高 32 起；名字与说明字号不同，按基线对齐放在里面那一层，外层只管竖直居中 */
  .sm-row { width: 100%; min-height: var(--mm-row-h); display: flex; align-items: center; padding: 0 var(--mm-row-px); border-radius: var(--mm-row-r); text-align: left; min-width: 0; }
  .sm-row.on { background: var(--hover); }
  .sm-row:global(.mm-picked) { background: var(--hover-strong); }
  .sm-ln { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: var(--mm-gap); }
  .sm-name { flex: none; max-width: 55%; font-size: var(--mm-fs); color: var(--text); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .sm-arg { color: var(--muted); font-size: 12px; margin-left: 5px; }
  .sm-desc { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  /* 插件组头：小号灰字，和行文字左缘对齐 */
  .sm-head { padding: 6px var(--mm-row-px) 4px; font-size: var(--mm-head-fs); line-height: 15px; color: var(--muted); letter-spacing: .02em; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .sm-sep { height: 1px; margin: var(--mm-sep-my) var(--mm-sep-mx); background: var(--divider); }
</style>
