<script>
  // 走带条：选动作、演一遍、速度、逐帧、卡顿仿真、时间轴。时间轴上的细条是说明里每条细节的时间段。
  import Seg from './Seg.svelte';
  import { ICONS } from './icons.js';
  import { SCALES } from './prefs.svelte.js';

  let {
    scenarios, scenario, onscenario, onplay, manual, onmanual, onstep, scale, onscale, busy, onbusy,
    t = 0, frame = 0, duration = 600, onseek, ticks = [], compact = false, expanded = false, onexpand, stack = false,
  } = $props();

  const SPEED_LABEL = { 1: '1×', 0.5: '½', 0.25: '¼', 0.1: '⅒' };
  const speeds = SCALES.map((s) => ({ id: s, label: SPEED_LABEL[s], title: s === 1 ? '原速' : `慢放到 ${SPEED_LABEL[s]}` }));
  const span = $derived(Math.max(100, Math.round((duration + 200) / 10) * 10));
  const cur = $derived(scenarios.find((s) => s.id === scenario));
  let menu = $state(false);
  let menuEl = $state();
  $effect(() => {
    if (!menu) return;
    const off = (e) => { if (!menuEl?.contains(e.target)) menu = false; };
    const esc = (e) => { if (e.key === 'Escape') menu = false; };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc); };
  });
</script>

