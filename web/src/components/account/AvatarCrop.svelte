<script>
  // 换头像的裁剪框：选好图片后弹出来，拖动摆位置、滑块 / 滚轮 / 双指缩放，圆形取景，点「使用」出一张 256 的小图。
  // 挂到 body 上（设置外壳带 transform，fixed 浮层在里面会被圈住），所以颜色自带，不读外壳的令牌。
  import { onMount } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { loadImageFile, imgSize, renderAvatar } from '../../lib/avatarImage.js';

  let { file, dark = true, busy = false, error = '', onDone, onCancel } = $props();

  let view = $state(260);           // 取景框边长
  let bmp = null;                   // 解码好的图（出图用）
  let url = $state('');             // 显示用
  let nat = $state({ w: 1, h: 1 });
  let ready = $state(false), bad = $state(false);
  let scale = $state(1), x = $state(0), y = $state(0);
  const minScale = $derived(view / Math.max(1, Math.min(nat.w, nat.h)));
  const maxScale = $derived(minScale * 5);
  // 滑块走对数刻度：放大前半段手感不至于太快
  const zoomT = $derived(ready ? Math.log(scale / minScale) / Math.log(5) : 0);

  function clamp() {
    const w = nat.w * scale, h = nat.h * scale;
    x = Math.min(0, Math.max(view - w, x));
    y = Math.min(0, Math.max(view - h, y));
  }
  // 以取景框里的 (cx, cy) 为中心缩放到 s
  function zoomAt(s, cx = view / 2, cy = view / 2) {
    s = Math.max(minScale, Math.min(maxScale, s));
    const k = s / scale;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k;
    scale = s; clamp();
  }

  onMount(() => {
    let alive = true;
    const obj = URL.createObjectURL(file);
    url = obj;
    view = Math.min(280, Math.max(200, window.innerWidth - 96));
    loadImageFile(file).then((img) => {
      if (!alive) return;
      bmp = img; nat = imgSize(img);
      scale = view / Math.min(nat.w, nat.h);
      x = (view - nat.w * scale) / 2; y = (view - nat.h * scale) / 2;
      ready = true;
    }).catch(() => { if (alive) bad = true; });
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel?.(); } else if (e.key === 'Enter' && ready && !busy) use(); };
    window.addEventListener('keydown', key, true);
    return () => { alive = false; window.removeEventListener('keydown', key, true); URL.revokeObjectURL(obj); bmp?.close?.(); };
  });

  // 指针：一根拖动，两根捏合
  const pts = new Map();
  let pinch = null;
  function local(e, el) { const r = el.getBoundingClientRect(); return [(e.clientX - r.left) * (view / r.width), (e.clientY - r.top) * (view / r.height)]; }
  function down(e) {
    if (!ready) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, local(e, e.currentTarget));
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, s: scale };
    }
  }
  function move(e) {
    if (!pts.has(e.pointerId)) return;
    const p = local(e, e.currentTarget), prev = pts.get(e.pointerId);
    pts.set(e.pointerId, p);
    if (pts.size === 1) { x += p[0] - prev[0]; y += p[1] - prev[1]; clamp(); return; }
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      zoomAt(pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    }
  }
  function up(e) { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; }
  function wheel(e) {
    if (!ready) return;
    e.preventDefault();
    const [cx, cy] = local(e, e.currentTarget);
    zoomAt(scale * Math.exp(-e.deltaY * 0.0015), cx, cy);
  }
  function use() {
    if (!ready || busy) return;
    onDone?.(renderAvatar(bmp, view, { scale, x, y }));
  }
  function portal(node) { document.body.appendChild(node); return { destroy() { node.remove(); } }; }
</script>

