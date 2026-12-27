<script>
  // 共用工作空间文件夹选择器（Claude / Codex / Antigravity / dimensio / Routines / 设置页共用）。
  //
  // 外观统一走「墨与象牙」（wsInk.css，跟全站明暗同步，不带任何单一分页的主题色）：
  //   · 窄屏 / 手机（< 720px）：整屏复用 FilesPanel 的 picker 形态（两行融合玻璃头 + 完整文件操作
  //     + 单行液态玻璃融球底栏 PickerBottomBar + 拖拽落点坞）；
  //   · 宽屏 / 电脑（≥ 720px）：居中弹窗复用 FilesDesktop 的 picker 形态（下沉侧栏含最近选定
  //     + 32px 烘焙玻璃工具栏 + 完整右键/键盘/预览窗格 + 底部确认栏与拖拽落点）。
  // 位置列表一次性从 /api/project/locations 拉取（保留 Dimensio Projects），内部平滑切换，
  // 不再用 {#key} 整棵销毁重建；授权边界完全由服务端 authorizeProjectPath 决定。
  import './files/wsInk.css';
  import { onMount } from 'svelte';
  import { api } from '../lib/api.js';
  import { pushBackLayer } from '../lib/nav.js';
  import { me, ui } from '../lib/state.svelte.js';
  import { loadPickerRecents, recordPickerRecent } from '../lib/files/pickerRecents.js';
  import FilesPanel from './FilesPanel.svelte';
  import FilesDesktop from './FilesDesktop.svelte';
  import { t, tr } from '../lib/i18n.js';

  const {
    title = t('新建项目'),
    hint = '',
    preferPath = '',
    ctaVerb = '',
    shortVerb = '',
    theme = '',
    onPick,
    onClose,
  } = $props();

  const dark = $derived(theme === 'dark' || (theme !== 'light' && ui.theme !== 'light'));
  const acctKey = $derived(me?.id || me?.name || 'default');

  let wide = $state(typeof window !== 'undefined' ? window.innerWidth >= 720 : false);
  let locations = $state([]);
  let loaded = $state(false);
  let loadErr = $state('');
  let busy = $state(false);
  let err = $state('');
  let recents = $state([]);
  let panelRef = $state(null);

  $effect(() => {
    recents = loadPickerRecents(acctKey);
  });

  // 系统返回：关掉选择器。窄屏里那张文件页自己另占一层（菜单 / 搜索 / 多选 / 人走进去的子目录先一步步退，
  // 见 FilesPanel 的 sysBack），它退到头了才轮到这里
  $effect(() => pushBackLayer(() => {
    if (busy) return;
    onClose?.();
  }, { name: 'project-picker', container: true }));

  onMount(() => {
    const mq = window.matchMedia('(min-width: 720px)');
    const sync = () => { wide = mq.matches; };
    sync();
    mq.addEventListener?.('change', sync);

    let dead = false;
    api.projectLocations().then((r) => {
      if (dead) return;
      const list = (r?.locations || []).filter((l) => l && l.id && l.path);
      if (!list.length) { loadErr = t('暂无可用位置'); loaded = true; return; }
      locations = list;
      loaded = true;
    }).catch((e) => {
      if (dead) return;
      loadErr = tr(e?.body?.error) || t('无法读取可选位置');
      loaded = true;
    });

    return () => {
      dead = true;
      mq.removeEventListener?.('change', sync);
    };
  });

  async function pick(abs) {
    if (busy || !abs) return;
    busy = true;
    err = '';
    try {
      await onPick?.(abs);
      recents = recordPickerRecent(abs, acctKey);
    } catch (e) {
      err = tr(e?.body?.error || e?.message) || t('创建失败');
      busy = false;
      return;
    }
    busy = false;
  }

  function closeNow() {
    if (busy) return;
    onClose?.();
  }

  function onWinKey(e) {
    if (e.key !== 'Escape' || busy) return;
    if (!loaded || loadErr) { e.preventDefault(); closeNow(); }
  }
</script>

<svelte:window onkeydown={onWinKey} />

