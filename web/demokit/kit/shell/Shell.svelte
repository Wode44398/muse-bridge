<script>
  // 样稿外框：舞台铺满中间，控件做成浮在四周的胶囊，不画横贯的顶栏。
  // 窄屏（手机上直接打开样稿）不画设备外框：舞台占满上方，控件收在底部一条坞里，说明从底下拉起。
  import { tick } from 'svelte';
  import Stage from './Stage.svelte';
  import Transport from './Transport.svelte';
  import Panel from './Panel.svelte';
  import Seg from './Seg.svelte';
  import { ICONS } from './icons.js';
  import { createPrefs } from './prefs.svelte.js';
  import { devicesOf, variantsOf, themesOf, paramDefaults } from '../devices.js';

  let { config: cfg } = $props();
  // 配置在页面一生里不变，取一次就够
  // svelte-ignore state_referenced_locally
  const config = cfg;
  const variants = variantsOf(config);
  const themes = themesOf(config);
  const devices = devicesOf(config);
  const scenarios = (config.scenarios || []).map((s) => ({ id: s.id, label: s.label || s.id, duration: s.duration ?? 600 }));
  const prefs = createPrefs(config, { variants, themes, devices, scenarios });
  const FRAME = 1000 / 60;
  const M = 14;

  let vw = $state(window.innerWidth), vh = $state(window.innerHeight);
  const narrow = $derived(vw < 700);
  // 维护者常用的窗口约 1081 宽：这时说明栏改成浮层，舞台不被挤小
  const dock = $derived(vw >= 1280);
  let expanded = $state(false);
  let sheet = $state(false);
  let noteTab = $state(variants[0].id);

  const compare = $derived(prefs.compare && !narrow && variants.length > 1);
  const shown = $derived(compare ? variants : [variants.find((v) => v.id === prefs.variant) || variants[0]]);
  const dev = $derived(devices.find((d) => d.id === prefs.device) || devices[0]);
  const cur = $derived(scenarios.find((s) => s.id === prefs.scenario) || null);
  const duration = $derived(cur?.duration ?? 600);

  // —— 版面 ——
  const panelOpen = $derived(!narrow && prefs.panel);
  const panelW = 336;
  const dockH = $derived(narrow ? (expanded ? 150 : 56) : 0);
  const area = $derived.by(() => {
    if (narrow) return { x: 0, y: 0, w: vw, h: Math.max(200, vh - dockH - 18) };
    const right = panelOpen && dock ? panelW + M * 2 : M;
    const top = 62, bottom = (vw - M - right < 900 ? 112 : 74) + (compare ? 22 : 0);
    return { x: M, y: top, w: Math.max(200, vw - M - right), h: Math.max(160, vh - top - bottom) };
  });
  // 样稿只配了电脑 / 平板档（没有 phone）：窄屏上把第一档整块等比缩小放进来，不按手机宽度重排——
  // 电脑版页面硬排进 393 宽没有意义（12-15 工作空间窗口按钮样稿）。配了 phone 的照旧铺满、换窄屏版
  const deskOnly = $derived(!devices.some((d) => d.id === 'phone'));
  const fit = $derived.by(() => {
    if (narrow && deskOnly) return { w: dev.w, h: dev.h, s: Math.max(0.1, Math.min(1, area.w / dev.w, area.h / dev.h)), round: 0 };
    if (narrow) return { w: area.w, h: area.h, s: 1, round: 0 };
    const n = shown.length, gap = 28;
    const s = Math.min(1, (area.w - gap * (n - 1)) / (n * dev.w), area.h / dev.h);
    return { w: dev.w, h: dev.h, s: Math.max(0.1, s), round: dev.id === 'phone' ? 40 : dev.id === 'tablet' ? 20 : 10 };
  });

  // —— 舞台 ——
  const apis = {};
  const live = () => shown.map((v) => apis[keyOf(v)]).filter(Boolean);
  const keyOf = (v) => (compare ? v.id : 'single');
  const callAll = (method, ...args) => Promise.all(live().map((a) => a.call(method, ...args).catch((e) => { console.error(e); return null; })));
  function flagsFor(v) {
    return { variant: v.id, theme: prefs.theme, device: narrow && !deskOnly ? 'phone' : dev.id, params: $state.snapshot(prefs.params) };
  }

  // —— 播放状态 ——
  let phase = $state('idle');          // idle | playing | stepping
  let t = $state(0), frame = $state(0);
  let endTimer = 0;
  const upd = (s) => { if (!s) return; t = s.t; frame = s.frame; };

  function onevent(v, evt, data) {
    const primary = keyOf(shown[0]) === keyOf(v);
    if (evt === 'ready') {
      const a = apis[keyOf(v)];
      if (prefs.scale !== 1) a?.call('clock', 'setScale', prefs.scale);
      if (prefs.busy) a?.call('clock', 'setBusy', true, { window: duration + 300 });
    } else if (evt === 'frame' && primary) {
      // 空闲时舞台也会报帧（启动、复位时在停稳），那不是哪个动作的时间
      if (phase === 'playing') upd(data);
    } else if (evt === 'act' && primary) {
      if (data?.id && scenarios.some((s) => s.id === data.id)) prefs.scenario = data.id;
      if (phase !== 'stepping') { phase = 'playing'; armEnd(); }
    } else if (evt === 'params' && primary && data) {
      prefs.params = { ...prefs.params, ...data };
    } else if (evt === 'key') onKey(data);
  }
  function armEnd() {
    clearTimeout(endTimer);
    endTimer = setTimeout(() => { if (phase === 'playing') phase = 'idle'; }, (duration + 400) / prefs.scale);
  }

  async function play() {
    if (!cur) return;
    phase = 'playing'; t = 0; frame = 0;
    const r = await callAll('play', cur.id, { scale: prefs.scale, busy: prefs.busy });
    upd(r[0]);
    armEnd();
  }
  async function setManual(on) {
    if (on) {
      if (phase === 'playing') { phase = 'stepping'; upd((await callAll('clock', 'setManual', true))[0]); }
      else await seek(0);
    } else {
      if (phase !== 'stepping') return;
      phase = 'playing';
      upd((await callAll('clock', 'setManual', false))[0]);
      armEnd();
    }
  }
  async function step(dir) {
    if (!cur) return;
    if (phase !== 'stepping') { await seek(0); return; }
    if (dir > 0) upd((await callAll('step', 1))[0]);
    else await seek(Math.max(0, Math.round(t - FRAME)));
  }
  // 拖时间轴：从头重演到这一刻；连拖时只演最后一个位置
  let seeking = false, nextSeek = null;
  async function seek(ms) {
    if (!cur) return;
    nextSeek = ms;
    phase = 'stepping';
    t = ms;
    if (seeking) return;
    seeking = true;
    try {
      while (nextSeek != null) {
        const m = nextSeek; nextSeek = null;
        const r = await callAll('seek', cur.id, m);
        if (nextSeek == null) upd(r[0]);
      }
    } finally { seeking = false; }
  }
  // 从菜单里选了动作就演一遍；逐帧时停在第 0 帧。原来选了只是选中、要再按 ▶，
  // 12-11 维护者选了「展开「bridge 自带」」等着页面展开，以为坏了
  async function pickScenario(id) {
    prefs.scenario = id;
    await tick();
    if (phase === 'stepping') await seek(0);
    else await play();
  }
  function setScale(s) { prefs.scale = s; callAll('clock', 'setScale', s); }
  function setBusy(on) { prefs.busy = on; callAll('clock', 'setBusy', on, { window: duration + 300 }); }
  function setTheme(th) { prefs.theme = th; callAll('set', { theme: th }); }
  async function setVariant(id) { if (id === prefs.variant) return; prefs.variant = id; phase = 'idle'; await callAll('set', { variant: id }); }
  async function setDevice(id) { prefs.device = id; phase = 'idle'; await tick(); await callAll('set', { device: id }); }
  let paramTimer = 0;
  function setParam(id, v) {
    prefs.params = { ...prefs.params, [id]: v };
    clearTimeout(paramTimer);
    paramTimer = setTimeout(() => callAll('set', { params: $state.snapshot(prefs.params) }), 60);
  }
  function resetParams() { prefs.params = paramDefaults(config); callAll('set', { params: $state.snapshot(prefs.params) }); }

  function onKey(e) {
    const k = e.key;
    if (k === '.') step(1);
    else if (k === ',') step(-1);
    else if (k === 'p') setManual(phase !== 'stepping');
    else if (k === 'r') play();
  }
  function onWinKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target?.closest?.('input:not([type=range]), textarea, select, [contenteditable]')) return;
    if (![',', '.', 'p', 'r'].includes(e.key)) return;
    e.preventDefault();
    onKey(e);
  }

  // —— 说明 ——
  const noteVariant = $derived(compare ? noteTab : shown[0].id);
  const notes = $derived((config.notes?.[noteVariant]?.[prefs.scenario]) || []);
  const heading = $derived(`${variants.find((v) => v.id === noteVariant)?.label || ''}${cur ? ' · ' + cur.label : ''}`);
  const ticks = $derived(notes.map((n) => [n[0], n[1]]));

  const themeItems = themes.map((id) => ({ id, icon: id === 'dark' ? ICONS.moon : ICONS.sun, title: id === 'dark' ? '暗色' : '亮色' }));
  const deviceItems = devices.map((d) => ({ id: d.id, icon: ICONS[d.id] || ICONS.desktop, title: `${d.label} ${d.w}×${d.h}` }));
  const variantItems = variants.map((v) => ({ id: v.id, label: v.label }));
