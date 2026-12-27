<script>
  // 设置 › 通用、通知（提示音、振动方式）、语言、外观（下半截是壁纸，WallpaperPages 画）（iOS 外壳）。状态在外壳创建的控制器里（./ctx.js），这里只画页面。
  import { useSettings } from './ctx.js';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import WallpaperPages from './WallpaperPages.svelte';
  import { bgStyle } from '../../../lib/settings/common.js';
  import { wp } from '../../../lib/wallpaper.svelte.js';
  import { LANGS, lang, setLang, t, tc } from '../../../lib/i18n.js';
  import { TONES, VIBES, browserPerm, canPickPhoneTone, kindValue, nativeNotices, np, pickPhoneTone, pickTone, previewVibe, requestBrowserPerm, setKind, setNoticePref, testNotice, toneLabel } from '../../../lib/notices.svelte.js';
  import { pluginOn, prefs, ui } from '../../../lib/state.svelte.js';
  import { perf, perfSent, perfSpan, perfSupported, refreshPerf, setPerf } from '../../../lib/perf/watch.svelte.js';

  let { pid } = $props();
  const S = useSettings();
  const { gen, nav, phone } = S;
  // 外观页带不带壁纸那一截：单页模式没有主页、壁纸插件关着时不带（明暗小样卡也就不透壁纸）
  const wpOn = $derived(!S.single && pluginOn('wallpapers'));
  $effect(() => { if (pid === 'general') refreshPerf(); });
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet gfoot(text)}<p class="gfoot">{text}</p>{/snippet}
{#snippet ghead(text)}<h2 class="ghead">{text}</h2>{/snippet}

{#snippet statusTail(ok)}
  {#if ok}<Sym name="checkmark.circle.fill" weight={400} size={20} class="okmark" />{:else}{@render chev()}{/if}
{/snippet}

{#snippet pGeneral()}
  <div class="ig">
    <button class="r" type="button" onclick={() => nav.push('notify')}>
      <span class="r-main"><span class="r-tx">{t('通知')}</span><span class="r-d">{gen.notifyOn ? '' : tc('开关', '关闭')}</span>{@render chev()}</span>
    </button>
    <button class="r" type="button" onclick={() => nav.push('language')}>
      <span class="r-main"><span class="r-tx">{t('语言')}</span><span class="r-d">{gen.langLabel}</span>{@render chev()}</span>
    </button>
  </div>
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('加载原图')}</span><Toggle checked={prefs.fullResMedia} onchange={gen.toggleFullRes} label={t('加载原图')} /></span>
    </div>
  </div>
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('使用系统文本选择')}</span><Toggle checked={prefs.sysSelect} onchange={gen.toggleSysSelect} label={t('使用系统文本选择')} /></span>
    </div>
  </div>
  <!-- 安卓：后台运行不受省电限制（任务通知栏靠它在后台活着；原单页设置「通用」里的那一行） -->
  {#if phone.hasBatteryApi}
    <div class="ig">
      <button class="r" type="button" onclick={() => { if (!phone.batteryOk) phone.grantBattery(); }} aria-label={t('后台运行')}>
        <span class="r-main"><span class="r-tx">{t('后台运行')}</span>{#if !phone.batteryOk}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(phone.batteryOk)}</span>
      </button>
    </div>
  {/if}
  {#if perfSupported() && (pluginOn('perf-watch') || perf.on)}
    <div class="ig">
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('性能监控')}</span><Toggle checked={perf.on} onchange={() => setPerf(!perf.on)} label={t('性能监控')} /></span>
      </div>
      {#if perf.on}
        <div class="r"><span class="r-main"><span class="r-tx">{t('已记录')}</span><span class="r-d num">{perfSpan()}</span></span></div>
      {/if}
    </div>
    {@render gfoot(t('记录耗电、帧率与卡顿，并上传至服务器用于分析原因。不记录对话内容。') + (perf.on && perfSent() ? ' ' + perfSent() + (perf.err ? '。' : '') : ''))}
  {/if}
{/snippet}

<!-- 通用 › 通知：像微信的「新消息通知」——每个会话单独一条，铃声 / 振动 / 横幅 / 详情都在这里 -->
{#snippet pNotify()}
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('接收通知')}</span><Toggle checked={np.on} onchange={gen.toggleNotify} label={t('接收通知')} /></span>
    </div>
  </div>
  {#if np.on}
    {@render ghead(t('提醒内容'))}
    <div class="ig">
      {#each gen.NOTICE_KINDS as k (k.k)}
        <div class="r">
          <span class="r-main"><span class="r-tx">{k.label()}</span><Toggle checked={kindValue(k.k)} onchange={() => setKind(k.k, !kindValue(k.k))} label={k.label()} /></span>
        </div>
      {/each}
    </div>
    {@render ghead(t('提醒方式'))}
    <div class="ig">
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('横幅')}</span><Toggle checked={np.inApp} onchange={() => setNoticePref('inApp', !np.inApp)} label={t('横幅')} /></span>
      </div>
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('显示内容详情')}</span><Toggle checked={np.preview} onchange={() => setNoticePref('preview', !np.preview)} label={t('显示内容详情')} /></span>
      </div>
    </div>
    <div class="ig">
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('声音')}</span><Toggle checked={np.sound} onchange={() => setNoticePref('sound', !np.sound)} label={t('声音')} /></span>
      </div>
      {#if np.sound}
        <button class="r" type="button" onclick={() => nav.push('notify-tone')}>
          <span class="r-main"><span class="r-tx">{t('提示音')}</span><span class="r-d">{toneLabel()}</span>{@render chev()}</span>
        </button>
      {/if}
      {#if gen.VIBE_HAS}
        <div class="r">
          <span class="r-main"><span class="r-tx">{t('振动')}</span><Toggle checked={np.vibrate} onchange={() => setNoticePref('vibrate', !np.vibrate)} label={t('振动')} /></span>
        </div>
        {#if np.vibrate}
          <button class="r" type="button" onclick={() => nav.push('notify-vibe')}>
            <span class="r-main"><span class="r-tx">{t('振动方式')}</span><span class="r-d">{gen.vibeLabel()}</span>{@render chev()}</span>
          </button>
        {/if}
      {/if}
    </div>
    {#if nativeNotices()}
      <div class="ig">
        <div class="r">
          <span class="r-main"><span class="r-tx">{t('后台接收通知')}</span><Toggle checked={np.keepAlive} onchange={() => setNoticePref('keepAlive', !np.keepAlive)} label={t('后台接收通知')} /></span>
        </div>
        {#if phone.hasBatteryApi}
          <button class="r" type="button" onclick={() => { if (!phone.batteryOk) phone.grantBattery(); }} aria-label={t('后台运行')}>
            <span class="r-main"><span class="r-tx">{t('后台运行')}</span>{#if !phone.batteryOk}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(phone.batteryOk)}</span>
          </button>
        {/if}
        {#if gen.hasNotifySys}
          <button class="r" type="button" onclick={gen.openNotifySystem}>
            <span class="r-main"><span class="r-tx">{t('系统通知设置')}</span>{@render chev()}</span>
          </button>
        {/if}
      </div>
    {:else if browserPerm.v !== 'unsupported' && browserPerm.v !== 'granted'}
      <div class="ig">
        <button class="r" type="button" onclick={requestBrowserPerm} disabled={browserPerm.v === 'denied'}>
          <span class="r-main"><span class="r-tx">{t('允许浏览器通知')}</span><span class="r-d warn">{browserPerm.v === 'denied' ? t('已被拒绝') : t('未开启')}</span>{@render chev()}</span>
        </button>
      </div>
      {#if browserPerm.v === 'denied'}{@render gfoot(t('浏览器已阻止通知。请在地址栏左侧的网站设置中改为「允许」。'))}{/if}
    {/if}
    <div class="ig">
      <button class="r" type="button" onclick={testNotice}>
        <span class="r-main"><span class="r-tx">{t('发送测试通知')}</span></span>
      </button>
    </div>
  {/if}
{/snippet}

{#snippet pNotifyTone()}
  {@const builtin = TONES.some((x) => x.id === np.tone)}
  <div class="ig">
    <button class="r" type="button" onclick={() => pickTone('system')}>
      <span class="r-main"><span class="r-tx">{t('系统通知声音')}</span>{#if !builtin && np.tone !== 'custom'}{@render check()}{/if}</span>
    </button>
    {#if canPickPhoneTone()}
      <button class="r" type="button" onclick={pickPhoneTone}>
        <span class="r-main"><span class="r-tx">{t('手机提示音')}</span><span class="r-d">{np.tone === 'custom' ? (np.toneName || '') : ''}</span>{#if np.tone === 'custom'}{@render check()}{:else}{@render chev()}{/if}</span>
      </button>
    {/if}
  </div>
  {@render ghead(t('内置提示音'))}
  <div class="ig">
    {#each TONES as x (x.id)}
      <button class="r" type="button" onclick={() => pickTone(x.id)}>
        <span class="r-main"><span class="r-tx">{x.label()}</span>{#if np.tone === x.id}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
{/snippet}

{#snippet pNotifyVibe()}
  <div class="ig">
    {#each VIBES as x (x.id)}
      <button class="r" type="button" onclick={() => { setNoticePref('vibe', x.id); previewVibe(x.id); }}>
        <span class="r-main"><span class="r-tx">{x.label()}</span>{#if np.vibe === x.id}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
{/snippet}

{#snippet pLanguage()}
  <div class="ig">
    {#each LANGS as l (l.value)}
      <button class="r" type="button" onclick={() => setLang(l.value)} lang={l.value === 'en' ? 'en' : 'zh-CN'}>
        <span class="r-main"><span class="r-tx">{l.label}</span>{#if lang() === l.value}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
{/snippet}

{#snippet pAppearance()}
  <div class="ig theme-pick" role="radiogroup" aria-label={t('外观')}>
    {#each ['light', 'dark'] as th (th)}
      {@const on = !prefs.followSys && ui.theme === th}
      <button class="tp" class:on type="button" role="radio" aria-checked={on} onclick={() => gen.pickTheme(th)}>
        <span class="tp-art {th}" class:wpon={wpOn} style={wpOn ? bgStyle(wp[th], th) : ''} aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="tp-name">{th === 'light' ? t('浅色') : t('深色')}</span>
        <span class="tp-dot" aria-hidden="true"></span>
      </button>
    {/each}
  </div>
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('跟随系统明暗')}</span><Toggle checked={prefs.followSys} onchange={gen.toggleFollowSys} label={t('跟随系统明暗')} /></span>
    </div>
  </div>
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('禁用系统转场动画')}</span><Toggle checked={prefs.noEnterAnim} onchange={gen.toggleNoAnim} label={t('禁用转场动画')} /></span>
    </div>
  </div>
  {#if wpOn}
    <h2 class="sec-h">{t('壁纸')}</h2>
    <WallpaperPages pid="wallpaper" />
  {/if}
{/snippet}
{#if pid === 'general'}{@render pGeneral()}
{:else if pid === 'language'}{@render pLanguage()}
{:else if pid === 'notify'}{@render pNotify()}
{:else if pid === 'notify-tone'}{@render pNotifyTone()}
{:else if pid === 'notify-vibe'}{@render pNotifyVibe()}
{:else if pid === 'appearance'}{@render pAppearance()}
{/if}

<style>
  @import './kit.css';
  /* 外观页里「壁纸」那一截的标题：比组标题高一级，和上面的主题、开关隔开 */
  .sec-h { margin: 8px 0 12px; padding: 0 16px; font-size: 20px; line-height: 25px; font-weight: 700; letter-spacing: -.2px; color: var(--i-label); }
  /* 小样卡透出壁纸时，示意的界面块改成半透明的面，像真界面压在壁纸上 */
  .tp-art.wpon.light i { background: rgba(252, 251, 248, .82); box-shadow: none; }
  .tp-art.wpon.light i:first-child { background: #1d1b18; }
  .tp-art.wpon.dark i { background: rgba(31, 30, 27, .78); }
  .tp-art.wpon.dark i:first-child { background: #f1ece2; }
</style>
