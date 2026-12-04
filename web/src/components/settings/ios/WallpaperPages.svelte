<script>
  // 设置 › 外观下半截的壁纸、外观里推入的流体壁纸与动态壁纸的「{名字}参数」（pid 'wpt:<壁纸 id>'）（iOS 外壳；12-04 起壁纸不再单占一页，PrefsPages 的外观页挂 pid="wallpaper"）。
  // 状态在外壳创建的控制器里（./ctx.js）；实景舞台在 WallpaperStage.svelte。
  import { useSettings } from './ctx.js';
  import { bgStyle } from '../../../lib/settings/common.js';
  import Segmented from '../../ios27/Segmented.svelte';
  import Slider from '../../ios27/Slider.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { DARK_IDS, DUAL_IDS, LIGHT_IDS, wp, wpDef, wpDualActive, wpDualSlots, wpHasDepth } from '../../../lib/wallpaper.svelte.js';
  import { FLUX_COLORMODES, FLUX_SLIDERS, fluxParams, prefs, resetFlux, ui } from '../../../lib/state.svelte.js';
  import { setWpClock } from '../../../lib/wpClock.js';
  import { WP_TUNE, fmtTune, resetTune, tuneChanged, tuneTitle, tunedIds, wpTune } from '../../../lib/wallpaperTune.svelte.js';
  import { t } from '../../../lib/i18n.js';

  let { pid } = $props();
  const S = useSettings();
  const { nav, wpc } = S;
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet ghead(text)}<h2 class="ghead">{text}</h2>{/snippet}