<div class="pp-root wsk {dark ? 'dark fi-dark' : 'fi-light'}" class:wide>
  <button type="button" class="pp-scrim" aria-label={t('关闭')} onclick={closeNow}></button>
  <div class="pp-card" role="dialog" aria-modal="true" aria-label={title}>
    {#if wide}
      <header class="pp-winbar" title={hint || undefined}>
        <span class="pp-win-ic" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h6.1a2.6 2.6 0 0 1 2.6 2.6v7.7a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6z"/>
            <path d="m9.25 13.6 2 2 3.75-3.9"/>
          </svg>
        </span>
        <h2>{title}</h2>
        <span class="pp-win-sp"></span>
        <button type="button" class="pp-win-x" aria-label={t('关闭')} onclick={closeNow}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
            <path d="M3 3l10 10M13 3L3 13"/>
          </svg>
        </button>
      </header>
    {/if}

    <div class="pp-body">
      {#if loadErr}
        <div class="pp-msg">
          {#if !wide}
            <button type="button" class="pp-fallback-x" aria-label={t('关闭')} onclick={closeNow}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg>
            </button>
          {/if}
          <span>{loadErr}</span>
        </div>
      {:else if loaded && locations.length}
        {#if wide}
          <FilesDesktop
            picker
            embedded
            hostChrome
            {theme}
            previewHost="app"
            workspaceRoot={preferPath}
            pickerLocations={locations}
            pickerRecents={recents}
            {ctaVerb}
            onPick={pick}
            onClosePicker={closeNow}
          />
        {:else}
          <FilesPanel
            bind:this={panelRef}
            picker
            {theme}
            previewHost="app"
            workspaceRoot={preferPath}
            pickerLocations={locations}
            pickerRecents={recents}
            pickerTitle={title}
            {ctaVerb}
            {shortVerb}
            onPick={pick}
            onClosePicker={closeNow}
            onExit={closeNow}
          />
        {/if}
      {:else}
        <div class="pp-msg">
          {#if !wide}
            <button type="button" class="pp-fallback-x" aria-label={t('关闭')} onclick={closeNow}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg>
            </button>
          {/if}
          <span class="pp-spin" aria-hidden="true"></span>
          <span>{t('正在读取位置…')}</span>
        </div>
      {/if}

      {#if busy}
        <div class="pp-busy" role="status" aria-live="polite">
          <div class="pp-busy-pill">
            <span class="pp-spin" aria-hidden="true"></span>
            <span>{t('正在确认…')}</span>
          </div>
        </div>
      {/if}
    </div>

    {#if err}
      <div class="pp-err" role="alert">
        <span>{err}</span>
        <button type="button" aria-label={t('关闭')} onclick={() => (err = '')}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg>
        </button>
      </div>
    {/if}
  </div>
</div>

<style>
  .pp-root {
    position: fixed;
    inset: 0;
    z-index: 96;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--ws-sans);
    color: var(--tx);
  }
  .pp-scrim {
    position: absolute;
    inset: 0;
    border: 0;
    padding: 0;
    background: rgba(0, 0, 0, .48);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    animation: pp-fade .18s ease both;
    cursor: default;
  }
  .pp-root:not(.dark) .pp-scrim {
    background: rgba(20, 18, 14, .28);
  }
  @keyframes pp-fade { from { opacity: 0; } }

  .pp-card {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(980px, calc(100vw - 36px));
    height: min(680px, calc(100vh - 44px));
    border-radius: 18px;
    overflow: clip;
    background: var(--bg);
    color: var(--tx);
    box-shadow: 0 28px 80px rgba(0, 0, 0, .48), 0 0 0 .5px var(--hair);
    animation: pp-in .24s cubic-bezier(.22, 1, .36, 1) both;
  }
  .pp-root:not(.dark) .pp-card {
    box-shadow: 0 26px 72px rgba(24, 20, 14, .22), 0 0 0 .5px var(--hair);
  }
  @keyframes pp-in {
    from { opacity: 0; transform: translateY(10px) scale(.985); }
  }

  .pp-winbar {
    flex: none;
    height: 42px;
    padding: 0 12px 0 16px;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--bg);
    border-bottom: .5px solid var(--sep);
    user-select: none;
    -webkit-user-select: none;
  }
  .pp-win-ic {
    display: grid;
    place-items: center;
    color: var(--tx2);
    flex: none;
  }
  .pp-winbar h2 {
    margin: 0;
    font-size: 13.5px;
    font-weight: 650;
    letter-spacing: -.015em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pp-win-sp { flex: 1; }
  .pp-win-x {
    width: 28px;
    height: 28px;
    flex: none;
    border: 0;
    padding: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--tx2);
    cursor: pointer;
    transition: background .14s, color .14s;
  }
  .pp-win-x:hover {
    background: var(--fill2);
    color: var(--tx);
  }

  /* transform: translateZ(0) 把内部 fixed 的 FilesPanel / FilesDesktop 圈进弹窗内 */
  .pp-body {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: clip;
    transform: translateZ(0);
  }
  /* 居中弹窗碰不到系统栏，顶部不留白。窄屏整屏接管，沿用根上的 --sat / --sab：
     apk 的真值由原生写在根元素上，在这里重设成 env() 会盖掉它（安卓 WebView 里 env() 是 0） */
  .pp-root.wide .pp-body { --sat: 0px; }

  .pp-msg {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 24px;
    background: var(--bg);
    color: var(--tx2);
    font-size: 14px;
    text-align: center;
  }
  .pp-fallback-x {
    position: absolute;
    top: calc(var(--sat, 0px) + 12px);
    left: 14px;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--tx);
    cursor: pointer;
  }

  .pp-busy {
    position: absolute;
    inset: 0;
    z-index: 95;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--bg) 56%, transparent);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
  }
  .pp-busy-pill {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    height: 44px;
    padding: 0 20px;
    border-radius: 999px;
    background: var(--raise);
    color: var(--tx);
    font-size: 14px;
    font-weight: 600;
    box-shadow: var(--e2), 0 0 0 .5px var(--hair);
  }
  .pp-spin {
    width: 15px;
    height: 15px;
    border-radius: 50%;
    border: 2px solid var(--fill2);
    border-top-color: var(--tx);
    animation: pp-rot .75s linear infinite;
    flex: none;
  }
  @keyframes pp-rot { to { transform: rotate(360deg); } }

  .pp-err {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 14px;
    background: var(--card);
    border-top: .5px solid var(--sep);
    color: var(--red);
    font-size: 12.5px;
    font-weight: 500;
  }
  .pp-err button {
    width: 24px;
    height: 24px;
    flex: none;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--tx2);
    cursor: pointer;
  }

  /* 手机 / 窄屏：全屏接管，顶栏完全融入 FilesPanel 两行液态玻璃头 */
  .pp-root:not(.wide) .pp-card {
    width: 100%;
    height: 100%;
    border-radius: 0;
    box-shadow: none;
    animation: pp-up .28s cubic-bezier(.32, .72, 0, 1) both;
  }
  .pp-root:not(.wide) .pp-scrim {
    display: none;
  }
  @keyframes pp-up {
    from { transform: translateY(18px); opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pp-scrim, .pp-card { animation: none; }
  }
</style>
