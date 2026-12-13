<script>
  // 手机 App 里视频页的「卡片」：视频交给原生播放器（lib/nativeVideo.js，接口见 docs/native-video-player.md），
  // 网页这边只画一张静止的卡——海报（或原生收起时交回的那一帧）完整放进、中间一颗播放钮、画面底边是时间与一条进度线。
  // 点播放钮才交给原生，原生从卡片画面的矩形长出来；收起时这里当场换上交回的那一帧、进度停到交回的位置，原生缩回同一个矩形。
  // 卡片里不挂 <video>、不发起任何取流请求（只在当前页预取一次媒体信息：时长、尺寸、同名字幕清单，组包时带给原生）。
  //
  // 两种挂法：
  //   外框自己的页（MediaViewer 的视频页、工作台内嵌预览）：轻点显隐外框、下滑关闭（同 VideoPlayer 的下滑手感）；
  //     卡片上没有横滑，换文件走顶栏的上一个 / 下一个（声明 barNav）。
  //   混排画廊的滑轨里（rail）：手势全归画廊——横滑翻页、下拉关闭（跟手位移经 dis 传进来）、轻点显隐外框；只有播放钮归这里。
  // 原生没接（nvOpen 返回 false）：preview.nvOff 置上，宿主改挂网页播放器（画廊另经 onfallback 把这一页换成 VideoPlayer）。
  import { onMount, untrack } from 'svelte';
  import VIcon from './kit/VIcon.svelte';
  import { useViewer } from './kit/context.js';
  import { clusterGlass } from './kit/clusterGlass.js';
  import { preview, nvUse, cloudMediaUrl, cloudFileUrl } from '../../lib/preview.svelte.js';
  import { nvOpen, nvActive, nvLast, nvNote, nvKnown, nvInfo, nvRegisterCard, nvKey, nvRectOf } from '../../lib/nativeVideo.js';
  import { nativeUrls } from '../../lib/server.js';
  import { fmtTime } from '../../lib/avUtil.js';
  import { spring, SPRING, velocityTracker, reduced } from '../../lib/motion.js';
  import { t } from '../../lib/i18n.js';

  let { item, rail = false, current = true, dis = null, onfallback = null } = $props();
  const viewer = useViewer();

  let root = $state(null), btn = $state(null);
  let W = $state(0), H = $state(0);

  // —— 原生交回来的那一帧与进度（卡片重挂也接着显示）——
  const l0 = untrack(() => nvLast(item));
  let frame = $state(l0?.frame || '');
  let tNow = $state(l0?.t || 0), durBack = $state(l0?.dur || 0), ended = $state(!!l0?.ended);
  let mInfo = $state.raw(untrack(() => nvInfo(item)));
  const dur = $derived(durBack || Number(item.duration) || Number(mInfo?.dur) || 0);
  const prog = $derived(dur > 0 ? (ended ? 1 : Math.min(1, tNow / dur)) : 0);

  // —— 画面：海报是图才用（同 ImageView：本地来源没有抽帧时 poster 指向视频本身）——
  const poster = $derived(item.poster && item.poster !== item.url ? item.poster : item.thumbUrl || '');
  let posterErr = $state(false);
  const shown = $derived(frame || (posterErr ? '' : poster));
  let natW = $state(0), natH = $state(0);
  function onImg(e) { const im = e.currentTarget; if (im.naturalWidth > 0) { natW = im.naturalWidth; natH = im.naturalHeight; } }
  function onImgErr() { if (!frame) posterErr = true; }
  // 画面比例：正显示着的图优先（转过方向的竖拍以画出来的为准），其次条目 / 媒体信息里的尺寸，都没有按 16:9
  const ar = $derived.by(() => {
    if (shown && natW > 0 && natH > 0) return natW / natH;
    const w = Number(item.width) || Number(mInfo?.w) || 0, h = Number(item.height) || Number(mInfo?.h) || 0;
    return w > 0 && h > 0 ? w / h : 16 / 9;
  });
  // 画面在卡片里完整放进、居中（中心恒在卡片中心，播放钮因此只需居中摆）
  const pic = $derived.by(() => {
    if (!(W > 0 && H > 0)) return { x: 0, y: 0, w: W, h: H };
    let w = W, h = W / ar;
    if (h > H) { h = H; w = H * ar; }
    return { x: (W - w) / 2, y: (H - h) / 2, w, h };
  });
  // 画面底边贴着屏幕底时，时间与进度线让出系统手势条
  const lift = $derived(`max(0px, calc(env(safe-area-inset-bottom, 0px) - ${Math.max(0, H - pic.y - pic.h)}px))`);

  // 画面此刻在视口里的矩形（下拉途中的缩放、外框舞台的缩放都算进去）
  function picRect() {
    if (!root || !(W > 0)) return null;
    const b = root.getBoundingClientRect();
    const k = b.width / W || 1;
    return nvRectOf({ x: b.left + pic.x * k, y: b.top + pic.y * k, w: pic.w * k, h: pic.h * k });
  }

  // —— 和原生的交接 ——
  let popT = 0;
  function pop() {
    clearTimeout(popT);
    if (!btn || reduced()) return;
    try { btn.animate([{ opacity: 0, transform: 'scale(.82)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.05,.7,.1,1)' }); } catch {}
  }
  $effect(() => {
    const key = nvKey(item);
    return nvRegisterCard({
      key,
      rect: () => { if (!current) return null; const r = picRect(); return r ? { ...r, fit: 'contain' } : null; },
      // 收起：当场换上交回的那一帧、进度停到交回的位置（原生正缩回这里，盖着看不见换的那一下）
      onClosing: (v) => { frame = v.frame; tNow = v.t; if (v.dur > 0) durBack = v.dur; ended = v.ended; clearTimeout(popT); popT = setTimeout(pop, 1500); },
      // 收完：播放钮从中间重新长出来
      onClosed: () => pop(),
    });
  });

  let openAt = -1e9;
  function play(e) {
    e?.stopPropagation();
    if (viewer.closing) return;
    if (nvActive() && performance.now() - openAt < 2000) return;   // 连点：上一下原生正在开
    const items = viewer.items, map = [];
    for (let i = 0; i < items.length; i++) if (nvUse(items[i])) map.push(i);
    const at = map.indexOf(items.findIndex((x) => x.key === item.key));
    if (at < 0) { fallback(); return; }
    const l = nvLast(item), cont = !!l && !l.ended && l.t > 0;   // 卡片停在交回的位置：接着放，垫交回的那一帧
    openAt = performance.now();
    const ok = nvOpen(map.map((i) => items[i]), at, {
      rect: picRect(), fit: 'contain', frame: cont ? l.frame : '', t: cont ? l.t : 0,
      // 列表换到了另一项（播完下一个、通知栏下一个）：查看器跟着翻过去，收起时缩回那一项的卡片
      onItem: (k) => { const i = map[k]; if (i != null && viewer.items === items && viewer.index !== i) viewer.go(i); },
    });
    if (!ok && !nvActive()) fallback();
  }
  function fallback() { preview.nvOff = true; onfallback?.(); }

  // —— 媒体信息（当前页、云端文件才有）：时长与尺寸先把卡片排对，同名字幕清单带给原生 ——
  $effect(() => {
    if (!current) return;
    const it = item, st = it.saveTarget;
    if (nvKnown(it) || !it.streamUrl || st?.origin !== 'cloud') return;
    let dead = false;
    const tm = setTimeout(async () => {
      try {
        const r = await fetch(cloudMediaUrl(st.rel, 'media-meta', { ws: st.ws || '', mt: it.mtime || 0 }));
        if (!r.ok || dead) return;
        const m = await r.json();
        const rel = String(st.rel), dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
        const subs = (Array.isArray(m?.subs) ? m.subs : []).map((s) => {
          const u = s?.name ? nativeUrls(cloudFileUrl(dir + s.name, { ws: st.ws || '', http: true })) : null;
          if (!u) return null;
          const x = { label: s.lang || s.name, url: u[0], mime: /^srt$/i.test(s.ext || '') ? 'application/x-subrip' : 'text/vtt' };
          if (s.lang) x.lang = s.lang;
          return x;
        }).filter(Boolean);
        nvNote(it, { dur: m?.duration > 0 ? +m.duration : 0, w: m?.width > 0 ? +m.width : 0, h: m?.height > 0 ? +m.height : 0, subs });
        if (!dead) mInfo = nvInfo(it);
      } catch {}
    }, 300);
    return () => { dead = true; clearTimeout(tm); };
  });

  // —— 外框自己的页：轻点显隐、下滑关闭（混排画廊里这些归画廊）——
  let g = null, dragY = $state(0), dragAnim = null;
  const vt = velocityTracker(100);
  function down(e) {
    if (rail || g || viewer.closing || e.target.closest?.('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragAnim?.cancel(); dragAnim = null;
    g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), mode: 'maybe' };
    vt.reset(); vt.add(e.clientY, e.timeStamp);
  }
  function move(e) {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    vt.add(e.clientY, e.timeStamp);
    if (g.mode === 'maybe') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (dy > 0 && Math.abs(dy) > Math.abs(dx)) { g.mode = 'drag'; try { root.setPointerCapture(g.id); } catch {} }
      else { g.mode = 'pass'; return; }
    }
    if (g.mode !== 'drag') return;
    dragY = dy >= 0 ? dy : dy * 0.3;
    viewer.dragProgress(Math.min(1, Math.max(0, dy) / 320));
  }
  function up(e) {
    if (!g || e.pointerId !== g.id) return;
    const s = g; g = null;
    try { root.releasePointerCapture(s.id); } catch {}
    if (e.type === 'pointercancel') { if (s.mode === 'drag') settle(); return; }
    if (s.mode === 'maybe') { if (performance.now() - s.t0 < 500) viewer.chrome.toggle(); return; }
    if (s.mode !== 'drag') return;
    const dy = e.clientY - s.y0, vy = vt.get();
    if (dy > 0 && (vy > 600 || (dy > H * 0.15 && vy > -100))) { viewer.close(); return; }
    settle();
  }
  function settle() {
    const y0 = dragY;
    dragAnim?.cancel(); dragAnim = null;
    if (!y0) { viewer.dragProgress(0); return; }
    const p0 = Math.min(1, Math.max(0, y0) / 320);
    dragAnim = spring({
      from: 1, to: 0, ...SPRING.crisp, restDist: 0.002, restVel: 0.02,
      onUpdate: (k) => { dragY = y0 * k; viewer.dragProgress(p0 * k); },
      onDone: () => { dragAnim = null; dragY = 0; viewer.dragProgress(0); },
    });
    if (!dragAnim.alive) dragAnim = null;
  }

  // —— 声明给外框（混排画廊里由画廊统一声明）——
  $effect(() => {
    if (rail) return;
    return viewer.declare({
      barNav: () => true,   // 卡片上没有横滑：换文件走顶栏的上一个 / 下一个
      menu: [],
      info: () => {
        const w = Number(item.width) || Number(mInfo?.w) || 0, h = Number(item.height) || Number(mInfo?.h) || 0;
        return [
          w > 0 && h > 0 ? { label: t('分辨率'), value: `${w} × ${h}` } : null,
          dur > 0 ? { label: t('时长'), value: fmtTime(dur) } : null,
        ].filter(Boolean);
      },
    }, { key: item.key });
  });

  onMount(() => () => { clearTimeout(popT); dragAnim?.cancel(); dragAnim = null; if (g?.mode === 'drag') viewer.dragProgress(0); g = null; });

  const xf = $derived(rail ? (dis ? `translate3d(${dis.x}px,${dis.y}px,0) scale(${dis.k})` : null) : dragY ? `translate3d(0,${dragY}px,0)` : null);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="nvc" class:self={!rail} bind:this={root} bind:clientWidth={W} bind:clientHeight={H} data-nv-card={item.key} style:transform={xf}
  onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} oncontextmenu={(e) => e.preventDefault()}>
  <div class="nvc-pic" style:left={pic.x + 'px'} style:top={pic.y + 'px'} style:width={pic.w + 'px'} style:height={pic.h + 'px'}>
    {#if shown}
      <img src={shown} alt="" aria-hidden="true" draggable="false" decoding="async" onload={onImg} onerror={onImgErr} />
    {/if}
    {#if dur > 0}
      <i class="nvc-grad"></i>
      <span class="nvc-tm" style:--lift={lift}>{fmtTime(ended ? dur : tNow)}<em>/ {fmtTime(dur)}</em></span>
      <i class="nvc-bar" style:--lift={lift}><i style:transform="scaleX({prog})"></i></i>
    {/if}
  </div>
  <!-- 播放钮：同 VideoPlayer 触屏中央那颗的材质（kit/clusterGlass.js 液态玻璃，不支持的内核走磨砂退路）；
       簇容器铺满卡片、按钮居中——画面中心就是卡片中心 -->
  <div class="nvc-cluster" use:clusterGlass={{ on: current && !viewer.closing }}>
    <button type="button" class="nvc-play" data-glass="m" bind:this={btn} onclick={play} aria-label={t('播放')} tabindex={current ? 0 : -1}>
      <VIcon name="play" size={30} />
    </button>
  </div>
</div>

<style>
  .nvc { position: absolute; inset: 0; overflow: hidden; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .nvc.self { touch-action: none; }
  .nvc-pic { position: absolute; overflow: hidden; background: #000; }
  .nvc-pic img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; pointer-events: none; -webkit-user-drag: none; }
  /* 画面底边：渐暗 + 时间（t / 时长）+ 一条进度线（只是读数，不可拖：拖进度在原生播放器里） */
  .nvc-grad { position: absolute; left: 0; right: 0; bottom: 0; height: 56px; background: linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, .5)); pointer-events: none; }
  .nvc-tm { position: absolute; left: 12px; bottom: calc(11px + var(--lift, 0px)); font-size: 13px; color: #fff; font-variant-numeric: tabular-nums; white-space: nowrap;
    text-shadow: 0 1px 2px rgba(0, 0, 0, .5); pointer-events: none; }
  .nvc-tm em { font-style: normal; color: rgba(255, 255, 255, .6); margin-left: .3em; }
  .nvc-bar { position: absolute; left: 0; right: 0; bottom: var(--lift, 0px); height: 3px; background: rgba(255, 255, 255, .28); pointer-events: none; }
  .nvc-bar i { position: absolute; inset: 0; background: #fff; transform-origin: left center; }

  /* 播放钮：照 VideoPlayer 的 .vp-cbtn（玻璃生效时容器带 .glass，按钮自己不画底；退路是一层磨砂 + 细高光边） */
  .nvc-cluster { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  .nvc-play { pointer-events: auto; position: relative; width: 52px; height: 52px; border: 0; padding: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    color: #fff; cursor: pointer; background: rgba(22, 22, 24, .38); box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .22), inset 0 1px 0 rgba(255, 255, 255, .18);
    -webkit-backdrop-filter: blur(14px) saturate(1.5); backdrop-filter: blur(14px) saturate(1.5); -webkit-tap-highlight-color: transparent;
    transition: transform 240ms cubic-bezier(.2, .8, .2, 1); }
  .nvc-play :global(.vw-ic) { filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .28)); }
  .nvc-cluster:global(.glass) .nvc-play { background: none; box-shadow: 0 6px 22px rgba(0, 0, 0, .16); -webkit-backdrop-filter: none; backdrop-filter: none; }
  .nvc-play:active { transform: scale(1.08); }
  .nvc-play:focus-visible { outline: 2px solid var(--vw-focus, #fff); outline-offset: 2px; }
</style>
