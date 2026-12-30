<script module>
  // 同一时间只播一条：新的一条开播时，上一条停回原样
  let active = null;
</script>

<script>
  // 对话里你发出的一条语音：播放键 + 一排柱子（越长的语音柱子越多）+ 时长。
  //   刚发出：整条在自己的位置上升起（同文字气泡），柱子从左到右依次立起来
  //   播放：播过的柱子变实、没播的退淡，进度由一个 rAF 循环推（裁切那一层，不逐根改颜色）；时长换成当前位置，只滚变了的那一位
  //   点 / 拖柱子：跳到那里接着播；同一时间只播一条
  // 声音：刚发完用本地那份（clip.url，不等上传）；重开线程时走产物接口。时长、波形记在侧车里，
  // 没记到的（只有 Codex 自己的历史）时长从文件名里取、波形按路径给一条稳定的起伏。
  import { onMount } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { anim, EASE, reduced, roll } from '../../lib/codex/motion.js';
  import { riseIn } from '../../lib/codex/thread/fx.js';
  import { codexArtifactUrl } from '../../lib/preview.svelte.js';
  import { mediaFallbackUrl } from '../../lib/server.js';
  import { fmtTime, voiceMsOfName, fallbackPeaks } from '../../lib/codex/voice/level.js';

  let { clip, sid = '', fresh = false } = $props();

  let root = $state(null);
  let baseEl = $state(null);
  let fillEl = $state(null);
  let barsEl = $state(null);
  let timeEl = $state(null);
  let state = $state('rest');      // rest | play | pause
  let failed = $state(false);      // 声音取不到（文件没了）
  let heard = $state(0);           // 从声音文件里读到的时长（侧车和文件名里都没有时用）
  let audio = null;
  let audioSrc = '';
  let raf = 0;
  let pos = 0;                     // 播到第几毫秒
  let shown = '';
  let dragging = false;

  const ms = $derived(Math.max(1, clip.ms || voiceMsOfName(clip.name || clip.path) || heard || 0));
  const peaks = $derived(clip.peaks?.length ? clip.peaks : fallbackPeaks(clip.path || clip.name, ms));
  const src = $derived(clip.url || (clip.path ? codexArtifactUrl(sid, clip.path, { name: clip.name || '', media: true }) : ''));
  const barH = (p) => (3 + p * 17).toFixed(1);

  function paint() {
    const p = Math.min(1, pos / ms);
    if (fillEl) fillEl.style.clipPath = `inset(0 ${((1 - p) * 100).toFixed(2)}% 0 0)`;
    barsEl?.setAttribute('aria-valuenow', String(Math.round(pos / 1000)));
    const txt = fmtTime(state === 'rest' ? ms : pos);
    if (txt !== shown && timeEl) { roll(timeEl, txt, { instant: !shown }); shown = txt; }
  }
  // 时长后来才知道（从声音文件里读到）：把那几个字补上
  $effect(() => { void ms; paint(); });

  function loop() {
    raf = requestAnimationFrame(loop);
    if (dragging || !audio) return;
    pos = audio.currentTime * 1000;
    if (audio.ended || pos >= ms) { finish(); return; }
    paint();
  }
  function stopLoop() { cancelAnimationFrame(raf); raf = 0; }

  function finish() {
    stopLoop();
    try { audio?.pause(); if (audio) audio.currentTime = 0; } catch {}
    if (active === api) active = null;
    state = 'rest';
    // 播完：实的那一层留在满格淡掉（样式里的过渡），之后进度归零
    pos = ms;
    paint();
    setTimeout(() => { if (state === 'rest') { pos = 0; if (fillEl) fillEl.style.clipPath = 'inset(0 100% 0 0)'; } }, 260);
  }

  function rest() {
    stopLoop();
    try { audio?.pause(); } catch {}
    state = 'rest';
    pos = 0;
    paint();
    if (fillEl) fillEl.style.clipPath = 'inset(0 100% 0 0)';
  }

  function pause() {
    if (state !== 'play') return;
    stopLoop();
    try { audio?.pause(); } catch {}
    state = 'pause';
  }

  // 刚发完的那几秒 src 是本地那份，之后重开线程是产物接口：地址换了就换一个播放器
  let detour = '';   // 局域网取不到时换的隧道地址，只顶替当前这个 src
  function player() {
    if (audio && audioSrc === src) return audio;
    try { audio?.pause(); } catch {}
    if (audioSrc !== src) detour = '';
    audioSrc = src;
    const a = audio = new Audio(detour || src);
    audio.preload = 'auto';
    a.addEventListener('loadedmetadata', () => { if (Number.isFinite(a.duration) && a.duration > 0) heard = Math.round(a.duration * 1000); });
    audio.addEventListener('error', () => lost(a));
    return audio;
  }
  // new Audio() 不在文档里，全局自愈（mediaHeal）管不到：自己换一次隧道，再失败才算不可用
  function lost(a) {
    if (a !== audio) return;   // error 事件和 play() 的拒绝会各来一次
    const used = detour || audioSrc, next = mediaFallbackUrl(used);
    audio = null;              // 失败过的播放器不会自己好，下次点播放要新建
    detour = next !== used ? next : '';
    if (detour) { if (state === 'play') play(); return; }
    failed = true;
    if (active === api) active = null;
    rest();
  }

  function play() {
    if (!src) return;
    if (active && active !== api) active.stop();
    active = api;
    failed = false;
    if (state === 'rest') pos = 0;
    const a = player();
    try { a.currentTime = pos / 1000; } catch {}
    a.play().catch(() => { if (state === 'play') lost(a); });
    state = 'play';
    paint();
    if (!raf) raf = requestAnimationFrame(loop);
  }

  const api = { stop: () => { if (state !== 'rest') rest(); } };

  function toggle() { state === 'play' ? pause() : play(); }

  /* ---------------- 点 / 拖柱子跳转 ---------------- */
  function seekTo(clientX) {
    const r = barsEl.getBoundingClientRect();
    pos = Math.min(ms - 1, Math.max(0, ((clientX - r.left) / r.width) * ms));
    if (state === 'rest') state = 'pause';
    paint();
  }
  function onBarsDown(e) {
    if (e.button !== 0) return;
    dragging = true;
    try { barsEl.setPointerCapture(e.pointerId); } catch {}
    seekTo(e.clientX);
  }
  function onBarsMove(e) { if (dragging) seekTo(e.clientX); }
  function onBarsUp() {
    if (!dragging) return;
    dragging = false;
    play();
  }
  function onBarsKey(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    pos = Math.min(ms - 1, Math.max(0, pos + (e.key === 'ArrowRight' ? 1000 : -1000)));
    if (state === 'rest') state = 'pause';
    if (audio) { try { audio.currentTime = pos / 1000; } catch {} }
    paint();
  }

  onMount(() => {
    paint();
    if (fillEl) fillEl.style.clipPath = 'inset(0 100% 0 0)';
    if (fresh && !reduced()) {
      riseIn(root, { delay: 30 });
      // 柱子从左到右依次立起来（总共不超过 0.5 秒）
      const bars = baseEl ? [...baseEl.children] : [];
      const gap = Math.min(9, 320 / Math.max(1, bars.length));
      bars.forEach((b, i) => anim(b, [{ transform: 'scaleY(.12)', opacity: 0.2 }, { transform: 'scaleY(1)', opacity: 1 }], { dur: 340, ease: EASE.pop, delay: 110 + i * gap }));
    }
    return () => {
      // 先断开引用再暂停：还没加载完的 play() 会因此被拒绝，不断开就会当成取不到、换隧道接着放
      const a = audio;
      audio = null; state = 'rest';
      stopLoop();
      try { a?.pause(); } catch {}
      if (active === api) active = null;
    };
  });
