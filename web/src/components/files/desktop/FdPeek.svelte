<script>
  // 工作空间 · 桌面版（FilesDesktop）的右侧预览窗格（Alt+P）：选中一项给图标 / 大图 + 信息，选多项给一叠图标与总大小，没选给当前文件夹。
  // 换内容是交叉淡换；按住方向键连着换时不淡（名字即时跟上），大图晚一点再取。开合是弹簧、分隔条能拖（见 fdLayout）。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { untrack } from 'svelte';
  import { cloudFileUrl } from '../../../lib/preview.svelte.js';
  import { nativeWorkspaceThumbnail } from '../../../lib/nativeDesktop.js';
  import { liquidPress } from '../../../lib/liquid/press.js';
  import { t } from '../../../lib/i18n.js';
  import { cloudThumbable } from '../../../lib/fileGrid.js';
  import { fmtSize } from '../../../lib/files/common.js';
  import { M } from '../../../lib/files/wsMotion.js';
  import { tip } from '../../preview/kit/tooltip.js';
  import { fileIconHtml, fmtFull, folderIconHtml, joinPath, ln, nativeThumbWanted, typeLabel } from './fdLook.js';

  const { P } = $props();

  const sel = $derived(P.peekLive ? P.rows.filter((r) => P.selected.has(r.rel)) : []);
  const one = $derived(sel.length === 1 ? sel[0] : null);
  // 换的是「看的是谁」才交叉淡换（同一项的大小、缩略图晚到不算）
  const key = $derived(one ? 'f:' + one.rel : sel.length ? 'm:' + sel.length : 'd:' + P.locationId + '/' + P.mode + '/' + P.path);
  let fast = false, at = 0;
  $effect.pre(() => { key; const now = performance.now(); fast = now - at < 160; at = now; });
  const pkIn = () => (fast || M.reduced ? { duration: 0 } : { duration: 140 * M.scale, delay: 50 * M.scale, css: (u) => `opacity:${u.toFixed(3)}; transform: translateY(${((1 - u) * 4).toFixed(2)}px)` });
  const pkOut = () => (fast || M.reduced ? { duration: 0 } : { duration: 80 * M.scale, css: (u) => `opacity:${u.toFixed(3)}; pointer-events:none` });

  // 大图：晚 70ms 再取（按住方向键连着换时不白取一串）
  let big = $state({ rel: '', url: '' });
  let seq = 0;
  $effect(() => {
    const it = one;
    return untrack(() => {
      const my = ++seq;
      if (!it || it.isDir || it.busy) { if (big.rel || big.url) big = { rel: '', url: '' }; return; }
      if (big.rel !== it.rel) big = { rel: it.rel, url: '' };
      const timer = setTimeout(() => {
        if (my !== seq) return;
        if (!P.nativeFs) { if (cloudThumbable(it.name, true)) big = { rel: it.rel, url: cloudFileUrl(it.rel, { grid: true, mt: it.mtime, ws: P.wsRoot }) }; return; }
        if (nativeThumbWanted(it.name, true) !== 'thumb') return;
        // 系统给的若是类型图标而不是真缩略图（没有缩略图的类型回落成 32 / 48 的小方块）：不放大成一团糊，留着类型图标
        nativeWorkspaceThumbnail(it.rel, 512, P.locationId).then((r) => { if (my === seq && r?.dataUrl && !(r.width > 0 && r.width <= 64 && r.height <= 64)) big = { rel: it.rel, url: r.dataUrl }; }).catch(() => {});
      }, 70);
      return () => clearTimeout(timer);
    });
  });
  function bigLoaded(e) {
    const im = e.currentTarget;
    if (im.naturalWidth <= 64 && im.naturalHeight <= 64) { big = { rel: big.rel, url: '' }; return; }
    im.classList.add('ok');
  }
  const selSize = $derived(sel.reduce((s, r) => s + (r.isDir ? P.dirSizeOf(r)?.size || 0 : r.size || 0), 0));
  const dirCount = (list) => { const d = list.filter((r) => r.isDir).length, f = list.length - d; return [f ? t('{n} 个文件', { n: f }) : '', d ? t('{n} 个文件夹', { n: d }) : ''].filter(Boolean).join(' · '); };
  const whereOf = (it) => (P.absOk ? joinPath(P.curLoc.abs, it.parent ?? P.parentOf(it.rel)) : it.parent || P.rootLabel);
  const FAN = [[0, 0, 0], [-10, -14, 4], [10, 14, 7]];
  const curName = $derived(P.mode === 'recent' && !P.searching ? t('最近') : P.segs.length ? P.segs[P.segs.length - 1] : P.rootLabel);