{#snippet wpTile(slot, id)}
  <button class="wp-card" type="button" class:sel={wp[slot] === id} onclick={() => wpc.wpCardClick(slot, id)}
    onpointerdown={(e) => wpc.wpPressDown(e, id)} onpointermove={wpc.wpPressMove} onpointerup={wpc.wpPressUp} onpointercancel={wpc.wpPressUp}
    oncontextmenu={(e) => { e.preventDefault(); wpc.openWpMenu(e, id); }}>
    <span class="wp-thumb" style={bgStyle(id, slot)}>
      {#if wpHasDepth(id)}<span class="wp-spatial-badge" aria-hidden="true"></span>{/if}
      {#if wpDef(id).dyn}<span class="wp-dyn">{t('动态')}</span>{/if}
      {#if wp[slot] === id}<span class="wp-ck">{@render check()}</span>{/if}
    </span>
    <span class="wp-name">{wpDef(id).name}</span>
  </button>
{/snippet}

{#snippet pWallpaper()}
  <!-- 两个主题各用哪张，外观页顶上的明暗小样卡已经透出来了；这里进实景舞台（主页即预览，空间壁纸开关也在舞台上） -->
  <div class="ig">
    <button class="r" type="button" onclick={() => wpc.enterStage(wpc.homeSys)}>
      <span class="r-main"><span class="r-tx">{t('实景预览')}</span>{@render chev()}</span>
    </button>
  </div>

  <!-- 明暗通用：一张壁纸管两个主题。一张卡占两格，左半是它在明亮主题下的样子、右半是深色；哪个主题在用它，哪一半打勾 -->
  {@render ghead(t('明暗通用'))}
  <div class="wp-grid wp-grid-tight">
    {#each DUAL_IDS as id (id)}
      {@const use = wpDualSlots(id)}
      <button class="wp-card wp-dual" type="button" class:sel={use === 'both'} onclick={() => wpc.pickDual(id)}
        aria-label={t('{name}，明暗两个主题都用它', { name: wpDef(id).name })}>
        <span class="wp-thumb">
          {#each ['light', 'dark'] as sys (sys)}
            <span class="wp-half" style={bgStyle(id, sys)}>
              {#if use === 'both' || use === sys}<span class="wp-ck">{@render check()}</span>{/if}
            </span>
          {/each}
          <span class="wp-dyn">{t('动态')}</span>
        </span>
        <span class="wp-name">{wpDef(id).name}</span>
      </button>
    {/each}
  </div>
  <!-- 跟着时间变化（lib/wpClock.js）：两个主题都用着同一张明暗通用的壁纸时才有这一行，别的时候它不起作用。
       「{名字}参数」（lib/wallpaperTune）：正用着的壁纸有参数面板时一张一行，推入一页滑块；调过的右边写「已调整」 -->
  {#if wpDualActive() || tunedIds().length}
    <div class="ig">
      {#if wpDualActive()}
        <div class="r">
          <span class="r-main"><span class="r-tx">{t('跟着时间变化')}</span><Toggle checked={prefs.wpClock} onchange={() => setWpClock(!prefs.wpClock)} label={t('跟着时间变化')} /></span>
        </div>
      {/if}
      {#each tunedIds() as id (id)}
        <button class="r" type="button" onclick={() => nav.push('wpt:' + id)}>
          <span class="r-main"><span class="r-tx">{tuneTitle(id)}</span>{#if tuneChanged(id)}<span class="r-d">{t('已调整')}</span>{/if}{@render chev()}</span>
        </button>
      {/each}
    </div>
  {/if}

  {@render ghead(t('明亮主题壁纸'))}
  <div class="wp-grid">
    {#each wpc.gridItems('light', LIGHT_IDS) as id (id)}{@render wpTile('light', id)}{/each}
    <label class="wp-card wp-add" for="wp-upl-light"><span class="wp-thumb"><Sym name="photo.badge.plus" weight={400} size={28} /></span><span class="wp-name">{t('相册上传')}</span></label>
  </div>
  {@render ghead(t('深色主题壁纸'))}
  <div class="wp-grid">
    {#each wpc.gridItems('dark', DARK_IDS) as id (id)}{@render wpTile('dark', id)}{/each}
    <label class="wp-card wp-add" for="wp-upl-dark"><span class="wp-thumb"><Sym name="photo.badge.plus" weight={400} size={28} /></span><span class="wp-name">{t('相册上传')}</span></label>
  </div>
  {#if wpc.wpErr && !wpc.stage}<p class="gfoot err">{wpc.wpErr}</p>{/if}
  <input id="wp-upl-light" type="file" accept="image/*" multiple onchange={(e) => wpc.onUpload('light', e)} hidden />
  <input id="wp-upl-dark" type="file" accept="image/*" multiple onchange={(e) => wpc.onUpload('dark', e)} hidden />
  {#if ui.glassMode === 'A' && wp.dark === 'flux'}
    <div class="ig">
      <button class="r" type="button" onclick={() => nav.push('flux')}>
        <span class="r-main"><span class="r-tx">{t('流体壁纸')}</span>{@render chev()}</span>
      </button>
    </div>
  {/if}
{/snippet}

{#snippet fluxRows(list)}
  {#each list as s (s.key)}
    <div class="r slr" class:live={S.sliding === 'flux-' + s.key}>
      <span class="slr-head"><span class="r-tx">{s.label}</span><span class="r-d num">{wpc.fluxFmt(s, fluxParams[s.key])}</span></span>
      <Slider value={wpc.fluxFrac(s)} label={s.label} onstart={() => wpc.fluxDown(s)} oninput={(f) => wpc.fluxInput(s, f)} onend={wpc.fluxUp} />
    </div>
  {/each}
{/snippet}

{#snippet pFlux()}
  {@render ghead(t('颜色'))}
  <div class="seg-wrap"><Segmented options={FLUX_COLORMODES.map((c) => ({ value: c.id, label: c.name }))} value={fluxParams.colormode} onchange={wpc.pickColor} label={t('颜色')} /></div>
  {@render ghead(t('画面'))}
  <div class="ig">{@render fluxRows(FLUX_SLIDERS.filter((s) => !s.group))}</div>
  {@render ghead(t('海浪'))}
  <div class="ig">{@render fluxRows(FLUX_SLIDERS.filter((s) => s.group))}</div>
  <div class="ig">
    <button class="r" type="button" onclick={resetFlux}><span class="r-main center"><span class="r-tx accent">{t('恢复默认参数')}</span></span></button>
  </div>
{/snippet}
<!-- 动态壁纸的参数：清单里一组一段，组脚注写在段下面（比如「这一组只在深色主题下看得到」）；拖的时候设置页透明露出主页 -->
{#snippet pTune(id)}
  {#each WP_TUNE[id] || [] as g (g.id)}
    {@render ghead(g.label)}
    <div class="ig">
      {#each g.items as it (it.key)}
        <div class="r slr" class:live={S.sliding === 'wpt-' + it.key}>
          <span class="slr-head"><span class="r-tx">{it.label}</span><span class="r-d num">{fmtTune(it, wpTune[id][it.key])}</span></span>
          <Slider value={wpc.tuneFrac(id, it)} label={it.label} onstart={() => wpc.tuneDown(it)} oninput={(f) => wpc.tuneInput(id, it, f)} onend={wpc.tuneUp} />
        </div>
      {/each}
    </div>
    {#if g.foot}<p class="gfoot">{g.foot}</p>{/if}
  {/each}
  <div class="ig">
    <button class="r" type="button" disabled={!tuneChanged(id)} onclick={() => resetTune(id)}><span class="r-main center"><span class="r-tx accent">{t('恢复默认参数')}</span></span></button>
  </div>
{/snippet}
{#if pid === 'wallpaper'}{@render pWallpaper()}
{:else if pid === 'flux'}{@render pFlux()}
{:else if pid.startsWith('wpt:')}{@render pTune(pid.slice(4))}
{/if}

<style>
  @import './kit.css';
</style>