</script>

<div class="vmsg sq" class:on={state !== 'rest'} class:failed bind:this={root} role="group" aria-label={t('语音消息 {d}', { d: fmtTime(ms) })}>
  <button type="button" class="vplay" class:playing={state === 'play'} aria-label={state === 'play' ? t('暂停') : t('播放')}
    title={failed ? t('此语音文件已不可用') : state === 'play' ? t('暂停') : t('播放')} onclick={toggle}>
    <svg viewBox="0 0 20 20" aria-hidden="true"><path /></svg>
  </button>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="vbars" bind:this={barsEl} role="slider" tabindex="0" aria-label={t('播放进度')} aria-valuemin="0" aria-valuemax={Math.round(ms / 1000)} aria-valuenow="0"
    onpointerdown={onBarsDown} onpointermove={onBarsMove} onpointerup={onBarsUp} onpointercancel={onBarsUp} onkeydown={onBarsKey}>
    <div class="lay base" bind:this={baseEl}>{#each peaks as p}<i style="height:{barH(p)}px"></i>{/each}</div>
    <div class="lay fill" bind:this={fillEl} aria-hidden="true">{#each peaks as p}<i style="height:{barH(p)}px"></i>{/each}</div>
  </div>
  <span class="vtime roll" bind:this={timeEl} aria-hidden="true"></span>
</div>

<style>
  .vmsg { align-self: flex-end; display: inline-flex; align-items: center; gap: 10px; max-width: min(80%, 560px); padding: 7px 14px 7px 7px; background: var(--user); --r: 18px; user-select: none; -webkit-user-select: none; }
  /* 播放键：和发送键同一枚黑芯（小一号）。三角 ⇄ 两竖是同一条路径在变 */
  .vplay { position: relative; flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--btn); color: var(--btn-fg);
    transition: transform calc(var(--k) * 200ms) var(--ease-out), box-shadow var(--d-2), opacity var(--d-2); }
  .vplay:active { transform: scale(.9); transition-duration: calc(var(--k) * 80ms); }
  @media (hover: hover) and (pointer: fine) { .vplay:hover { box-shadow: 0 0 0 3px var(--fill3); } }
  .vplay svg { width: 16px; height: 16px; }
  .vplay path { fill: currentColor; d: path("M7.6 5.2L11.4 7.6L11.4 12.4L7.6 14.8Z M11.4 7.6L15.2 10L15.2 10L11.4 12.4Z"); transition: d calc(var(--k) * 240ms) var(--sp-snap, var(--ease-out)); }
  .vplay.playing path { d: path("M6.6 5.4L8.9 5.4L8.9 14.6L6.6 14.6Z M11.1 5.4L13.4 5.4L13.4 14.6L11.1 14.6Z"); }
  /* 声音取不到：播放键退淡，柱子和时长照旧（这条消息说过什么还看得出有多长） */
  .vmsg.failed .vplay { opacity: .38; }

  .vbars { position: relative; flex: none; height: 26px; cursor: pointer; touch-action: none; outline-offset: 4px; border-radius: 4px; }
  .lay { display: flex; align-items: center; gap: 2px; height: 100%; }
  .lay i { flex: none; width: 2px; border-radius: 1px; background: currentColor; transform-origin: 50% 50%; }
  .base { color: var(--fg2); transition: color calc(var(--k) * 220ms); }
  .vmsg.on .base { color: var(--fg4); }
  .fill { position: absolute; inset: 0; color: var(--fg); opacity: 0; pointer-events: none; transition: opacity calc(var(--k) * 240ms); }
  .vmsg.on .fill { opacity: 1; transition-duration: calc(var(--k) * 120ms); }

  .vtime { flex: none; min-width: 2.3em; font: 12px/1 var(--mono); font-variant-numeric: tabular-nums; color: var(--fg3); transition: color var(--d-3); }
  .vmsg.on .vtime { color: var(--fg2); }
</style>
