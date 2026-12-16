<script>
  // 工作空间 · 桌面版（FilesDesktop）的侧栏：通用（会话目录 / 最近）+ 位置（连远端服务端时分「服务器」「这台电脑」两组）。
  // 选中是一块滑过去的底，不是各行自己亮；位置行也是拖放的落点（移到那个位置的根）。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { untrack } from 'svelte';
  import { me } from '../../../lib/state.svelte.js';
  import { dropZone } from '../../../lib/dragdrop.svelte.js';
  import { t, tc } from '../../../lib/i18n.js';
  import { pathLeaf } from '../../../lib/files/pickerRecents.js';
  import { foldAbs, ln, locIconHtml } from './fdLook.js';
  import { slideTo } from './fdMotion.js';

  const { P } = $props();
  let inEl = $state(), bgEl = $state();
  const recentOn = $derived(P.mode === 'recent' && !P.searching);
  // 哪一行亮着（键）：会话目录 / 最近 / 某个位置
  const curKey = $derived(P.atHome ? 'home' : recentOn ? 'recent' : [...P.srvSide, ...P.pcSide].find((l) => P.locOn(l))?.id ?? '');
  let shown = false;
  $effect(() => {
    const key = curKey; P.srvSide; P.pcSide;
    untrack(() => {
      const bg = bgEl, cur = key ? inEl?.querySelector(`.fd-sr[data-side="${CSS.escape(key)}"]`) : null;
      if (!bg) return;
      if (!cur) { bg.classList.remove('on'); shown = false; return; }
      const to = `translateY(${cur.offsetTop}px)`;
      if (!shown) { bg.getAnimations().forEach((a) => a.cancel()); bg.style.transform = to; } else slideTo(bg, to);
      bg.classList.add('on'); shown = true;
    });
  });
  const stopCtx = (e) => e.preventDefault();
</script>

{#snippet locRow(loc)}
  <button type="button" class="fd-sr" class:cur={P.locOn(loc)} class:hot={P.zoneHot('fd-side:' + loc.id)} data-side={loc.id} use:dropZone={P.sideZone(loc)}
    title={P.nativeOk || loc.pc || me.kind === 'admin' ? loc.abs || undefined : undefined}
    onclick={() => P.selectLocation(loc.id)} oncontextmenu={(e) => P.openLocMenu(e, loc)}>
    <span class="fd-sr-ic">{@html locIconHtml(loc, 18)}</span><span class="fd-sr-nm">{P.locName(loc)}</span>
  </button>
{/snippet}

<aside class="fd-side">
  <div class="fd-side-in" bind:this={inEl}>
    <i class="fd-sr-bg" bind:this={bgEl}></i>
    {#if P.homeAbs || P.canRecent}<div class="fd-sh">{tc('explorer', '快速访问')}</div>{/if}
    {#if P.homeAbs}
      <button type="button" class="fd-sr" class:cur={P.atHome} data-side="home" title={t('本会话的工作目录：{path}', { path: P.homeAbs })} onclick={P.goHomeDir} oncontextmenu={stopCtx}>
        <span class="fd-sr-ic">{@html locIconHtml({ id: 'session' }, 18)}</span><span class="fd-sr-nm">{P.homeLabel}</span>
      </button>
    {/if}
    {#if P.canRecent}
      <button type="button" class="fd-sr" class:cur={recentOn} data-side="recent" onclick={P.openRecent} oncontextmenu={stopCtx}>
        <span class="fd-sr-ic">{@html ln('clock', 18)}</span><span class="fd-sr-nm">{t('最近')}</span>
      </button>
    {/if}
    <!-- 连远端服务端时分两组：服务器上的位置 / 这台电脑上授权过的文件夹（本机直读，不经服务器） -->
    <div class="fd-sh">{P.pcOk ? t('服务器') : tc('explorer', '位置')}</div>
    {#each P.srvSide as loc (loc.id)}{@render locRow(loc)}{/each}
    {#if P.pcOk}
      <div class="fd-sh">{t('此电脑')}</div>
      {#each P.pcSide as loc (loc.id)}{@render locRow(loc)}{/each}
    {/if}
    {#if P.picker && P.pickerRecents?.length}
      <div class="fd-sh">{t('最近选定')}</div>
      {#each P.pickerRecents as abs (abs)}
        <button type="button" class="fd-sr rec" class:cur={P.inBrowse && P.curAbs && foldAbs(P.curAbs) === foldAbs(abs)}
          title={P.absOk ? abs : undefined} onclick={() => P.goAbs(abs)} oncontextmenu={stopCtx}>
          <span class="fd-sr-ic">{@html ln('clock', 16)}</span><span class="fd-sr-nm">{pathLeaf(abs)}</span>
        </button>
      {/each}
    {/if}
    {#if P.nativeAny}
      <button type="button" class="fd-sr add" onclick={P.addLocation}>
        <span class="fd-sr-ic">{@html ln('plus', 18)}</span><span class="fd-sr-nm">{t('添加位置…')}</span>
      </button>
    {/if}
  </div>
</aside>