{#snippet picker()}
  {#if scenarios.length}
    <div class="pick" bind:this={menuEl}>
      <button type="button" class="pbtn" aria-haspopup="listbox" aria-expanded={menu} onclick={() => (menu = !menu)} title="选择动作">
        <span class="pl">{cur?.label || '动作'}</span>{@html ICONS.chevron}
      </button>
      {#if menu}
        <div class="menu" role="listbox" aria-label="动作">
          {#each scenarios as s (s.id)}
            <button type="button" role="option" aria-selected={s.id === scenario} class:sel={s.id === scenario} onclick={() => { menu = false; onscenario(s.id); }}>
              <span class="mk">{#if s.id === scenario}{@html ICONS.check}{/if}</span><span>{s.label || s.id}</span>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet play()}
  <button type="button" class="ib play" onclick={onplay} title="按当前速度演一遍（R）" aria-label="演一遍" disabled={!scenarios.length}>{@html ICONS.play}</button>
{/snippet}

{#snippet steps()}
  <div class="grp">
    <button type="button" class="ib" onclick={() => onstep(-1)} title="上一帧（,）" aria-label="上一帧" disabled={!scenarios.length}>{@html ICONS.prev}</button>
    <button type="button" class="tg" class:on={manual} aria-pressed={manual} onclick={() => onmanual(!manual)} title="逐帧：画面停住，用左右两枚键一帧一帧走（P）">{@html ICONS.frames}<span>逐帧</span></button>
    <button type="button" class="ib" onclick={() => onstep(1)} title="下一帧（.）" aria-label="下一帧" disabled={!scenarios.length}>{@html ICONS.next}</button>
  </div>
{/snippet}

{#snippet stall()}
  <button type="button" class="tg" class:on={busy} aria-pressed={busy} onclick={() => onbusy(!busy)}
    title="卡顿仿真：动作开始后的一段时间里，主线程按手机录屏量到的节奏掉帧，合成线程上的动画照走。同一个画面分给两边驱动时会在这里撕开">{@html ICONS.stall}<span>卡顿仿真</span></button>
{/snippet}

{#snippet scrub()}
  <div class="scrub">
    <div class="track">
      {#each ticks as [a, b], i (i)}
        {#if a >= 0}<span class="tick" style:left="{(Math.min(a, span) / span) * 100}%" style:width="{Math.max(0.6, ((Math.min(b, span) - Math.min(a, span)) / span) * 100)}%"></span>{/if}
      {/each}
      <input type="range" min="0" max={span} step="1" value={Math.min(span, Math.round(t))} aria-label="时间轴" disabled={!scenarios.length}
        oninput={(e) => onseek(+e.currentTarget.value)} />
    </div>
    <span class="time"><b>{Math.round(t)}</b> ms{#if manual}<i>第 {frame} 帧</i>{/if}</span>
  </div>
{/snippet}

{#if compact}
  <div class="bar compact" data-expanded={expanded}>
    <div class="row">
      {@render play()}
      {@render scrub()}
      <button type="button" class="ib" onclick={onexpand} aria-expanded={expanded} title={expanded ? '收起控制' : '更多控制'} aria-label="更多控制">{@html ICONS.more}</button>
    </div>
    {#if expanded}
      <div class="row wrap">
        {@render picker()}
        {@render steps()}
      </div>
      <div class="row wrap">
        <Seg items={speeds} value={scale} onchange={onscale} label="速度" dense />
        {@render stall()}
      </div>
    {/if}
  </div>
{:else if stack}
  <div class="bar stack">
    <div class="row">
      {@render picker()}
      {@render play()}
      <span class="sep"></span>
      <Seg items={speeds} value={scale} onchange={onscale} label="速度" dense />
      <span class="sep"></span>
      {@render steps()}
      {@render stall()}
    </div>
    <div class="row">{@render scrub()}</div>
  </div>
{:else}
  <div class="bar">
    {@render picker()}
    {@render play()}
    <span class="sep"></span>
    <Seg items={speeds} value={scale} onchange={onscale} label="速度" dense />
    <span class="sep"></span>
    {@render steps()}
    {@render stall()}
    <span class="sep"></span>
    {@render scrub()}
  </div>
{/if}

<style>
  .bar { display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: 999px; background: var(--k-cap); backdrop-filter: blur(22px) saturate(1.5);
    -webkit-backdrop-filter: blur(22px) saturate(1.5); box-shadow: var(--k-shadow), inset 0 0 0 .5px var(--k-hair); }
  .bar.compact, .bar.stack { flex-direction: column; align-items: stretch; gap: 4px; border-radius: 22px; padding: 6px; }
  .bar.stack .row:last-child { padding: 0 6px 0 10px; }
  .row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .row.wrap { flex-wrap: wrap; justify-content: center; }
  .sep { width: 1px; height: 18px; background: var(--k-hair); flex: none; }
  button { font: inherit; }
  .ib { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 999px; background: none; color: var(--k-fg2); cursor: pointer; transition: background .15s, color .15s; }
  .ib:hover:not(:disabled) { background: var(--k-hover); color: var(--k-fg); }
  .ib:disabled { opacity: .35; cursor: default; }
  .ib.play { background: var(--k-ink); color: var(--k-ink-fg); }
  .ib.play:hover:not(:disabled) { background: var(--k-ink); color: var(--k-ink-fg); filter: brightness(1.12); }
  .grp { display: inline-flex; align-items: center; gap: 2px; }
  .tg { display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 11px 0 9px; border: 0; border-radius: 999px; background: none; color: var(--k-fg2); font-size: 12.5px; cursor: pointer; white-space: nowrap; transition: background .15s, color .15s; }
  .tg:hover { background: var(--k-hover); color: var(--k-fg); }
  .tg.on { background: var(--k-sel); color: var(--k-fg); box-shadow: var(--k-sel-shadow); }
  button:focus-visible { outline: 1.5px solid var(--k-focus); outline-offset: 1px; }

  .pick { position: relative; }
  .pbtn { display: inline-flex; align-items: center; gap: 4px; height: 32px; max-width: 200px; padding: 0 10px 0 14px; border: 0; border-radius: 999px; background: var(--k-hover); color: var(--k-fg); font-size: 12.5px; cursor: pointer; }
  .pbtn .pl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pbtn :global(svg) { flex: none; color: var(--k-fg3); }
  .menu { position: absolute; left: 0; bottom: calc(100% + 8px); min-width: 190px; max-height: 50vh; overflow: auto; padding: 5px; border-radius: 14px; background: var(--k-cap-solid);
    box-shadow: var(--k-shadow-pop), inset 0 0 0 .5px var(--k-hair); z-index: 5; }
  .menu button { display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; padding: 0 12px 0 6px; border: 0; border-radius: 9px; background: none; color: var(--k-fg); font-size: 13px; text-align: left; cursor: pointer; white-space: nowrap; }
  .menu button:hover { background: var(--k-hover); }
  .menu .mk { display: inline-flex; width: 16px; color: var(--k-fg2); }

  .scrub { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 auto; }
  .track { position: relative; flex: 1 1 auto; min-width: 120px; height: 32px; display: flex; align-items: center; }
  .bar:not(.compact):not(.stack) .track { width: 220px; flex: 0 0 auto; }
  /* 说明里每条细节的时间段画在轨道上（轨道本身半透明，叠出来是深一截） */
  .tick { position: absolute; top: 50%; height: 3px; margin-top: -1.5px; border-radius: 2px; background: var(--k-tick); pointer-events: none; }
  input[type=range] { -webkit-appearance: none; appearance: none; width: 100%; height: 32px; margin: 0; background: none; cursor: pointer; }
  input[type=range]:disabled { cursor: default; opacity: .4; }
  input[type=range]::-webkit-slider-runnable-track { height: 3px; border-radius: 2px; background: var(--k-track); }
  input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; margin-top: -5.5px; border-radius: 50%; background: var(--k-thumb); box-shadow: 0 1px 3px rgba(0, 0, 0, .25), 0 0 0 .5px rgba(0, 0, 0, .12); }
  input[type=range]::-moz-range-track { height: 3px; border-radius: 2px; background: var(--k-track); }
  input[type=range]::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--k-thumb); }
  input[type=range]:focus-visible { outline: none; }
  input[type=range]:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 3px var(--k-focus); }
  .time { flex: none; min-width: 64px; padding-right: 8px; font: 12px/1 var(--k-mono); color: var(--k-fg2); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .time b { font-weight: 600; color: var(--k-fg); }
  .time i { font-style: normal; margin-left: 8px; color: var(--k-fg3); }
</style>
