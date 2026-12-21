<script>
  // lib/toast.svelte.js 的液态玻璃渲染层：底部居中一枚 42px 满圆角液态玻璃药丸，与 NoticeBanner 同源材质
  // （暗色墨玻璃 / 亮色水润通透 + Figma GLASS 实时 DOM 折射 + 2D 亚像素抗锯齿动态边光）。
  // 层级 340：高于统一查看器（300）和聊天灯箱（320）。
  // 连续触发不同提示时不销毁重弹：同一团液态玻璃以弹簧原地伸缩宽度（滤镜宽锁定 max(旧宽, 目标宽) 零重建零越界）；
  // 后台标签页 rAF 挂起时靠 document.hidden 与超时兜底自动卸载，不留残影。
  import './ios27/ink.css';
  import './collab/tokens.css';
  import { untrack, tick, onDestroy } from 'svelte';
  import { toast, runToastAction, dismissToast, pauseToast } from '../lib/toast.svelte.js';
  import { createDrive, clamp } from '../lib/palette/drive.js';
  import { NOTICE_GLASS, glassRefract, inkOverlayCss, createFixedRimPainter } from '../lib/liquid/noticeGlass.js';
  import { t, tr } from '../lib/i18n.js';

  const PILL_H = 42;
  const MAX_W = 420;

  const readDark = () => typeof document === 'undefined' || document.documentElement.dataset.theme !== 'light';
  let dark = $state(readDark());
  $effect(() => {
    let mo = null;
    try {
      mo = new MutationObserver(() => { dark = readDark(); });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch {}
    return () => { mo?.disconnect(); };
  });

  const inkBg = $derived(inkOverlayCss(dark, NOTICE_GLASS.preset, NOTICE_GLASS.inkStrength));
  let filterW = $state(160);

  let shown = $state({ text: '', kind: 'ok', action: false, seq: 0 });
  let mounted = $state(false);
  let closing = $state(false);
  let leaveGuard = 0;

  let pillEl = $state(null);
  let shadowEl = $state(null);
  let refractEl = $state(null);
  let inkEl = $state(null);
  let rimCanvas = $state(null);
  let innerEl = $state(null);
  let probeEl = $state(null);
  let iconPathEl = $state(null);
  let askBtnEl = $state(null);
  let rimPainter = null;

  const drive = createDrive(render);
  const sY = drive.spring(16, 300, 0.84, 0.1);
  const sScale = drive.spring(0.90, 300, 0.84, 0.001);
  const sAlpha = drive.spring(0, 380, 0.96, 0.003);
  const sW = drive.spring(140, 320, 0.84, 0.2);
  const sPulse = drive.spring(0, 420, 0.72, 0.002);
  const sSwap = drive.spring(1, 360, 0.96, 0.003);
  const sIcon = drive.spring(0, 220, 0.88, 0.003);
  const sBtnPr = drive.spring(0, 560, 0.9, 0.002);

  let dragPid = null, dragSy = 0, dragDy = 0, dragging = false;

  function measureTargetW() {
    if (!probeEl) return 150;
    const cap = typeof window !== 'undefined' ? Math.min(MAX_W, Math.round(window.innerWidth * 0.9)) : MAX_W;
    // 用 getBoundingClientRect().width 取亚像素真宽再补 2px 裕量：offsetWidth 四舍五入掉零点几像素就会让 .lt-txt 误出省略号
    const rawW = Math.ceil(probeEl.getBoundingClientRect().width) + 2;
    return Math.min(cap, Math.max(96, rawW));
  }

  function finishClose() {
    clearTimeout(leaveGuard); leaveGuard = 0;
    mounted = false;
    closing = false;
    pauseToast(false);
    shown = { text: '', kind: 'ok', action: false, seq: shown.seq };
    drive.stop();
  }

  $effect(() => {
    const rawText = toast.text, kind = toast.kind || 'ok', action = !!toast.action, seq = toast.seq;
    const text = rawText ? tr(rawText) : '';
    untrack(() => {
      clearTimeout(leaveGuard); leaveGuard = 0;
      if (text) {
        const wasOpen = mounted && !closing;
        closing = false;
        const changed = text !== shown.text || kind !== shown.kind || action !== shown.action || seq !== shown.seq;
        shown = { text, kind, action, seq };
        mounted = true;

        tick().then(() => {
          const tw = measureTargetW();
          sY.set(300, 0.84); sY.to = 0;
          sScale.set(300, 0.84); sScale.to = 1;
          sAlpha.set(380, 0.98); sAlpha.to = 1;
          if (!wasOpen) {
            filterW = tw;
            sW.snap(tw);
            sY.snap(16); sY.to = 0;
            sScale.snap(0.90); sScale.to = 1;
            sAlpha.snap(0); sAlpha.to = 1;
            sSwap.snap(0.25); sSwap.to = 1;
            sIcon.snap(0); sIcon.to = 1;
          } else if (changed) {
            filterW = Math.max(Math.ceil(sW.x), tw);
            sW.set(320, 0.84); sW.to = tw;
            sPulse.v = 1.6; sPulse.to = 0;
            sSwap.snap(0); sSwap.to = 1;
            sIcon.snap(0); sIcon.to = 1;
          }
          drive.flush();
          drive.wake(2);
        });
      } else if (mounted && !closing) {
        if (typeof document !== 'undefined' && document.hidden) { finishClose(); return; }
        closing = true;
        sY.set(420, 0.98); sY.to = 10;
        sScale.set(420, 0.98); sScale.to = 0.93;
        sAlpha.set(480, 1); sAlpha.to = 0;
        leaveGuard = setTimeout(finishClose, 650);
        drive.wake(2);
      }
    });
  });

  $effect(() => {
    void dark;
    untrack(() => { if (mounted) drive.flush(); });
  });

  function onDown(e) {
    if (e.target instanceof Element && e.target.closest('.lt-ask')) return;
    dragPid = e.pointerId; dragSy = e.clientY; dragDy = 0; dragging = false;
    pauseToast(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }
  function onMove(e) {
    if (e.pointerId !== dragPid) return;
    const d = e.clientY - dragSy;
    if (!dragging && Math.abs(d) > 5) dragging = true;
    if (!dragging) return;
    dragDy = d > 0 ? d : d * 0.28;
    sY.snap(dragDy);
    if (d > 0) sAlpha.snap(clamp(1 - d / 56, 0.2, 1));
    drive.wake(1);
  }
  function onUp(e) {
    if (e.pointerId !== dragPid) return;
    dragPid = null;
    pauseToast(false);
    if (!dragging) return;
    dragging = false;
    if (dragDy > 22) {
      dismissToast();
    } else {
      sY.to = 0; sAlpha.to = 1;
      drive.wake(2);
    }
    dragDy = 0;
  }

  function render() {
    if (!mounted || !pillEl) return;
    const a = clamp(sAlpha.x, 0, 1);
    const w = Math.max(88, sW.x);
    const sc = sScale.x * (1 + clamp(sPulse.x, -0.04, 0.06) * 0.35);

    pillEl.style.width = `${w.toFixed(2)}px`;
    pillEl.style.transform = `translate3d(-50%, ${sY.x.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;

    if (shadowEl) shadowEl.style.opacity = a.toFixed(3);
    if (refractEl) refractEl.style.opacity = a.toFixed(3);
    if (inkEl) inkEl.style.opacity = a.toFixed(3);
    if (rimCanvas) rimCanvas.style.opacity = a.toFixed(3);
    if (innerEl) {
      const sw = clamp(sSwap.x, 0, 1);
      innerEl.style.opacity = (a * sw).toFixed(3);
      innerEl.style.transform = sw < 0.995 ? `translate3d(0, ${((1 - sw) * 4).toFixed(2)}px, 0)` : '';
    }
    if (iconPathEl) {
      const ip = clamp(sIcon.x, 0, 1) * 100;
      iconPathEl.setAttribute('stroke-dasharray', `${ip.toFixed(1)} ${(100 - ip).toFixed(1)}`);
    }
    if (askBtnEl) {
      const bsc = 1 - clamp(sBtnPr.x, 0, 1) * 0.06;
      askBtnEl.style.transform = bsc < 0.999 ? `scale(${bsc.toFixed(4)})` : '';
    }
    if (rimPainter) {
      const vel = Math.hypot(sW.v * 0.5, sY.v);
      const gk = clamp(vel / 720, 0, 1);
      const turn = ((sW.v >= 0 ? 1 : -1) * gk * 14 * Math.PI) / 180;
      const gain = 1 + gk * 0.34;
      rimPainter.draw({ w, h: PILL_H, r: PILL_H / 2, dark, turn, gain });
    }

    if (closing && a < 0.015 && sAlpha.idle) finishClose();
  }

  function bindRim(canvas) {
    rimCanvas = canvas;
    rimPainter = createFixedRimPainter(canvas, MAX_W + 4, PILL_H + 4);
    drive.flush();
    return { destroy() { rimPainter = null; rimCanvas = null; } };
  }

  onDestroy(() => {
    clearTimeout(leaveGuard);
    pauseToast(false);
    drive.stop();
  });
</script>

<!-- 离屏自然宽度探针：测量目标胶囊宽度 -->
<div class="lt-probe" aria-hidden="true" bind:this={probeEl}>
  <span class="lt-ico-ph"></span>
  <span class="lt-txt">{shown.text}</span>
  {#if shown.action}<span class="lt-ask-ph">{t('询问 Claude')}</span>{/if}
</div>

{#if mounted}
  <div class="lt-wrap i27ink collab-ink" class:dark role="status" aria-live="polite">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="lt-pill" bind:this={pillEl}
      onmouseenter={() => pauseToast(true)} onmouseleave={() => { if (dragPid == null) pauseToast(false); }}
      onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp}>
      <div class="lt-shadow" bind:this={shadowEl} aria-hidden="true"></div>
      <div class="lt-shell">
        <div class="lt-refract" bind:this={refractEl}
          use:glassRefract={{ w: filterW, h: PILL_H, r: PILL_H / 2, dark, frost: NOTICE_GLASS.frost * 0.85, refraction: NOTICE_GLASS.refraction, dispersion: NOTICE_GLASS.dispersion }}></div>
        <div class="lt-ink" bind:this={inkEl} style:background={inkBg}></div>
        <canvas class="lt-rim" use:bindRim aria-hidden="true"></canvas>

        <div class="lt-inner" bind:this={innerEl}>
          <span class="lt-ico" class:err={shown.kind === 'err'} aria-hidden="true">
            {#if shown.kind === 'err'}
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="9" cy="9" r="6.8" opacity=".28" />
                <path bind:this={iconPathEl} pathLength="100" d="M9 5.4v4.3M9 12.6h.01" />
              </svg>
            {:else}
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="9" cy="9" r="6.8" opacity=".24" />
                <path bind:this={iconPathEl} pathLength="100" d="M5.7 9.2 8 11.5l4.4-4.7" />
              </svg>
            {/if}
          </span>
          <span class="lt-txt">{shown.text}</span>
          {#if shown.action && !closing}
            <button type="button" class="lt-ask" bind:this={askBtnEl}
              onpointerdown={() => { sBtnPr.to = 1; drive.wake(1); }}
              onpointerup={() => { sBtnPr.to = 0; drive.wake(1); }}
              onpointerleave={() => { sBtnPr.to = 0; drive.wake(1); }}
              onclick={runToastAction}>{t('询问 Claude')}</button>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .lt-probe {
    position: fixed; left: -9999px; top: -9999px; visibility: hidden; pointer-events: none;
    height: 42px; padding: 0 15px 0 13px; box-sizing: border-box;
    display: inline-flex; align-items: center; gap: 8px;
    font-family: var(--sans, system-ui, sans-serif); font-size: 13.5px; line-height: 18px; white-space: nowrap;
  }
  .lt-ico-ph { width: 16px; height: 16px; flex: none; }
  .lt-ask-ph {
    flex: none; margin-left: 2px; height: 26px; padding: 0 11px; border-radius: 13px;
    font-size: 12px; font-weight: 600; display: inline-flex; align-items: center;
  }

  .lt-wrap {
    position: fixed; left: 0; right: 0; bottom: calc(var(--sab, 0px) + 96px);
    z-index: 340; pointer-events: none;
    user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  }

  .lt-pill {
    position: absolute; left: 50%; bottom: 0; height: 42px;
    transform-origin: 50% 100%;
    pointer-events: auto; touch-action: none;
    -webkit-app-region: no-drag; app-region: no-drag;
  }
  .lt-shadow {
    position: absolute; inset: 0; border-radius: 21px; pointer-events: none; opacity: 0;
    box-shadow: 0 12px 32px rgba(0, 0, 0, .38), 0 2px 8px rgba(0, 0, 0, .24);
  }
  .lt-wrap:not(.dark) .lt-shadow {
    box-shadow: 0 10px 26px rgba(24, 21, 17, .13), 0 2px 6px rgba(24, 21, 17, .06), 0 0 0 .5px rgba(29, 27, 24, .08);
  }

  .lt-shell {
    position: relative; width: 100%; height: 100%; border-radius: 21px; overflow: hidden;
    color: var(--i-label);
  }
  .lt-refract, .lt-ink, .lt-rim {
    position: absolute; inset: 0; border-radius: inherit; pointer-events: none; opacity: 0;
  }
  .lt-refract { z-index: 0; }
  .lt-ink { z-index: 1; }
  .lt-rim { z-index: 3; }

  .lt-inner {
    position: relative; z-index: 2; height: 100%; width: 100%; box-sizing: border-box;
    padding: 0 15px 0 13px; opacity: 0;
    display: flex; align-items: center; gap: 8px;
    font-size: 13.5px; line-height: 18px; white-space: nowrap;
  }
  .lt-ico { flex: none; width: 16px; height: 16px; display: grid; place-items: center; color: var(--i-label); opacity: .88; }
  .lt-ico.err { color: var(--c-err-ink); opacity: 1; }
  .lt-txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--i-label); font-weight: 500; letter-spacing: -.1px; }

  .lt-ask {
    flex: none; margin-left: 2px; height: 26px; padding: 0 11px; border: 0; border-radius: 13px;
    background: var(--i-fill2); color: var(--i-label);
    font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .lt-ask:hover { background: var(--i-fill1, rgba(255, 255, 255, .2)); }
</style>
