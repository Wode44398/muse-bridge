<script>
  // 桌面设置里的几个小分区：通用、外观（下半截是壁纸）、额度与注册、快捷键（按当前分区画其中一个）。
  // 状态在外壳创建的控制器里（./ctx.js 的 useDesk），这里只画；样式是同一套 kit.css。
  import { useDesk } from './ctx.js';
  import { bgStyle } from '../../lib/settings/common.js';
  import DButton from '../kit/DButton.svelte';
  import DField from '../kit/DField.svelte';
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSegmented from '../kit/DSegmented.svelte';
  import DSelect from '../kit/DSelect.svelte';
  import DSlider from '../kit/DSlider.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import NotifySection from './NotifySection.svelte';
  import ShortcutRecorder from './ShortcutRecorder.svelte';
  import { DARK_IDS, DUAL_IDS, LIGHT_IDS, deleteUpload, setSpatialAmp, setSpatialOn, spatial, spatialActive, wp, wpDef, wpDualActive, wpDualSlots, wpHasDepth, wpIsUpload } from '../../lib/wallpaper.svelte.js';
  import { setWpClock } from '../../lib/wpClock.js';
  import { WP_TUNE, fmtTune, resetTune, setTune, tuneChanged, tuneTitle, tunedIds, wpTune } from '../../lib/wallpaperTune.svelte.js';
  import { FLUX_COLORMODES, FLUX_SLIDERS, fluxParams, pluginOn, prefs, resetFlux, saveFlux, ui } from '../../lib/state.svelte.js';
  import { LANGS, lang, setLang, t, tc, tr } from '../../lib/i18n.js';
  import { ags, savePolicy } from '../../lib/agentSettings.svelte.js';
  import { SI } from '../../lib/settingsIcons.js';

  const D = useDesk();
  const { ag, gen, sc, wpd } = D;
  // 外观页带不带壁纸那一截（主题小样卡也跟着透出两个系统各自的壁纸）
  const wpOn = $derived(!D.single && pluginOn('wallpapers'));
  // 动态壁纸的「{名字}参数」：一行可展开（参数多，平时收着；搜索跳过来时展开）
  let tuneOpen = $state({});
  $effect(() => { if (D.fl('wp-tune')) for (const id of tunedIds()) tuneOpen[id] = true; });
  const svgOf = (name, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${SI[name] || ''}</svg>`;
</script>
{#if D.sec === 'general'}

  <DGroup label={t('语言')}>
    <DRow title={t('界面语言')} highlight={D.fl('lang')}>
      {#snippet trailing()}<DSegmented options={LANGS} value={lang()} onchange={setLang} />{/snippet}
    </DRow>
  </DGroup>
  <NotifySection highlight={D.fl} onMaster={(v) => { try { D.agCtl?.setNotify?.(v); } catch {} }} />
  <DGroup label={t('系统')}>
    {#if D.asCtl && gen.autoStart.supported}
      <DRow title={t('开机自动启动')} highlight={D.fl('autostart')}>
        {#snippet trailing()}<DSwitch checked={gen.autoStart.enabled} onchange={gen.onAutoStart} />{/snippet}
      </DRow>
    {/if}
    <DRow title={t('原图加载')} highlight={D.fl('fullres')}>
      {#snippet trailing()}<DSwitch checked={prefs.fullResMedia} onchange={gen.onFullRes} />{/snippet}
    </DRow>
  </DGroup>

{:else if D.sec === 'appearance'}

  <div class="themes" class:hl-line={D.fl('theme')} role="radiogroup" aria-label={t('外观')}>
    {#each [['light', t('明亮')], ['dark', t('深色')], ['auto', t('跟随系统')]] as [v, name] (v)}
      <button class="tp" class:on={gen.themeNow === v} role="radio" aria-checked={gen.themeNow === v} onclick={() => gen.pickTheme(v)}>
        <span class="tp-art {v}" aria-hidden="true">
          {#each v === 'auto' ? ['light', 'dark'] : [v] as half (half)}
            <span class="half {half}" class:wpon={wpOn} style={wpOn ? bgStyle(wp[half], half) : ''}><i></i><i></i><i></i></span>
          {/each}
        </span>
        <span class="tp-name">{name}</span>
      </button>
    {/each}
  </div>
  <DGroup>
    <DRow title={t('禁用转场动画')} highlight={D.fl('noanim')}>
      {#snippet trailing()}<DSwitch checked={prefs.noEnterAnim} onchange={gen.onNoAnim} />{/snippet}
    </DRow>
  </DGroup>
  <!-- 壁纸（12-04 从独立分区并进外观）：单页模式没有主页、壁纸插件关着时不画这一截 -->
  {#if wpOn}
    <h2 class="sec-h" class:hl-line={D.fl('wallpaper')}>{t('壁纸')}</h2>
    {#if wpd.wpErr}<p class="err sel-text">{wpd.wpErr}</p>{/if}
    <!-- 明暗通用：一张壁纸管两个系统。缩略图左右各半（明亮 / 深色下的样子），哪个系统在用它，哪一半亮着勾 -->
    <DGroup label={t('明暗通用')}>
      <div class="wpgrid">
        {#each DUAL_IDS as id (id)}
          {@const use = wpDualSlots(id)}
          <div class="wpc" class:sel={use === 'both'}>
            <button class="wpbg wpdual" onclick={() => wpd.pickDual(id)} aria-label={t('{name}，明暗两个主题都用它', { name: wpDef(id).name })} title={wpDef(id).name}>
              {#each ['light', 'dark'] as sys (sys)}<span class="wphalf" class:on={use === 'both' || use === sys} style={bgStyle(id, sys)}></span>{/each}
            </button>
          </div>
        {/each}
      </div>
    </DGroup>
    <!-- 跟着时间变化（lib/wpClock.js）：两个系统都用着同一张明暗通用的壁纸时才有这一行，别的时候它不起作用。
         「{名字}参数」（lib/wallpaperTune）：正用着的壁纸有参数面板时一张一行，点开在下面就地展开各组滑块 -->
    {#if wpDualActive() || tunedIds().length}
      <DGroup>
        {#if wpDualActive()}
          <DRow title={t('跟着时间变化')} highlight={D.fl('wp-clock')}>
            {#snippet trailing()}<DSwitch checked={prefs.wpClock} onchange={setWpClock} />{/snippet}
          </DRow>
        {/if}
        {#each tunedIds() as id (id)}
          <DRow title={tuneTitle(id)} chevron={false} highlight={D.fl('wp-tune')} onclick={() => (tuneOpen[id] = !tuneOpen[id])}>
            {#snippet trailing()}
              <span class="tunehd">{#if tuneChanged(id)}<i>{t('已调整')}</i>{/if}<svg class="disc" class:open={tuneOpen[id]} viewBox="0 0 10 6" width="10" height="6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
            {/snippet}
          </DRow>
        {/each}
      </DGroup>
      {#each tunedIds() as id (id)}
        {#if tuneOpen[id]}
          {#each WP_TUNE[id] as g (g.id)}
            <DGroup label={g.label} foot={g.foot || ''}>
              {#each g.items as it (it.key)}
                <DRow title={it.label}>
                  {#snippet trailing()}
                    <span class="sldw tunesl"><DSlider value={wpTune[id][it.key]} min={it.min} max={it.max} step={it.step}
                      oninput={(v) => setTune(id, it.key, v)} /><i>{fmtTune(it, wpTune[id][it.key])}</i></span>
                  {/snippet}
                </DRow>
              {/each}
            </DGroup>
          {/each}
          {#if tuneChanged(id)}<DGroup><DRow title={t('恢复默认参数')} chevron={false} onclick={() => resetTune(id)} /></DGroup>{/if}
        {/if}
      {/each}
    {/if}
    {#each [['light', t('明亮系统'), LIGHT_IDS, 'wp-light'], ['dark', t('深色系统'), DARK_IDS, 'wp-dark']] as [slot, name, ids, fid] (slot)}
      <DGroup label={name}>
        <div class="wpgrid" class:hl-line={D.fl(fid)}>
          {#each wpd.gridOf(ids) as id (id)}
            <div class="wpc" class:sel={wp[slot] === id}>
              <button class="wpbg" style={bgStyle(id, slot)} onclick={() => wpd.pick(slot, id)} aria-label={t('选择壁纸')}></button>
              {#if wpIsUpload(id)}<button class="wpx" onclick={() => deleteUpload(id)} title={t('删除')}>{@html svgOf('plus', 2)}</button>{/if}
            </div>
          {/each}
          <button class="wadd" onclick={() => (slot === 'light' ? wpd.upInputL : wpd.upInputD).click()} title={t('相册上传')}>{@html svgOf('plus', 1.6)}</button>
        </div>
        <!-- 只有带深度图的壁纸（内置默认 / 上传时附了深度图）才有空间壁纸 -->
        {#if wpHasDepth(wp[slot])}
          <DRow title={t('空间壁纸')} highlight={slot === 'light' && D.fl('spatial')}>
            {#snippet trailing()}<DSwitch checked={spatialActive(slot, wp[slot])} onchange={(v) => setSpatialOn(slot, v)} />{/snippet}
          </DRow>
          {#if spatialActive(slot, wp[slot])}
            <DRow title={t('景深幅度')}>
              {#snippet trailing()}
                <span class="sldw"><DSlider value={spatial[slot].amp * 100} min={0} max={100}
                  oninput={(v) => setSpatialAmp(slot, v / 100)} /><i>{Math.round(spatial[slot].amp * 100)}%</i></span>
              {/snippet}
            </DRow>
          {/if}
        {/if}
      </DGroup>
    {/each}
    <input type="file" accept="image/*" multiple hidden bind:this={wpd.upInputL} onchange={(e) => wpd.onUpload('light', e)} />
    <input type="file" accept="image/*" multiple hidden bind:this={wpd.upInputD} onchange={(e) => wpd.onUpload('dark', e)} />
    {#if ui.glassMode === 'A' && wp.dark === 'flux'}
      <DGroup label={t('流体壁纸')}>
        <DRow title={tc('settings', '配色')} highlight={D.fl('flux')}>
          {#snippet trailing()}
            <DSelect options={FLUX_COLORMODES.map((c) => ({ value: c.id, label: c.name }))} value={fluxParams.colormode}
              onchange={(v) => { fluxParams.colormode = v; saveFlux(); }} width="130px" />
          {/snippet}
        </DRow>
        {#each FLUX_SLIDERS as s (s.key)}
          <DRow title={s.label}>
            {#snippet trailing()}
              <span class="sldw">{#if s.pow2}<DSlider value={Math.log2(fluxParams[s.key])} min={Math.log2(s.min)} max={Math.log2(s.max)} step={1}
                oninput={(v) => { fluxParams[s.key] = 2 ** Math.round(v); saveFlux(); }} />{:else}<DSlider value={fluxParams[s.key]} min={s.min} max={s.max} step={s.step || 1}
                oninput={(v) => { fluxParams[s.key] = v; saveFlux(); }} />{/if}<i>{s.step ? Number(fluxParams[s.key]).toFixed(s.step < 0.1 ? 2 : 1) : Math.round(fluxParams[s.key])}</i></span>
            {/snippet}
          </DRow>
        {/each}
        <DRow title={t('恢复默认参数')} chevron={false} onclick={resetFlux} />
      </DGroup>
    {/if}
  {/if}

{:else if D.sec === 'policy'}

  {#if ags.policy}
    <DGroup>
      <DRow title={t('凭邀请码注册')} highlight={D.fl('policy')}>
        {#snippet trailing()}<DSwitch checked={ags.policy.register} onchange={(v) => savePolicy({ register: v })} />{/snippet}
      </DRow>
    </DGroup>
    <DGroup label={t('注册用户的默认额度')}>
      {#each ag.POLICY_FIELDS as f (f.k)}
        <DRow title={f.label()}>
          {#snippet trailing()}
            <span class="numf"><DField value={ag.policyVal(f.k) ? String(ag.policyVal(f.k)) : ''} placeholder={t('不限')} width="92px" onchange={(v) => ag.savePolicyField(f.k, v)} /><i>{f.unit()}</i></span>
          {/snippet}
        </DRow>
      {/each}
      <DRow title={t('「每天」按哪个时区换日')}>
        {#snippet trailing()}<DField value={ags.policy.timezone || 'Asia/Shanghai'} width="170px" onchange={(v) => ag.savePolicyField('timezone', v)} />{/snippet}
      </DRow>
    </DGroup>
    {#if ags.err}<p class="err">{ags.err}</p>{/if}
  {/if}

{:else if D.sec === 'shortcuts'}

  {#each sc.scState.groups as g}
    <DGroup label={tr(g.label)}>
      {#each sc.scItemsOf(g.id) as item}
        <DRow title={tr(item.label)} sub={item.failure || item.duplicate || item.invalid || !item.enabled ? sc.scSub(item) : ''}
          danger={Boolean(item.failure || item.duplicate)} highlight={D.fl('sc-' + item.id)}>
          {#snippet trailing()}
            <ShortcutRecorder accelerator={item.accelerator} placeholder={t('已关闭')} onrecord={(accel) => sc.scSet(item.id, accel)} />
          {/snippet}
        </DRow>
      {/each}
    </DGroup>
  {/each}
  <DGroup>
    {#if sc.scError}<DRow title={t('改键没成功')} sub={sc.scError} danger />{/if}
    <DRow title={t('全部恢复默认')}>
      {#snippet trailing()}<DButton size="sm" onclick={sc.scReset}>{t('恢复默认')}</DButton>{/snippet}
    </DRow>
  </DGroup>

{/if}

<style>
  @import './kit.css';
  /* 外观页里「壁纸」那一截的标题：比组标签高一级，和上面的主题、动画隔开。只设上下边距，左右留给 .scroll > * 的居中 auto */
  .sec-h { margin-top: 34px; margin-bottom: 14px; padding: 0 var(--dsk-s3); font-size: var(--dsk-fs-md); line-height: 22px; font-weight: 600; color: var(--dsk-ink); }
  /* 小样卡透出壁纸时，示意的界面块改成半透明的面，像真界面压在壁纸上 */
  .half.wpon.light i { background: rgba(252, 251, 248, .82); }
  .half.wpon.light i:first-child { background: #1d1b18; }
  .half.wpon.dark i { background: rgba(31, 30, 27, .78); }
  .half.wpon.dark i:first-child { background: #f1ece2; }
  /* 「{名字}参数」那一行右边：调过的写「已调整」，再跟一个展开箭头（展开时转过来朝上） */
  .tunehd { display: inline-flex; align-items: center; gap: var(--dsk-s2); color: var(--dsk-ink-3); }
  .tunehd i { font-style: normal; font-size: var(--dsk-fs-sm); }
  .disc { transition: transform var(--dsk-t-fast) var(--dsk-ease); }
  .disc.open { transform: rotate(180deg); }
  /* 读数带单位（「0.90 米/秒」），比流光那几个纯数宽 */
  .tunesl { width: 260px; }
  .tunesl i { width: 68px; }
</style>