</script>

<svelte:window bind:innerWidth={vw} bind:innerHeight={vh} onkeydown={onWinKey} />
<svelte:head><title>{config.title || '样稿'}</title></svelte:head>

<div class="kit" class:dark={prefs.theme === 'dark'} class:narrow style:--k-dock="{dockH}px">
  <main class="area" style:left="{area.x}px" style:top="{area.y}px" style:width="{area.w}px" style:height="{area.h}px">
    <div class="row" class:cmp={compare}>
      {#each shown as v (keyOf(v))}
        <Stage flags={flagsFor(v)} w={fit.w} h={fit.h} scale={fit.s} round={fit.round} caption={compare ? v.label : ''}
          onapi={(a) => (apis[keyOf(v)] = a)} onevent={(evt, data) => onevent(v, evt, data)} />
      {/each}
    </div>
  </main>

  {#if !narrow}
    <div class="cap tl">
      <span class="title" title={config.title}>{config.title || '样稿'}</span>
      {#if variants.length > 1 && !compare}<Seg items={variantItems} value={prefs.variant} onchange={setVariant} label="版本" />{/if}
    </div>
    <div class="cap tr" style:right="{(panelOpen && dock ? panelW + M * 2 : M)}px">
      {#if themeItems.length > 1}<Seg items={themeItems} value={prefs.theme} onchange={setTheme} label="明暗" />{/if}
      {#if deviceItems.length > 1}<span class="sep"></span><Seg items={deviceItems} value={prefs.device} onchange={setDevice} label="设备" />{/if}
      <span class="sep"></span>
      {#if variants.length > 1 && config.compare !== false}
        <button type="button" class="ib" class:on={prefs.compare} aria-pressed={prefs.compare} onclick={() => { prefs.compare = !prefs.compare; phase = 'idle'; }} title="并排对照各版本（同一只表，同时演）">{@html ICONS.compare}</button>
      {/if}
      <button type="button" class="ib" class:on={prefs.panel} aria-pressed={prefs.panel} onclick={() => (prefs.panel = !prefs.panel)} title="说明与参数">{@html ICONS.panel}</button>
    </div>
    <div class="tp" style:left="{area.x + area.w / 2}px" style:max-width="{area.w}px">
      <Transport stack={area.w < 900} {scenarios} scenario={prefs.scenario} onscenario={pickScenario} onplay={play} manual={phase === 'stepping'} onmanual={setManual} onstep={step}
        scale={prefs.scale} onscale={setScale} busy={prefs.busy} onbusy={setBusy} {t} {frame} {duration} onseek={seek} {ticks} />
    </div>
    {#if panelOpen}
      <div class="side" class:over={!dock}>
        <Panel {heading} {notes} {t} live={phase !== 'idle'} onnote={seek} tabs={compare ? variantItems : null} tab={noteTab} ontab={(v) => (noteTab = v)}
          params={config.params || []} values={prefs.params} onparam={setParam} onresetparams={resetParams} help={config.help || []} />
      </div>
    {/if}
  {:else}
    {#if sheet}
      <div class="sheet">
        <Panel sheet onclose={() => (sheet = false)} {heading} {notes} {t} live={phase !== 'idle'} onnote={(ms) => { sheet = false; seek(ms); }}
          params={config.params || []} values={prefs.params} onparam={setParam} onresetparams={resetParams} help={config.help || []} />
      </div>
    {/if}
    <div class="dockbar">
      <Transport compact {expanded} onexpand={() => (expanded = !expanded)} {scenarios} scenario={prefs.scenario} onscenario={pickScenario} onplay={play}
        manual={phase === 'stepping'} onmanual={setManual} onstep={step} scale={prefs.scale} onscale={setScale} busy={prefs.busy} onbusy={setBusy}
        {t} {frame} {duration} onseek={seek} {ticks} />
      {#if expanded}
        <div class="more">
          {#if variants.length > 1}<Seg items={variantItems} value={prefs.variant} onchange={setVariant} label="版本" dense />{/if}
          {#if themeItems.length > 1}<Seg items={themeItems} value={prefs.theme} onchange={setTheme} label="明暗" dense />{/if}
          <button type="button" class="ib txt" class:on={sheet} onclick={() => (sheet = !sheet)}>{@html ICONS.panel}<span>说明</span></button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  :global(html), :global(body) { margin: 0; height: 100%; overflow: hidden; }
  .kit {
    --k-bg: #ebeae6; --k-fg: #1c1c1a; --k-fg2: rgba(28, 28, 26, .64); --k-fg3: rgba(28, 28, 26, .42);
    --k-hair: rgba(0, 0, 0, .1); --k-cap: rgba(250, 250, 248, .74); --k-cap-solid: #fbfbfa; --k-hover: rgba(0, 0, 0, .05);
    --k-sel: rgba(255, 255, 255, .95); --k-sel-shadow: 0 0 0 .5px rgba(0, 0, 0, .08), 0 1px 3px rgba(0, 0, 0, .1);
    --k-ink: #1c1c1a; --k-ink-fg: #fbfbfa; --k-track: rgba(0, 0, 0, .14); --k-tick: rgba(0, 0, 0, .28); --k-thumb: #fff; --k-focus: rgba(60, 110, 230, .55);
    --k-shadow: 0 1px 2px rgba(0, 0, 0, .05), 0 8px 26px rgba(0, 0, 0, .08); --k-shadow-pop: 0 2px 6px rgba(0, 0, 0, .08), 0 16px 40px rgba(0, 0, 0, .16);
    --k-stage: #fff; --k-stage-shadow: 0 0 0 .5px rgba(0, 0, 0, .12), 0 18px 50px rgba(0, 0, 0, .14);
    --k-mono: ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, monospace;
    position: fixed; inset: 0; background: var(--k-bg); color: var(--k-fg);
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', 'Segoe UI', system-ui, sans-serif;
    -webkit-font-smoothing: antialiased; color-scheme: light;
  }
  .kit.dark {
    --k-bg: #0f0f10; --k-fg: #ecebe8; --k-fg2: rgba(236, 235, 232, .64); --k-fg3: rgba(236, 235, 232, .4);
    --k-hair: rgba(255, 255, 255, .1); --k-cap: rgba(34, 34, 36, .72); --k-cap-solid: #232325; --k-hover: rgba(255, 255, 255, .07);
    --k-sel: rgba(255, 255, 255, .13); --k-sel-shadow: 0 0 0 .5px rgba(255, 255, 255, .06);
    --k-ink: #ecebe8; --k-ink-fg: #141415; --k-track: rgba(255, 255, 255, .18); --k-tick: rgba(255, 255, 255, .34); --k-thumb: #ecebe8;
    --k-shadow: 0 1px 2px rgba(0, 0, 0, .3), 0 10px 30px rgba(0, 0, 0, .38); --k-shadow-pop: 0 2px 6px rgba(0, 0, 0, .3), 0 18px 44px rgba(0, 0, 0, .5);
    --k-stage: #000; --k-stage-shadow: 0 0 0 .5px rgba(255, 255, 255, .1), 0 18px 50px rgba(0, 0, 0, .5);
    color-scheme: dark;
  }
  .area { position: absolute; display: flex; align-items: center; justify-content: center; }
  .row { display: flex; align-items: center; justify-content: center; gap: 28px; }
  .narrow .area { align-items: stretch; justify-content: stretch; }
  .narrow .row { flex: 1; }

  .cap { position: absolute; display: flex; align-items: center; gap: 4px; height: 40px; padding: 0 4px; border-radius: 999px; background: var(--k-cap);
    backdrop-filter: blur(22px) saturate(1.5); -webkit-backdrop-filter: blur(22px) saturate(1.5); box-shadow: var(--k-shadow), inset 0 0 0 .5px var(--k-hair); }
  .cap.tl { left: 14px; top: 12px; max-width: calc(50vw - 40px); }
  .cap.tr { top: 12px; }
  .title { padding: 0 10px 0 12px; font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .sep { width: 1px; height: 18px; background: var(--k-hair); flex: none; margin: 0 2px; }
  .ib { display: inline-flex; align-items: center; justify-content: center; gap: 5px; width: 32px; height: 32px; border: 0; border-radius: 999px; background: none; color: var(--k-fg2); cursor: pointer; transition: background .15s, color .15s; font: inherit; }
  .ib:hover { background: var(--k-hover); color: var(--k-fg); }
  .ib.on { background: var(--k-sel); color: var(--k-fg); box-shadow: var(--k-sel-shadow); }
  .ib.txt { width: auto; padding: 0 12px 0 9px; font-size: 12.5px; }
  .ib:focus-visible { outline: 1.5px solid var(--k-focus); outline-offset: 1px; }

  .tp { position: absolute; bottom: 14px; transform: translateX(-50%); max-width: calc(100vw - 28px); }
  .side { position: absolute; top: 12px; right: 14px; bottom: 12px; width: 336px; display: flex; flex-direction: column; }
  .side > :global(.panel) { flex: 1; }
  /* 浮层（窄于 1280）从右上那排按钮下面开始：盖住它就连自己的开关都点不到，打开了关不掉（12-15 在 1081 宽踩到） */
  .side.over { z-index: 3; top: 62px; }

  .dockbar { position: absolute; left: 8px; right: 8px; bottom: max(8px, env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 6px; z-index: 4; }
  .more { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 6px; padding: 4px; border-radius: 999px; background: var(--k-cap);
    backdrop-filter: blur(22px) saturate(1.5); -webkit-backdrop-filter: blur(22px) saturate(1.5); box-shadow: var(--k-shadow), inset 0 0 0 .5px var(--k-hair); }
  .sheet { position: absolute; left: 0; right: 0; bottom: 0; height: min(64vh, 560px); display: flex; flex-direction: column; z-index: 3; padding-bottom: calc(var(--k-dock) + 16px); background: none; }
  .sheet > :global(.panel) { flex: 1; }
</style>
