<script>
  // 工作空间 · 桌面版（FilesDesktop）的快速查看卡片（空格）：玻璃底加高光边，从那一项的图标长出来、再收回去（动作在 fdQuick）。
  // 换一个文件时里面的内容交叉淡换。P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { liquidPress } from '../../../lib/liquid/press.js';
  import { t } from '../../../lib/i18n.js';
  import { fmtSize } from '../../../lib/files/common.js';
  import { M } from '../../../lib/files/wsMotion.js';
  import { fileIconHtml, fmtTime, folderIconHtml, ln, typeLabel } from './fdLook.js';

  const { P } = $props();
  const q = $derived(P.ql);
  const it = $derived(q?.item || null);
  const facts = $derived.by(() => {
    if (!it) return '';
    const m = P.metaOf(it), out = [typeLabel(it)];
    if (it.isDir) { if (m?.n != null) out.push(t('{n} 项', { n: m.n })); } else out.push(fmtSize(it.size));
    if (m?.w > 0 && m?.h > 0) out.push(`${m.w} × ${m.h}`);
    if (P.durOf(it)) out.push(P.durOf(it));
    return out.join(' · ');
  });
  const xin = (node, { y = 6 } = {}) => (M.reduced ? { duration: 0 } : { duration: 180 * M.scale, delay: 40 * M.scale, css: (u) => `opacity:${u.toFixed(3)}; transform: translateY(${((1 - u) * y).toFixed(2)}px)` });
  const xout = () => (M.reduced ? { duration: 0 } : { duration: 90 * M.scale, css: (u) => `opacity:${u.toFixed(3)}; pointer-events:none` });
  const openFull = () => { const x = it; P.closeQuick(); if (x) P.openItem(x); };
</script>

{#if q && it}
  <div class="fd-qlwrap" class:on={P.qlOn}>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="fd-qldim" onclick={P.closeQuick}></div>
    <div class="fd-ql" role="dialog" aria-label={t('快速查看')} bind:this={P.qlCard} style="left:{q.geo.L}px; top:{q.geo.T}px; width:{q.geo.W}px; height:{q.geo.H}px">
      <div class="fd-ql-head">
        <div class="t">{#key it.rel}<div class="fd-ql-ti" in:xin={{ y: 4 }} out:xout><b>{it.name}</b><small>{facts}</small></div>{/key}</div>
        <button type="button" class="fd-btn" use:liquidPress aria-label={t('关闭')} onclick={P.closeQuick}>{@html ln('close', 16, 1.8)}</button>
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="fd-ql-stage" ondblclick={openFull}>
        {#key it.rel + '|' + q.pane.type}
          <div class="fd-ql-pane" class:media={q.pane.type === 'img' && !!q.pane.url} class:text={q.pane.type === 'text' && q.pane.text != null} in:xin out:xout>
            {#if q.pane.type === 'img' && q.pane.url}
              <img class="full" src={q.pane.url} alt="" draggable="false" decoding="async" />
              {#if q.pane.play}<i class="fd-ql-play">{@html ln('play', 26)}</i>{/if}
            {:else if q.pane.type === 'text' && q.pane.text != null}
              <pre>{q.pane.text}</pre>
            {:else}
              {#if it.isDir}{@html folderIconHtml(it.name, 112, { repo: !!P.metaOf(it)?.repo, empty: P.metaOf(it)?.n === 0 })}{:else}{@html fileIconHtml(it.name, 112)}{/if}
              <b>{it.name}</b>
              <span>{facts}</span>
              <span>{t('修改于 {time}', { time: fmtTime(it.mtime) })}</span>
            {/if}
          </div>
        {/key}
      </div>
      <div class="fd-ql-foot"><span><kbd>←</kbd><kbd>→</kbd>{t('切换文件')}</span><span><kbd>{t('空格')}</kbd>{t('关闭')}</span><span><kbd>Enter</kbd>{t('打开')}</span></div>
    </div>
  </div>
{/if}