</script>

{#snippet art(it, size)}
  {#if it.isDir}{@html folderIconHtml(it.name, size, { repo: !!P.metaOf(it)?.repo, empty: P.metaOf(it)?.n === 0 })}{:else}{@html fileIconHtml(it.name, size)}{/if}
{/snippet}

<aside class="fd-peek" aria-label={t('预览窗格')}>
  <div class="fd-peek-in">
    {#if P.peekLive}
      {#key key}
        <div class="fd-pk" in:pkIn out:pkOut>
          {#if one}
            <div class="fd-pk-art">
              {@render art(one, 96)}
              {#if big.rel === one.rel && big.url}
                <img class="big" src={big.url} alt="" draggable="false" decoding="async" onload={bigLoaded} onerror={() => (big = { rel: one.rel, url: '' })} />
                {#if P.durOf(one)}<b class="fd-dur">{P.durOf(one)}</b>{/if}
              {/if}
            </div>
            <div class="fd-pk-nm" title={one.name}>{one.name}</div>
            <div class="fd-pk-kind">{typeLabel(one)}</div>
            <dl class="fd-pk-kv">
              <div><dt>{t('大小')}</dt><dd>{one.isDir ? P.dirSizeLabel(one) : fmtSize(one.size)}{#if one.isDir && P.metaOf(one)?.n != null}{' · '}{t('{n} 项', { n: P.metaOf(one).n })}{/if}</dd></div>
              {#if P.metaOf(one)?.w > 0}<div><dt>{t('分辨率')}</dt><dd>{P.metaOf(one).w} × {P.metaOf(one).h}</dd></div>{/if}
              {#if P.durOf(one)}<div><dt>{t('时长')}</dt><dd>{P.durOf(one)}</dd></div>{/if}
              <div><dt>{t('修改时间')}</dt><dd>{fmtFull(one.mtime)}</dd></div>
              <div><dt>{t('位置')}</dt><dd class="path">{whereOf(one)}</dd></div>
            </dl>
            <div class="fd-pk-acts">
              <button type="button" class="pri" use:liquidPress onclick={() => P.openItem(one)}>{t('打开')}</button>
              {#if !one.isDir}<button type="button" use:liquidPress use:tip={{ label: t('快速查看'), kbd: t('空格') }} onclick={() => P.openQuick(one)}>{t('快速查看')}</button>{/if}
            </div>
          {:else if sel.length}
            <div class="fd-pk-art"><div class="fd-pk-fan">
              {#each sel.slice(0, 3).reverse() as it, i (it.rel)}
                {@const k = Math.min(sel.length, 3) - 1 - i}
                <div style:transform="translate({FAN[k][1]}px, {FAN[k][2]}px) rotate({FAN[k][0]}deg)">{@render art(it, 72)}</div>
              {/each}
            </div></div>
            <div class="fd-pk-nm">{t('已选 {n} 项', { n: sel.length })}</div>
            <div class="fd-pk-kind">{dirCount(sel)}{#if selSize > 0}{' · '}{fmtSize(selSize)}{/if}</div>
          {:else if P.mode === 'recent' && !P.searching}
            <div class="fd-pk-art"><span style="color:var(--tx3)">{@html ln('clock', 56, 1.2)}</span></div>
            <div class="fd-pk-nm">{t('最近')}</div>
            <div class="fd-pk-kind">{t('{n} 项', { n: P.rows.length })}</div>
          {:else}
            <div class="fd-pk-art">{@html folderIconHtml(curName, 96, { empty: !P.rows.length && !P.listBusy })}</div>
            <div class="fd-pk-nm">{curName}</div>
            <div class="fd-pk-kind">{P.listBusy && !P.rows.length ? t('正在读取…') : t('{n} 项', { n: P.rows.length })}</div>
            {#if P.absOk && P.inBrowse}<dl class="fd-pk-kv"><div><dt>{t('位置')}</dt><dd class="path">{P.curAbs}</dd></div></dl>{/if}
            <div class="fd-pk-empty">{t('选中一个文件即可在这里预览')}</div>
          {/if}
        </div>
      {/key}
    {/if}
  </div>
</aside>
