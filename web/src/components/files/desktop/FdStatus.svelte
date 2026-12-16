<script>
  // 工作空间 · 桌面版（FilesDesktop）的状态栏：项数（数字是滚的）、已选几项与总大小、隐藏项的开关、正在忙什么、图标大小的滑块。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import Slider from '../../ios27/Slider.svelte';
  import { t } from '../../../lib/i18n.js';
  import { fmtSize } from '../../../lib/files/common.js';
  import { tip } from '../../preview/kit/tooltip.js';
  import { ln } from './fdLook.js';
  import { roll } from './fdMotion.js';
  import { ICON_MAX, ICON_MIN } from './fdZoom.svelte.js';

  const { P } = $props();
  // 「21 项」「已选 3 项」里只滚数字：把整句译文按数字拆成前后两截（英文单复数照字典走）
  const parts = (s, n) => { const i = s.indexOf(String(n)); return i < 0 ? ['', s] : [s.slice(0, i), s.slice(i + String(n).length)]; };
  const loadingNow = $derived(P.listBusy && !P.rows.length);
  const total = $derived(P.rows.length);
  const totalTx = $derived(parts(t('{n} 项', { n: total }), total));
  // 选中清空以后那一截还要淡出去：数字停在最后一次的值上
  let lastSel = $state(1);
  $effect(() => { const n = P.selected.size; if (n) lastSel = n; });
  const selTx = $derived(parts(t('已选 {n} 项', { n: lastSel }), lastSel));
  const backToList = () => { try { P.rowsEl?.focus({ preventScroll: true }); } catch {} };
</script>

<footer class="fd-status" class:has-sel={P.selected.size > 0}>
  <span>{totalTx[0]}</span><span use:roll={loadingNow ? '…' : total}></span><span>{totalTx[1]}</span>
  {#if P.hidSwitch}
    <button type="button" class="fd-st-hid" use:tip={{ label: P.showHidden ? t('不显示隐藏项') : t('显示隐藏项'), kbd: 'Ctrl+H' }} onclick={P.toggleHidden}>{P.showHidden ? t('不显示隐藏项') : t('{n} 个隐藏项', { n: P.hidTotal })}</button>
  {/if}
  {#if P.statusNote}<span class="fd-st-note">{P.statusNote}</span>{/if}
  <span class="fd-st-sel"><span>{selTx[0]}</span><span use:roll={lastSel}></span><span>{selTx[1]}</span>{#if P.selSize > 0}<span class="fd-st-size">· {fmtSize(P.selSize)}</span>{/if}</span>
  <span class="fd-st-sp"></span>
  {#if P.busyLabel}<span class="fd-st-busy"><span class="ws-spin"></span>{P.busyLabel}</span>{:else if P.listBusy && P.rows.length}<span class="fd-st-busy"><span class="ws-spin"></span></span>{/if}
  <!-- 图标大小：kit 的滑块，值一路变图标就一路跟着变。只在图标视图出；不抢键盘焦点（方向键留给列表） -->
  <span class="fd-zoom" aria-hidden={P.view !== 'grid'} use:tip={{ label: t('图标大小'), kbd: t('Ctrl+= / Ctrl+− / Ctrl+滚轮') }}>
    {@html ln('grid', 13)}
    <div class="fd-zoomsl"><Slider value={(P.iconSize - ICON_MIN) / (ICON_MAX - ICON_MIN)} label={t('图标大小')} disabled={P.view !== 'grid'}
      oninput={(v) => P.setIconSize(ICON_MIN + v * (ICON_MAX - ICON_MIN))} onend={backToList} /></div>
  </span>
</footer>