<div class="acrop" class:dark use:portal>
  <button class="dim" type="button" aria-label={t('取消')} onclick={() => onCancel?.()}></button>
  <div class="card" role="dialog" aria-modal="true" aria-label={t('调整头像')}>
    <h3>{t('调整头像')}</h3>
    <div class="stage" role="application" aria-label={t('拖动调整位置，滚轮或双指缩放')} style:--v="{view}px" class:ready
         onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onwheel={wheel}>
      {#if url && !bad}
        <img src={url} alt="" draggable="false" style:width="{nat.w * scale}px" style:height="{nat.h * scale}px" style:transform="translate({x}px, {y}px)" />
      {/if}
      <span class="mask" aria-hidden="true"></span>
      {#if bad}<p class="msg">{t('无法打开此图片')}</p>{:else if !ready}<span class="spin" aria-hidden="true"></span>{/if}
    </div>
    <div class="zoom">
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4l3 3M5 7h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
      <input type="range" min="0" max="1" step="0.001" value={zoomT} disabled={!ready} aria-label={t('缩放')}
             oninput={(e) => zoomAt(minScale * Math.pow(5, +e.currentTarget.value))} />
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4l3 3M5 7h4M7 5v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
    </div>
    {#if error}<p class="err">{error}</p>{/if}
    <div class="acts">
      <button class="b ghost" type="button" onclick={() => onCancel?.()}>{t('取消')}</button>
      <button class="b pri" type="button" disabled={!ready || busy} onclick={use}>{busy ? t('保存中…') : t('使用')}</button>
    </div>
  </div>
</div>

<style>
  .acrop {
    position: fixed; inset: 0; z-index: 900; display: flex; align-items: center; justify-content: center; padding: 16px;
    --bg: #ffffff; --ink: #1d1b18; --ink2: rgba(29, 27, 24, .6); --line: rgba(29, 27, 24, .16); --ctl: rgba(29, 27, 24, .12);
    --accent: #1d1b18; --accent-ink: #f6f3ec; --crit: #c4473b; --dimc: rgba(24, 21, 17, .32);
    font-family: var(--font-brand-sans), system-ui, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  }
  .acrop.dark {
    --bg: #262420; --ink: #f1ece2; --ink2: rgba(241, 236, 226, .62); --line: rgba(241, 236, 226, .14); --ctl: rgba(241, 236, 226, .16);
    --accent: #ebe5d8; --accent-ink: #151412; --crit: #e2725f; --dimc: rgba(0, 0, 0, .55);
  }
  .dim { position: absolute; inset: 0; border: 0; padding: 0; background: var(--dimc); cursor: default; animation: ac-fade .16s ease both; }
  .card {
    position: relative; width: min(340px, 100%); padding: 20px 20px 16px; border-radius: 18px; background: var(--bg); color: var(--ink);
    box-shadow: 0 0 0 1px var(--line), 0 24px 60px rgba(0, 0, 0, .35); animation: ac-in .22s cubic-bezier(.05, .7, .1, 1) both;
    display: flex; flex-direction: column; align-items: center;
  }
  h3 { align-self: stretch; margin: 0 0 14px; font-size: 15px; font-weight: 600; }
  .stage {
    position: relative; width: var(--v); height: var(--v); overflow: hidden; border-radius: 12px; background: #000;
    touch-action: none; user-select: none; cursor: grab;
  }
  .stage:active { cursor: grabbing; }
  img { position: absolute; left: 0; top: 0; max-width: none; transform-origin: 0 0; pointer-events: none; opacity: 0; }
  .ready img { opacity: 1; }
  /* 圆形取景：圆外压暗，圆周一圈细线 */
  .mask { position: absolute; inset: 0; border-radius: 50%; box-shadow: 0 0 0 999px rgba(0, 0, 0, .52), inset 0 0 0 1px rgba(255, 255, 255, .55); pointer-events: none; }
  .spin { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; margin: -9px; border-radius: 50%; border: 2px solid rgba(255, 255, 255, .25); border-top-color: #fff; animation: ac-rot .8s linear infinite; }
  .msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; margin: 0; color: #fff; font-size: 13px; }
  .zoom { display: flex; align-items: center; gap: 10px; width: 100%; max-width: 280px; margin-top: 14px; color: var(--ink2); }
  .zoom svg { width: 16px; height: 16px; flex: none; }
  .zoom input { flex: 1; accent-color: var(--accent); }
  .err { align-self: stretch; margin: 10px 0 0; font-size: 12px; color: var(--crit); }
  .acts { align-self: stretch; display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  .b { height: 32px; padding: 0 16px; border: 0; border-radius: 9px; font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; transition: background .11s ease, transform .11s ease; }
  .b:active:not(:disabled) { transform: scale(.97); }
  .b:disabled { opacity: .45; cursor: default; }
  .ghost { background: transparent; color: var(--ink2); }
  .ghost:hover { background: var(--ctl); color: var(--ink); }
  .pri { background: var(--accent); color: var(--accent-ink); font-weight: 600; }
  @keyframes ac-fade { from { opacity: 0; } }
  @keyframes ac-in { from { opacity: 0; transform: translateY(6px) scale(.985); } }
  @keyframes ac-rot { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .dim, .card { animation: none; } }
</style>
