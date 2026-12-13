<script>
  // 工作空间选择器（手机端）单行液态玻璃融球底栏：
  // 沿用 MorphMenu.svelte 同源 GlassMenu + neighbors 耦合水滴物理与 Kyant 速度体积守恒拉伸：
  //   · 点右下 ＋：沿 back-out J 曲线圆润膨出菜单，触及中间「选择工作空间」瞬间吞吸揉圆并稀释溶色；
  //     左侧搜索钮保持独立且留在遮罩之上，可直接点按无缝接力切去搜索；支持按住滑选 + LiquidStretch。
  //   · 点左下搜索：搜索液滴向右涌出吞并中间选择囊融成搜索栏；右侧 ＋ 先微缩蓄力再弹性拉宽为「取消」
  //     （wg-o ↔ wg-cap 双烘焙贴图交叉）。静止落定即隐藏 MorphGlass（0 CPU）。
  import { onMount, tick, untrack } from 'svelte';
  import {
    Spring,
    flutterSpring,
    durSpring,
    clamp,
    lerp,
    linearToEaseOut,
    easeInExpo,
    flutterEaseOut,
    reduceMotion,
  } from '../../../lib/liquid/core.js';
  import { isEn, t } from '../../../lib/i18n.js';
  import { compactPath } from '../../../lib/files/pickerRecents.js';
  import { ln } from './panelLook.js';
  import { swapText } from './panelFx.js';
  import { glassBtn } from './panelGlass.js';
  import { LiquidMorphRenderer, rrSdf } from './pickerMetaball.js';

  let {
    dark = true,
    active = true,           // false = 让位给多选动作栏 / 拖拽落点坞
    searching = false,
    addOpen = false,
    draft = '',
    curTitle = '',
    curAbs = '',
    shortVerb = '',
    ctaDisabled = false,
    addItems = [],           // [{ label, detail, icon, emph, sep, disabled, onclick }]
    onOpenSearch,
    onCloseSearch,
    onSearchInput,
    onClearSearch,
    onPickCurrent,
    onToggleAdd,
    onCloseAdd,
    onMorphActive = null,
    exposeFocus = null,
  } = $props();

  const ORB = 48;
  const CTA_H = 50;
  const GAP = 9;
  const CANCEL_W = isEn() ? 78 : 72;
  const BAR_H = 54;
  const CY = BAR_H / 2;
  const MENU_R = 32;
  const PAD = 34;

  const effTitle = $derived(curTitle || t('工作空间'));
  const ctaLabel = $derived(shortVerb ? `${shortVerb}「${effTitle}」` : t('选择「{name}」', { name: effTitle }));
  const searchPh = $derived(t('在「{name}」中搜索', { name: effTitle }));

  let hostEl = $state();
  let glassEl = $state();
  let shadowEl = $state();
  let rimCanvas = $state();
  let searchInputEl = $state();
  let panelMeasureEl = $state();
  let hostW = $state(365);
  let panelH = $state(246);

  // 高频 DOM 引用（逐帧直写 style，避免触发 Svelte 模板重排）
  let scrimEl = $state();
  let searchRestBg = $state();
  let ctaRestBg = $state();
  let searchBarRestBg = $state();
  let searchIconEl = $state();
  let searchFieldEl = $state();
  let ctaTxEl = $state();
  let addBtnEl = $state();
  let addBgO = $state();
  let addBgCap = $state();
  let plusIconEl = $state();
  let cancelTxEl = $state();
  let panelClipEl = $state();
  let panelBodyEl = $state();
  let rowEls = $state([]);
  let selRow = $state(-1);

  const addSt = {
    shown: false,
    closing: false,
    handedOff: false,
    v: flutterSpring(0, 120, 16),
    dropMode: 'rest', // 'rest' | 'fused'
    dropS: new Spring(1, 0.62, 300),
    iscale: durSpring(1, 0.3, 0),
    stX: durSpring(0, 0.15, 0.15),
    stY: durSpring(0, 0.15, 0.15),
    dragging: false,
  };

  const seaSt = {
    shown: false,
    closing: false,
    handedOff: false,
    v: flutterSpring(0, 148, 16.5),
    dropMode: 'rest', // 'rest' | 'fused'
    dropS: new Spring(1, 0.60, 310),
    cancel: flutterSpring(0, 210, 19.5),
    cancelDelay: 0,
  };

  let relayToSearch = false;
  let renderer = null;
  let rafId = 0;
  let lastTs = 0;
  let lastMorphFlag = false;
  let clipKey = '';
  let clipX = 0;
  let clipY = 0;

  const smoothstep = (e0, e1, x) => {
    const u = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return u * u * (3 - 2 * u);
  };

  // 与全站 lib/liquid/core.js 一致的调试时间倍率（__lqTimeScale < 1 表示慢放）
  const timeScale = () => {
    const s = globalThis.__lqTimeScale;
    return typeof s === 'number' && s > 0 && Number.isFinite(s) ? s : 1;
  };

  function getGeo() {
    const W = Math.max(240, hostW);
    const ctaX0 = ORB + GAP;
    const ctaW0 = Math.max(80, W - ORB * 2 - GAP * 2);
    const ctaY0 = CY - CTA_H / 2;
    const mergedW = Math.max(120, W - CANCEL_W - GAP);
    const menuW = Math.min(268, Math.max(216, W - ORB - GAP - 18));
    const menuH = Math.max(112, Math.min(390, panelH));
    const baseBot = CY + ORB / 2;
    return { W, ctaX0, ctaW0, ctaY0, mergedW, menuW, menuH, baseBot };
  }

  function gapToBox(body, h) {
    const cx = h.x + h.w * 0.5;
    const cy = h.y + h.h * 0.5;
    const d = rrSdf(cx, cy, body.x, body.y, body.w, body.h, body.r);
    let gx = rrSdf(cx + 0.5, cy, body.x, body.y, body.w, body.h, body.r)
           - rrSdf(cx - 0.5, cy, body.x, body.y, body.w, body.h, body.r);
    let gy = rrSdf(cx, cy + 0.5, body.x, body.y, body.w, body.h, body.r)
           - rrSdf(cx, cy - 0.5, body.x, body.y, body.w, body.h, body.r);
    const gl = Math.hypot(gx, gy) || 1;
    gx /= gl; gy /= gl;
    const r = h.h * 0.5;
    const sup = (h.w * 0.5 - r) * Math.abs(gx) + (h.h * 0.5 - r) * Math.abs(gy) + r;
    return { gap: d - sup, sup };
  }

  function computeAddBody(raw, closing, G) {
    const c = clamp(raw, 0, 1);
    const und = raw < 0 ? raw : 0;
    const trigX = G.W - ORB;
    const trigY = CY - ORB / 2;
    const fx = G.W - G.menuW;
    const fy = G.baseBot - G.menuH;
    const fdx = (fx + G.menuW / 2) - (trigX + ORB / 2);
    const fdy = (fy + G.menuH / 2) - (trigY + ORB / 2);

    const adaptive = Math.abs(fdy) > 100;
    const amp = adaptive ? clamp((2.5 * 100) / Math.abs(fdy), 0.7, 2.5) : 2.5;
    const backOut = (u0) => { const u = u0 - 1; return u * u * ((amp + 1) * u + amp) + 1; };
    const pathT = closing ? c + und : backOut(c) + und;
    const sizeT = (closing ? Math.pow(c, 1.4) : linearToEaseOut(c)) + und;

    const bW = sizeT < 0 ? Math.max(1, ORB * (1 + sizeT * 0.25)) : Math.max(1, lerp(ORB, G.menuW, sizeT));
    const bH = sizeT < 0 ? Math.max(1, ORB * (1 + sizeT * 0.25)) : Math.max(1, lerp(ORB, G.menuH, sizeT));
    const maxR = Math.min(bW, bH) / 2;
    const R = closing ? maxR : lerp(maxR, MENU_R, easeInExpo(clamp(sizeT, 0, 1)));

    let dx, dy;
    if (closing) {
      dx = fdx * pathT;
      dy = fdy * pathT;
    } else {
      dx = fdx * sizeT + clamp(fdx * (pathT - sizeT), -8, 8);
      dy = fdy * sizeT + clamp(fdy * (pathT - sizeT), -8, 8);
    }
    const bL = trigX + ORB / 2 + dx - bW / 2;
    const bT = trigY + ORB / 2 + dy - bH / 2;

    let pushFactor = 1;
    if (adaptive) {
      const mg = Math.hypot(fdx, fdy);
      pushFactor = mg > 0 ? clamp(80 / mg, 0, 1) : 1;
    }
    const pushDx = raw < 0 ? fdx * raw * pushFactor : 0;
    const pushDy = raw < 0 ? fdy * raw * pushFactor : 0;
    const aS = closing ? clamp(1 - (c - 0.45) / 0.4, 0, 1) : clamp(1 - c / 0.4, 0, 1);
    const kGhost = closing
      ? clamp(flutterEaseOut(clamp(1 - c / 0.6, 0, 1)) * 28, 0, 28)
      : clamp(Math.abs(pathT - sizeT) * 150, 0, 28);

    return {
      c, und, pathT, sizeT, fdx, fdy, trigX, trigY,
      body: { x: bL, y: bT, w: bW, h: bH, r: R },
      aS, pushDx, pushDy, kGhost,
    };
  }

  function computeSearchBody(raw, vel, closing, G) {
    const c = clamp(raw, 0, 1);
    const und = raw < 0 ? raw : 0;
    const sizeT = (closing ? Math.pow(c, 1.32) : linearToEaseOut(c)) + und;
    const over = Math.max(0, raw - 1);
    const speedSquash = clamp(Math.abs(vel) * 0.015, 0, 0.085);
    const bH = sizeT < 0
      ? clamp(ORB * (1 - sizeT * 0.22), 44, 53)
      : clamp(ORB * (1 - speedSquash) + over * 4.5, 43.2, 51);
    const bW = sizeT < 0
      ? Math.max(36, ORB * (1 + sizeT * 0.30))
      : Math.max(ORB * 0.88, lerp(ORB, G.mergedW, sizeT) + over * 10);
    const bL = und < 0 ? und * 9 : 0;
    const bT = CY - bH / 2;
    const aS = closing ? clamp(1 - (c - 0.48) / 0.38, 0, 1) : clamp(1 - c / 0.34, 0, 1);
    const kGhost = clamp(Math.abs(vel) * 5.5, 0, 20) * (aS > 0.02 ? 1 : 0);
    return {
      c, und, sizeT, over,
      body: { x: bL, y: bT, w: bW, h: bH, r: bH / 2 },
      aS, kGhost,
    };
  }

  function updateAddDropState(st, bodyOn, body, G) {
    const h = { x: G.ctaX0, y: G.ctaY0, w: G.ctaW0, h: CTA_H };
    const g0 = bodyOn ? gapToBox(body, h) : { gap: Infinity, sup: 1 };
    if (st.dropMode === 'rest') {
      if (!st.closing && bodyOn && g0.gap < 5) {
        st.dropMode = 'fused';
        st.dropS.t = 0;
      }
    } else if (st.closing || !bodyOn) {
      if (st.dropS.t === 0 && g0.gap > -0.44 * g0.sup) st.dropS.t = 1;
      if (st.dropS.t === 1 && st.dropS.x > 0.96 && g0.gap > 2.5) st.dropMode = 'rest';
    }
  }

  function updateSearchDropState(st, bodyOn, body, G) {
    const rightEdge = body.x + body.w;
    if (st.dropMode === 'rest') {
      if (!st.closing && bodyOn && rightEdge >= G.ctaX0 - 4) {
        st.dropMode = 'fused';
        st.dropS.t = 0;
      }
    } else if (st.closing || !bodyOn) {
      if (st.dropS.t === 0 && (!bodyOn || rightEdge < G.ctaX0 + G.ctaW0 * 0.56)) {
        st.dropS.t = 1;
      }
      if (st.dropS.t === 1 && st.dropS.x > 0.96 && (!bodyOn || rightEdge < G.ctaX0 - 2)) {
        st.dropMode = 'rest';
      }
    }
  }

  function measurePanel() {
    if (!panelMeasureEl) return;
    const h = Math.max(104, Math.min(390, panelMeasureEl.scrollHeight));
    if (Math.abs(h - panelH) > 1) {
      panelH = h;
      if (addSt.shown) schedule();
    }
  }

  function emitMorph(on) {
    if (on === lastMorphFlag) return;
    lastMorphFlag = on;
    onMorphActive?.(on);
  }

  function setAddButtonVisual(widthPx, scaleY = 1, extraTf = '') {
    if (!addBtnEl) return;
    addBtnEl.style.width = widthPx.toFixed(2) + 'px';
    const syTf = Math.abs(scaleY - 1) > 0.002 ? `scaleY(${scaleY.toFixed(4)})` : '';
    addBtnEl.style.transform = [extraTf, syTf].filter(Boolean).join(' ');
    const capT = smoothstep(49, 61, widthPx);
    if (addBgO) addBgO.style.opacity = (1 - capT).toFixed(3);
    if (addBgCap) addBgCap.style.opacity = capT.toFixed(3);
  }

  function applyRestingIdle() {
    renderer?.hide();
    emitMorph(false);
    clipKey = '';

    if (searchRestBg) { searchRestBg.style.opacity = '1'; searchRestBg.style.transform = ''; searchRestBg.style.pointerEvents = 'auto'; }
    if (searchIconEl) { searchIconEl.style.opacity = '1'; searchIconEl.style.transform = ''; }
    if (ctaRestBg) { ctaRestBg.style.opacity = ctaDisabled ? '0.45' : '1'; ctaRestBg.style.transform = ''; ctaRestBg.style.pointerEvents = ctaDisabled ? 'none' : 'auto'; }
    if (ctaTxEl) { ctaTxEl.style.opacity = ctaDisabled ? '0.55' : '1'; ctaTxEl.style.transform = ''; }
    if (searchBarRestBg) { searchBarRestBg.style.opacity = '0'; searchBarRestBg.style.pointerEvents = 'none'; }
    if (searchFieldEl) { searchFieldEl.style.opacity = '0'; searchFieldEl.style.transform = 'translateX(-10px)'; searchFieldEl.style.pointerEvents = 'none'; }
    if (addBtnEl) { addBtnEl.style.opacity = '1'; addBtnEl.style.pointerEvents = 'auto'; }
    setAddButtonVisual(ORB, 1, '');
    if (plusIconEl) { plusIconEl.style.opacity = '1'; plusIconEl.style.transform = ''; }
    if (cancelTxEl) { cancelTxEl.style.opacity = '0'; cancelTxEl.style.transform = 'scale(.72)'; }
    if (panelClipEl) { panelClipEl.style.visibility = 'hidden'; panelClipEl.style.pointerEvents = 'none'; }
    if (panelBodyEl) { panelBodyEl.style.visibility = 'hidden'; panelBodyEl.style.opacity = '0'; }
    if (scrimEl) { scrimEl.style.opacity = '0'; scrimEl.style.pointerEvents = 'none'; }
  }

  function applyRestingSearch() {
    const G = getGeo();
    renderer?.hide();
    emitMorph(false);
    if (searchRestBg) { searchRestBg.style.opacity = '0'; searchRestBg.style.pointerEvents = 'none'; searchRestBg.style.transform = ''; }
    if (ctaRestBg) { ctaRestBg.style.opacity = '0'; ctaRestBg.style.pointerEvents = 'none'; ctaRestBg.style.transform = ''; }
    if (ctaTxEl) { ctaTxEl.style.opacity = '0'; ctaTxEl.style.transform = ''; }
    if (searchBarRestBg) { searchBarRestBg.style.opacity = '1'; searchBarRestBg.style.width = G.mergedW + 'px'; searchBarRestBg.style.pointerEvents = 'auto'; }
    if (searchIconEl) { searchIconEl.style.opacity = '0.74'; searchIconEl.style.transform = 'translateX(1px)'; }
    if (searchFieldEl) { searchFieldEl.style.opacity = '1'; searchFieldEl.style.transform = 'none'; searchFieldEl.style.pointerEvents = 'auto'; }
    if (addBtnEl) { addBtnEl.style.opacity = '1'; addBtnEl.style.pointerEvents = 'auto'; }
    setAddButtonVisual(CANCEL_W, 1, '');
    if (plusIconEl) { plusIconEl.style.opacity = '0'; plusIconEl.style.transform = 'rotate(45deg) scale(.42)'; }
    if (cancelTxEl) { cancelTxEl.style.opacity = '1'; cancelTxEl.style.transform = 'none'; }
    if (panelClipEl) { panelClipEl.style.visibility = 'hidden'; panelClipEl.style.pointerEvents = 'none'; }
    if (panelBodyEl) { panelBodyEl.style.visibility = 'hidden'; panelBodyEl.style.opacity = '0'; }
    if (scrimEl) { scrimEl.style.opacity = '0'; scrimEl.style.pointerEvents = 'none'; }
  }

  function renderAddState(snap) {
    const G = getGeo();
    const { raw, closing, handedOff, dropMode, dropX, dropT } = snap;
    const g = computeAddBody(raw, closing, G);
    const { c, fdx, fdy, trigX, trigY, body, aS, pushDx, pushDy, kGhost } = g;
    const bodyOn = !handedOff;
    const isSettledOpen = !closing && raw === 1 && dropMode === 'fused' && Math.abs(dropX) < 0.002
      && !addSt.dragging && addSt.iscale.idle && addSt.stX.idle && addSt.stY.idle;

    emitMorph(true);

    // 左侧搜索钮始终独立静止、位于遮罩之上，可直接点按无缝接力切搜索
    if (searchRestBg) { searchRestBg.style.opacity = '1'; searchRestBg.style.transform = ''; searchRestBg.style.pointerEvents = 'auto'; }
    if (searchIconEl) { searchIconEl.style.opacity = '1'; searchIconEl.style.transform = ''; }
    if (searchBarRestBg) { searchBarRestBg.style.opacity = '0'; searchBarRestBg.style.pointerEvents = 'none'; }
    if (searchFieldEl) { searchFieldEl.style.opacity = '0'; searchFieldEl.style.pointerEvents = 'none'; }
    if (cancelTxEl) { cancelTxEl.style.opacity = '0'; }

    if (scrimEl) {
      const dm = clamp(g.sizeT, 0, 1) * (dark ? 0.36 : 0.16);
      scrimEl.style.opacity = dm.toFixed(3);
      scrimEl.style.pointerEvents = !closing && c > 0.15 ? 'auto' : 'none';
    }

    const ax = trigX + ORB / 2 + pushDx;
    const ay = trigY + ORB / 2 + pushDy;
    const ah = (ORB / 2) * aS;
    const ghost = bodyOn && aS > 0.01 ? { x: ax - ah, y: ay - ah, w: ah * 2, h: ah * 2, r: ah } : null;

    const hcx = G.ctaX0 + G.ctaW0 / 2;
    const hcy = G.ctaY0 + CTA_H / 2;
    let drop = null;
    let pigment = null;

    if (dropMode === 'fused') {
      const sz = Math.max(0, dropX);
      let px = hcx;
      let py = hcy;
      if (bodyOn) {
        const ix = Math.min(28, body.w * 0.45);
        const iy = Math.min(28, body.h * 0.45);
        px = clamp(hcx, body.x + ix, body.x + body.w - ix);
        py = clamp(hcy, body.y + iy, body.y + body.h - iy);
      }
      const dcx = lerp(px, hcx, Math.pow(sz, 0.88));
      const dcy = lerp(py, hcy, sz);
      const dh = CTA_H * Math.pow(sz, 0.72);
      const dw = Math.max(dh * 0.92, G.ctaW0 * Math.pow(sz, 1.48));
      if (sz > 0.025) {
        drop = { x: dcx - dw / 2, y: dcy - dh / 2, w: dw, h: dh, r: Math.min(dw, dh) / 2 };
      }

      const sxDom = clamp(dw / G.ctaW0, 0.05, 1.2);
      const syDom = clamp(dh / CTA_H, 0.05, 1.2);
      const tfBg = `translate(${(dcx - hcx).toFixed(2)}px, ${(dcy - hcy).toFixed(2)}px) scale(${sxDom.toFixed(4)}, ${syDom.toFixed(4)})`;
      const txSc = clamp(0.45 + 0.55 * sz, 0.4, 1.15);
      const tfTx = `translate(${(dcx - hcx).toFixed(2)}px, ${(dcy - hcy).toFixed(2)}px) scale(${txSc.toFixed(4)})`;

      const bgAlpha = dropT === 0 ? clamp((sz - 0.90) / 0.10, 0, 1) : clamp((sz - 0.88) / 0.12, 0, 1);
      const txAlpha = dropT === 0 ? clamp((sz - 0.62) / 0.34, 0, 1) : clamp((sz - 0.60) / 0.36, 0, 1);

      if (ctaRestBg) {
        ctaRestBg.style.opacity = (bgAlpha * (ctaDisabled ? 0.45 : 1)).toFixed(3);
        ctaRestBg.style.transform = tfBg;
        ctaRestBg.style.pointerEvents = closing && !ctaDisabled ? 'auto' : 'none';
      }
      if (ctaTxEl) {
        ctaTxEl.style.opacity = (txAlpha * (ctaDisabled ? 0.55 : 1)).toFixed(3);
        ctaTxEl.style.transform = tfTx;
      }

      const pAlpha = dropT === 0
        ? smoothstep(0.16, 0.86, sz) * (1 - bgAlpha * 0.92) * 0.98
        : smoothstep(0.22, 0.84, sz) * (1 - bgAlpha * 0.92) * 0.98;
      if (drop && pAlpha > 0.01) {
        pigment = {
          alpha: pAlpha * (ctaDisabled ? 0.5 : 1),
          r: dark ? 235 : 29,
          g: dark ? 229 : 27,
          b: dark ? 216 : 24,
          spread: 11,
        };
      }
    } else {
      const sz = dropX;
      const bounceTf = Math.abs(sz - 1) > 0.001
        ? `scale(${sz.toFixed(4)}, ${(2 - sz * 0.999 > 0.85 ? (1 + (1 - sz) * 0.45) : 1).toFixed(4)})`
        : '';
      if (ctaRestBg) {
        ctaRestBg.style.opacity = ctaDisabled ? '0.45' : '1';
        ctaRestBg.style.transform = bounceTf;
        ctaRestBg.style.pointerEvents = ctaDisabled ? 'none' : 'auto';
      }
      if (ctaTxEl) {
        ctaTxEl.style.opacity = ctaDisabled ? '0.55' : '1';
        ctaTxEl.style.transform = bounceTf;
      }
    }

    const stx = addSt.stX.x;
    const sty = addSt.stY.x;
    const isc = addSt.iscale.x;
    const hasStretch = Math.abs(stx) > 0.01 || Math.abs(sty) > 0.01 || Math.abs(isc - 1) > 0.0005;
    let stretchTf = null;
    if (hasStretch) {
      const rx = Math.abs(stx) / Math.max(body.w, 1);
      const ry = Math.abs(sty) / Math.max(body.h, 1);
      const bx = 1 + rx;
      const by = 1 + ry;
      const corr = Math.sqrt((1 + Math.hypot(rx, ry) * 0.5) / (bx * by));
      const Sx = bx * corr * isc;
      const Sy = by * corr * isc;
      const Ox = body.x + body.w / 2;
      const Oy = body.y + body.h / 2;
      stretchTf = (ex, ey) =>
        `translate(${(Ox - ex + stx).toFixed(2)}px, ${(Oy - ey + sty).toFixed(2)}px) scale(${Sx.toFixed(5)}, ${Sy.toFixed(5)}) translate(${(ex - Ox).toFixed(2)}px, ${(ey - Oy).toFixed(2)}px)`;
    }

    const boxX = Math.floor(G.ctaX0 - PAD);
    const boxY = Math.floor(G.baseBot - G.menuH - PAD - 12);
    const boxW = Math.ceil(G.W - G.ctaX0 + PAD * 2);
    const boxH = Math.ceil(G.menuH + PAD * 2 + 18);

    const near = clamp((Math.min(body.w / G.menuW, body.h / G.menuH) - 0.82) / 0.18, 0, 1);
    const nearSmooth = near * near * (3 - 2 * near);
    const decorAlpha = bodyOn ? (1 - aS) * (1 - aS) * nearSmooth : 0;
    const rimAlpha = bodyOn ? 1 - decorAlpha * 0.92 : 1;
    const sClamped = clamp(g.sizeT, 0, 1);
    const shAlpha = bodyOn ? (closing ? Math.pow(sClamped, 2.8) * smoothstep(0.35, 0.78, c) : Math.pow(sClamped, 2.2)) : 0;
    const kDrop = drop && bodyOn ? 26 : 0;

    renderer?.render({
      box: [boxX, boxY, boxW, boxH],
      body: bodyOn ? body : null,
      ghost,
      kGhost,
      drop,
      kDrop,
      pigment,
      decorAlpha,
      rimAlpha,
      shadowAlpha: shAlpha,
      stretchTf,
      center: [body.x + body.w / 2, body.y + body.h / 2],
      dprScale: 1.05,
      skipRim: isSettledOpen,
    });

    if (panelClipEl && panelBodyEl) {
      const ck = [Math.round(body.x), Math.round(body.y), Math.round(body.w), Math.round(body.h), Math.round(body.r)];
      const kStr = ck.join();
      if (kStr !== clipKey) {
        clipKey = kStr;
        clipX = ck[0];
        clipY = ck[1];
        panelClipEl.style.left = ck[0] + 'px';
        panelClipEl.style.top = ck[1] + 'px';
        panelClipEl.style.width = ck[2] + 'px';
        panelClipEl.style.height = ck[3] + 'px';
        panelClipEl.style.borderRadius = ck[4] + 'px';
      }
      panelClipEl.style.transformOrigin = '0 0';
      panelClipEl.style.transform = stretchTf ? stretchTf(clipX, clipY) : '';
      panelClipEl.style.visibility = bodyOn ? 'visible' : 'hidden';
      panelClipEl.style.pointerEvents = bodyOn && !closing && raw > 0.78 ? 'auto' : 'none';

      const cx0 = body.x + (body.w - G.menuW);
      const cy0 = body.y + (body.h - G.menuH);
      const mounted = bodyOn && (closing ? c > 0.80 : c > 0.34);
      const op = closing ? clamp((c - 0.80) / 0.20, 0, 1) : clamp((c - 0.34) / 0.36, 0, 1);
      const sc0 = lerp(0.76, 1, flutterEaseOut(clamp((c - 0.34) / 0.66, 0, 1)));
      panelBodyEl.style.left = Math.round(cx0 - clipX) + 'px';
      panelBodyEl.style.top = Math.round(cy0 - clipY) + 'px';
      panelBodyEl.style.width = G.menuW + 'px';
      panelBodyEl.style.height = G.menuH + 'px';
      panelBodyEl.style.visibility = mounted ? 'visible' : 'hidden';
      panelBodyEl.style.opacity = op.toFixed(3);
      for (let i = 0; i < rowEls.length; i++) {
        const rn = rowEls[i];
        if (!rn) continue;
        const sc = addSt.dragging && selRow === i ? sc0 * 0.98 : sc0;
        rn.style.transform = sc > 0.9995 ? '' : `scale(${sc.toFixed(4)})`;
      }
    }

    if (addBtnEl) {
      if (!closing) {
        const ba = 1 - clamp(c / 0.20, 0, 1);
        addBtnEl.style.opacity = ba.toFixed(3);
        addBtnEl.style.pointerEvents = ba > 0.4 ? 'auto' : 'none';
        setAddButtonVisual(ORB, 1, '');
        if (plusIconEl) {
          plusIconEl.style.opacity = '1';
          plusIconEl.style.transform = `scale(${lerp(1, 0.72, clamp(c / 0.22, 0, 1)).toFixed(3)})`;
        }
      } else if (!handedOff) {
        addBtnEl.style.opacity = '0';
        addBtnEl.style.pointerEvents = 'auto';
        setAddButtonVisual(ORB, 1, '');
      } else {
        const pv = Math.min(raw, 0);
        const ix = clamp(fdx * pv * 0.26, -6, 6);
        const iy = clamp(fdy * pv * 0.26, -6, 6);
        const iscB = clamp(1 + pv * 0.55, 0.85, 1);
        addBtnEl.style.opacity = '1';
        addBtnEl.style.pointerEvents = 'auto';
        setAddButtonVisual(ORB, 1, `translate(${ix.toFixed(2)}px, ${iy.toFixed(2)}px) scale(${iscB.toFixed(4)})`);
        if (plusIconEl) { plusIconEl.style.opacity = '1'; plusIconEl.style.transform = ''; }
      }
    }
  }

  function renderSearchState(snap) {
    const G = getGeo();
    const { raw, vel, closing, handedOff, dropMode, dropX, dropT, cancelX, cancelV } = snap;
    const g = computeSearchBody(raw, vel, closing, G);
    const { c, body, aS, kGhost } = g;
    const bodyOn = !handedOff;

    if (!closing && raw === 1 && vel === 0 && dropMode === 'fused' && Math.abs(dropX) < 0.002 && Math.abs(cancelX - 1) < 0.002 && Math.abs(cancelV) < 0.01) {
      applyRestingSearch();
      return;
    }

    emitMorph(true);
    if (scrimEl) { scrimEl.style.opacity = '0'; scrimEl.style.pointerEvents = 'none'; }
    if (panelClipEl) { panelClipEl.style.visibility = 'hidden'; panelClipEl.style.pointerEvents = 'none'; }
    if (panelBodyEl) { panelBodyEl.style.visibility = 'hidden'; panelBodyEl.style.opacity = '0'; }
    if (searchBarRestBg) { searchBarRestBg.style.opacity = '0'; searchBarRestBg.style.pointerEvents = 'none'; }

    const ah = (ORB / 2) * aS;
    const ghost = bodyOn && aS > 0.02 ? { x: ORB / 2 - ah, y: CY - ah, w: ah * 2, h: ah * 2, r: ah } : null;

    const hcx = G.ctaX0 + G.ctaW0 / 2;
    let drop = null;
    let pigment = null;
    let kDrop = 0;

    if (dropMode === 'fused') {
      const sz = Math.max(0, dropX);
      const targetCx = bodyOn ? clamp(hcx, body.x + 28, body.x + Math.max(28, body.w - 28)) : hcx;
      const dcx = lerp(targetCx, hcx, Math.pow(sz, 0.85));
      const dw = Math.max(CTA_H * 0.9, G.ctaW0 * Math.pow(sz, 1.24));
      const dh = lerp(body.h * 0.88, CTA_H, Math.pow(sz, 0.72));
      if (sz > 0.025) {
        drop = { x: dcx - dw / 2, y: CY - dh / 2, w: dw, h: dh, r: Math.min(dw, dh) / 2 };
        const gap = drop.x - (body.x + body.w);
        kDrop = bodyOn ? 28 * smoothstep(-48, 8, gap) : 0;
      }

      const sxDom = clamp(dw / G.ctaW0, 0.05, 1.2);
      const syDom = clamp(dh / CTA_H, 0.05, 1.2);
      const tfBg = `translateX(${(dcx - hcx).toFixed(2)}px) scale(${sxDom.toFixed(4)}, ${syDom.toFixed(4)})`;
      const bgAlpha = dropT === 0 ? clamp((sz - 0.90) / 0.10, 0, 1) : clamp((sz - 0.88) / 0.12, 0, 1);
      const txAlpha = dropT === 0 ? clamp((sz - 0.60) / 0.36, 0, 1) : clamp((sz - 0.58) / 0.38, 0, 1);
      const txShift = (dcx - hcx) * 0.7 + (dropT === 0 ? (1 - sz) * 18 : 0);

      if (ctaRestBg) {
        ctaRestBg.style.opacity = (bgAlpha * (ctaDisabled ? 0.45 : 1)).toFixed(3);
        ctaRestBg.style.transform = tfBg;
        ctaRestBg.style.pointerEvents = closing && !ctaDisabled ? 'auto' : 'none';
      }
      if (ctaTxEl) {
        ctaTxEl.style.opacity = (txAlpha * (ctaDisabled ? 0.55 : 1)).toFixed(3);
        ctaTxEl.style.transform = `translateX(${txShift.toFixed(2)}px) scale(${clamp(0.55 + 0.45 * sz, 0.5, 1.1).toFixed(3)})`;
      }

      const pAlpha = dropT === 0
        ? smoothstep(0.14, 0.86, sz) * (1 - bgAlpha * 0.92) * 0.98
        : smoothstep(0.20, 0.84, sz) * (1 - bgAlpha * 0.92) * 0.98;
      if (drop && pAlpha > 0.01) {
        pigment = {
          alpha: pAlpha * (ctaDisabled ? 0.5 : 1),
          r: dark ? 235 : 29,
          g: dark ? 229 : 27,
          b: dark ? 216 : 24,
          spread: 11,
        };
      }
    } else {
      const sz = dropX;
      const bounceTf = Math.abs(sz - 1) > 0.001
        ? `scale(${sz.toFixed(4)}, ${(1 + (1 - sz) * 0.45).toFixed(4)})`
        : '';
      if (ctaRestBg) { ctaRestBg.style.opacity = ctaDisabled ? '0.45' : '1'; ctaRestBg.style.transform = bounceTf; ctaRestBg.style.pointerEvents = ctaDisabled ? 'none' : 'auto'; }
      if (ctaTxEl) { ctaTxEl.style.opacity = ctaDisabled ? '0.55' : '1'; ctaTxEl.style.transform = bounceTf; }
    }

    const capHalf = Math.max(body.h, drop ? drop.h : 0) * 0.5;
    const near = clamp((body.w / G.mergedW - 0.84) / 0.16, 0, 1);
    const decorAlpha = bodyOn && !closing ? (1 - aS) * near * near * (3 - 2 * near) : 0;
    const rimAlpha = bodyOn ? 1 - decorAlpha * 0.85 : 1;

    renderer?.render({
      box: [-PAD, -PAD, G.W - ORB + PAD * 2, BAR_H + PAD * 2],
      body: bodyOn ? body : null,
      ghost,
      kGhost,
      drop,
      kDrop,
      pigment,
      decorAlpha,
      rimAlpha,
      shadowAlpha: bodyOn && (!closing || c > 0.48) ? Math.pow(clamp(g.sizeT, 0, 1), 2.5) * 0.45 : 0,
      flatTop: CY - capHalf,
      flatBottom: CY + capHalf,
      center: [body.x + body.w / 2, CY],
      dprScale: 1.15,
    });

    if (searchRestBg) {
      if (!closing) {
        searchRestBg.style.opacity = (1 - clamp(c / 0.14, 0, 1)).toFixed(3);
        searchRestBg.style.transform = '';
        searchRestBg.style.pointerEvents = 'none';
      } else if (!handedOff) {
        searchRestBg.style.opacity = '0';
        searchRestBg.style.transform = '';
        searchRestBg.style.pointerEvents = 'auto';
      } else {
        const pv = Math.min(raw, 0);
        searchRestBg.style.opacity = '1';
        searchRestBg.style.transform = `translateX(${clamp(pv * 18, -5, 0).toFixed(2)}px) scale(${clamp(1 + pv * 0.45, 0.87, 1).toFixed(4)}, ${clamp(1 - pv * 0.28, 1, 1.09).toFixed(4)})`;
        searchRestBg.style.pointerEvents = 'auto';
      }
    }

    if (searchIconEl) {
      if (closing && handedOff) {
        const pv = Math.min(raw, 0);
        searchIconEl.style.transform = `translateX(${clamp(pv * 18, -5, 0).toFixed(2)}px) scale(${clamp(1 + pv * 0.4, 0.88, 1).toFixed(4)})`;
        searchIconEl.style.opacity = '1';
      } else {
        const kick = clamp(vel * 0.85, -3.5, 4.5);
        const sx = 1 + clamp(Math.abs(vel) * 0.014, 0, 0.09);
        const sy = 1 / Math.sqrt(sx);
        searchIconEl.style.transform = `translateX(${(lerp(0, 1, c) + kick).toFixed(2)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
        searchIconEl.style.opacity = lerp(1, 0.74, c).toFixed(3);
      }
    }

    if (searchFieldEl) {
      const fa = closing ? clamp((c - 0.78) / 0.22, 0, 1) : clamp((c - 0.34) / 0.44, 0, 1);
      const fx = closing ? (1 - fa) * -8 : lerp(-12, 0, flutterEaseOut(fa));
      searchFieldEl.style.opacity = fa.toFixed(3);
      searchFieldEl.style.transform = `translateX(${fx.toFixed(2)}px)`;
      searchFieldEl.style.pointerEvents = !closing && c > 0.76 ? 'auto' : 'none';
    }

    const curW = clamp(lerp(ORB, CANCEL_W, cancelX), 42, CANCEL_W + 9);
    const curSy = clamp(1 - cancelV * 0.012, 0.93, 1.07);
    if (addBtnEl) {
      addBtnEl.style.opacity = '1';
      addBtnEl.style.pointerEvents = 'auto';
    }
    setAddButtonVisual(curW, curSy, '');

    const ac = clamp(cancelX, 0, 1);
    if (plusIconEl) {
      const pa = closing ? clamp((0.52 - ac) / 0.42, 0, 1) : clamp((0.40 - ac) / 0.36, 0, 1);
      const rot = lerp(0, 48, smoothstep(0, 0.55, ac));
      const sc = lerp(1, 0.42, smoothstep(0, 0.55, ac));
      plusIconEl.style.opacity = pa.toFixed(3);
      plusIconEl.style.transform = `rotate(${rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
    }
    if (cancelTxEl) {
      const ka = closing ? clamp((ac - 0.56) / 0.38, 0, 1) : clamp((ac - 0.36) / 0.48, 0, 1);
      const ks = lerp(0.72, 1, flutterEaseOut(ka)) + Math.max(0, cancelX - 1) * 0.08;
      cancelTxEl.style.opacity = ka.toFixed(3);
      cancelTxEl.style.transform = `scale(${ks.toFixed(3)})`;
    }
  }

  function tickFrame(ts) {
    rafId = 0;
    if (!active) {
      renderer?.hide();
      emitMorph(false);
      return;
    }

    const rawDt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
    lastTs = ts;
    let rem = rawDt * timeScale();
    const G = getGeo();

    while (rem > 1e-6) {
      const h = Math.min(1 / 240, rem);
      rem -= h;

      if (addSt.shown) {
        addSt.v.step(h);
        addSt.dropS.step(h);
        addSt.iscale.step(h);
        addSt.stX.step(h);
        addSt.stY.step(h);
        if (Math.abs(addSt.v.x - addSt.v.t) < 0.001 && Math.abs(addSt.v.v) < 0.05) {
          addSt.v.x = addSt.v.t;
          addSt.v.v = 0;
        }
        if (addSt.closing && !addSt.handedOff && addSt.v.x <= 0) addSt.handedOff = true;
        const ag = computeAddBody(addSt.v.x, addSt.closing, G);
        updateAddDropState(addSt, !addSt.handedOff, ag.body, G);
        if (addSt.closing && addSt.v.x <= 0.001 && Math.abs(addSt.v.v) < 0.25 && addSt.dropMode === 'rest' && addSt.dropS.idle) {
          addSt.shown = false;
          addSt.closing = false;
          addSt.handedOff = false;
          addSt.v.snap(0);
          addSt.dropS.snap(1);
        }
      }

      if (seaSt.shown) {
        seaSt.v.step(h);
        seaSt.dropS.step(h);
        if (seaSt.cancelDelay > 0) seaSt.cancelDelay = Math.max(0, seaSt.cancelDelay - h);
        else seaSt.cancel.step(h);
        if (Math.abs(seaSt.v.x - seaSt.v.t) < 0.001 && Math.abs(seaSt.v.v) < 0.05) {
          seaSt.v.x = seaSt.v.t;
          seaSt.v.v = 0;
        }
        if (Math.abs(seaSt.cancel.x - seaSt.cancel.t) < 0.001 && Math.abs(seaSt.cancel.v) < 0.02) {
          seaSt.cancel.x = seaSt.cancel.t;
          seaSt.cancel.v = 0;
        }
        if (seaSt.closing && !seaSt.handedOff && seaSt.v.x <= 0) seaSt.handedOff = true;
        const sg = computeSearchBody(seaSt.v.x, seaSt.v.v, seaSt.closing, G);
        updateSearchDropState(seaSt, !seaSt.handedOff, sg.body, G);
        if (seaSt.closing && seaSt.v.x <= 0.001 && Math.abs(seaSt.v.v) < 0.25 && seaSt.dropMode === 'rest' && seaSt.dropS.idle && seaSt.cancel.idle) {
          seaSt.shown = false;
          seaSt.closing = false;
          seaSt.handedOff = false;
          seaSt.v.snap(0);
          seaSt.dropS.snap(1);
          seaSt.cancel.snap(0);
        }
      }
    }

    if (relayToSearch && (!addSt.shown || addSt.v.x < 0.35)) {
      relayToSearch = false;
      addSt.shown = false;
      addSt.closing = false;
      addSt.handedOff = false;
      addSt.v.snap(0);
      addSt.dropMode = 'rest';
      addSt.dropS.snap(1);
      onOpenSearch?.();
    }

    let needMore = false;
    if (addSt.shown) {
      renderAddState({
        raw: addSt.v.x,
        vel: addSt.v.v,
        closing: addSt.closing,
        handedOff: addSt.handedOff,
        dropMode: addSt.dropMode,
        dropX: addSt.dropS.x,
        dropT: addSt.dropS.t,
      });
      const idle = !addSt.closing && addSt.v.x === 1 && !addSt.dragging
        && addSt.iscale.idle && addSt.stX.idle && addSt.stY.idle && addSt.dropS.idle;
      needMore = !idle;
    } else if (seaSt.shown) {
      renderSearchState({
        raw: seaSt.v.x,
        vel: seaSt.v.v,
        closing: seaSt.closing,
        handedOff: seaSt.handedOff,
        dropMode: seaSt.dropMode,
        dropX: seaSt.dropS.x,
        dropT: seaSt.dropS.t,
        cancelX: seaSt.cancel.x,
        cancelV: seaSt.cancel.v,
      });
      const idle = !seaSt.closing && seaSt.v.x === 1 && seaSt.v.v === 0 && seaSt.dropS.idle && seaSt.cancel.idle;
      needMore = !idle;
    } else {
      applyRestingIdle();
    }

    if (needMore || relayToSearch) {
      rafId = requestAnimationFrame(tickFrame);
    } else {
      lastTs = 0;
    }
  }

  function schedule() {
    if (!rafId) {
      lastTs = 0;
      rafId = requestAnimationFrame(tickFrame);
    }
  }

  $effect(() => {
    const on = searching;
    untrack(() => {
      const fast = reduceMotion();
      if (on) {
        addSt.shown = false; addSt.closing = false; addSt.handedOff = false; addSt.v.snap(0); addSt.dropMode = 'rest'; addSt.dropS.snap(1);
        const back = seaSt.shown && seaSt.closing;
        seaSt.shown = true;
        seaSt.closing = false;
        seaSt.handedOff = false;
        if (fast) {
          seaSt.v.snap(1); seaSt.dropMode = 'fused'; seaSt.dropS.snap(0); seaSt.cancel.snap(1); seaSt.cancelDelay = 0;
        } else {
          const k = 148, c = 16.5;
          seaSt.v.k = k; seaSt.v.z = c / (2 * Math.sqrt(k)); seaSt.v.t = 1;
          if (!back) { seaSt.v.snap(0); seaSt.v.t = 1; seaSt.dropMode = 'rest'; seaSt.dropS.snap(1); }
          else if (seaSt.dropMode === 'fused') seaSt.dropS.t = 0;
          const ck = 210, cc = 19.5;
          seaSt.cancel.k = ck; seaSt.cancel.z = cc / (2 * Math.sqrt(ck)); seaSt.cancel.t = 1;
          if (!back && seaSt.cancel.x < 0.1) { seaSt.cancel.v = -1.7; seaSt.cancelDelay = 0.028; }
          else seaSt.cancelDelay = 0;
        }
        schedule();
        tick().then(() => setTimeout(() => searchInputEl?.focus({ preventScroll: true }), 110));
      } else if (seaSt.shown) {
        if (fast) {
          seaSt.shown = false; seaSt.closing = false; seaSt.v.snap(0); seaSt.dropMode = 'rest'; seaSt.dropS.snap(1); seaSt.cancel.snap(0);
          applyRestingIdle();
          return;
        }
        seaSt.closing = true;
        seaSt.handedOff = false;
        const k = 230, c = 21.5;
        seaSt.v.k = k; seaSt.v.z = c / (2 * Math.sqrt(k)); seaSt.v.t = 0; seaSt.v.v = -3.1;
        const ck = 270, cc = 23;
        seaSt.cancel.k = ck; seaSt.cancel.z = cc / (2 * Math.sqrt(ck)); seaSt.cancel.t = 0; seaSt.cancel.v = -1.8;
        seaSt.cancelDelay = 0;
        schedule();
      }
    });
  });

  $effect(() => {
    const on = addOpen;
    untrack(() => {
      const fast = reduceMotion();
      if (on) {
        measurePanel();
        seaSt.shown = false; seaSt.closing = false; seaSt.v.snap(0); seaSt.dropMode = 'rest'; seaSt.dropS.snap(1); seaSt.cancel.snap(0);
        const back = addSt.shown && addSt.closing;
        addSt.shown = true;
        addSt.closing = false;
        addSt.handedOff = false;
        addSt.dragging = false;
        addSt.iscale.snap(1); addSt.stX.snap(0); addSt.stY.snap(0);
        selRow = -1;
        if (fast) {
          addSt.v.snap(1); addSt.dropMode = 'fused'; addSt.dropS.snap(0);
        } else {
          const k = 120, c = 16;
          addSt.v.k = k; addSt.v.z = c / (2 * Math.sqrt(k)); addSt.v.t = 1; addSt.v.v = 0;
          if (!back) { addSt.v.x = 0; addSt.dropMode = 'rest'; addSt.dropS.snap(1); }
          else if (addSt.dropMode === 'fused') addSt.dropS.t = 0;
        }
        schedule();
      } else if (addSt.shown) {
        selRow = -1;
        addSt.dragging = false;
        if (fast) {
          addSt.shown = false; addSt.closing = false; addSt.v.snap(0); addSt.dropMode = 'rest'; addSt.dropS.snap(1);
          applyRestingIdle();
          return;
        }
        addSt.closing = true;
        addSt.handedOff = false;
        const k = 200, c = 21;
        addSt.v.k = k; addSt.v.z = c / (2 * Math.sqrt(k)); addSt.v.t = 0; addSt.v.v = -3.2;
        schedule();
      }
    });
  });

  $effect(() => {
    const d = dark;
    const act = active;
    void ctaDisabled;
    void addItems.length;
    untrack(() => {
      if (renderer) renderer.setDark(d);
      if (act) {
        tick().then(() => { measurePanel(); schedule(); });
      } else {
        renderer?.hide();
        emitMorph(false);
      }
      if (!searching && !addOpen && !addSt.shown && !seaSt.shown) {
        applyRestingIdle();
      }
    });
  });

  // 菜单内按住滑选 + LiquidStretch
  let pressInfo = null;
  function rowIndexAt(e) {
    if (!panelBodyEl) return -1;
    const br = panelBodyEl.getBoundingClientRect();
    if (e.clientX < br.left - 18 || e.clientX > br.right + 18) return -1;
    const y = (e.clientY - br.top) * (panelBodyEl.offsetHeight / Math.max(1, br.height));
    for (let i = 0; i < rowEls.length; i++) {
      const rn = rowEls[i];
      if (!rn) continue;
      if (y >= rn.offsetTop && y < rn.offsetTop + rn.offsetHeight) {
        const it = addItems[i];
        return it && !it.sep && !it.disabled ? i : -1;
      }
    }
    return -1;
  }
  function onMenuDown(e) {
    if (!addSt.shown || addSt.closing || addSt.v.x < 0.78 || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pressInfo = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try { panelClipEl.setPointerCapture(e.pointerId); } catch {}
    addSt.dragging = true;
    selRow = rowIndexAt(e);
    addSt.iscale.t = 1.02;
    addSt.stX = durSpring(addSt.stX.x, 0.15, 0.15);
    addSt.stY = durSpring(addSt.stY.x, 0.15, 0.15);
    schedule();
  }
  function onMenuMove(e) {
    if (!pressInfo || e.pointerId !== pressInfo.id) return;
    selRow = rowIndexAt(e);
    const dead = (m) => (Math.abs(m) <= 3 ? 0 : m * (1 - 3 / Math.abs(m)));
    const resist = (m) => (Math.sign(m) * Math.abs(m)) / (1 + Math.abs(m) * 0.08);
    addSt.stX.t = Math.min(resist(dead(e.clientX - pressInfo.x)), 0) * 0.5;
    addSt.stY.t = Math.min(resist(dead(e.clientY - pressInfo.y)), 0) * 0.5;
    schedule();
  }
  function onMenuUp(e) {
    if (!pressInfo || e.pointerId !== pressInfo.id) return;
    pressInfo = null;
    addSt.dragging = false;
    addSt.iscale.t = 1;
    addSt.stX = durSpring(addSt.stX.x, 0.5, 0.45);
    addSt.stY = durSpring(addSt.stY.x, 0.5, 0.45);
    addSt.stX.t = 0; addSt.stY.t = 0;
    const idx = selRow;
    selRow = -1;
    schedule();
    if (e.type === 'pointerup' && idx >= 0 && addItems[idx]) {
      handlePickAddItem(addItems[idx]);
    }
  }

  onMount(() => {
    renderer = new LiquidMorphRenderer(hostEl, glassEl, rimCanvas, shadowEl, panelClipEl, dark);
    exposeFocus?.(() => searchInputEl?.focus({ preventScroll: true }));
    const ro = new ResizeObserver(() => {
      if (hostEl) {
        const w = hostEl.clientWidth;
        if (w > 40 && Math.abs(w - hostW) > 0.5) {
          hostW = w;
          schedule();
        }
      }
      measurePanel();
    });
    if (hostEl) ro.observe(hostEl);
    if (panelMeasureEl) ro.observe(panelMeasureEl);
    const onKey = (e) => {
      if (e.key === 'Escape' && addOpen) { e.stopPropagation(); onCloseAdd?.(); }
    };
    window.addEventListener('keydown', onKey, true);
    applyRestingIdle();
    return () => {
      window.removeEventListener('keydown', onKey, true);
      ro.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      renderer?.destroy();
      emitMorph(false);
    };
  });

  function handleSearchClick() {
    if (addOpen || (addSt.shown && !addSt.closing)) {
      relayToSearch = true;
      onCloseAdd?.();
      return;
    }
    if (!searching) onOpenSearch?.();
    else searchInputEl?.focus();
  }

  function handleAddOrCancelClick() {
    if (searching || (seaSt.shown && !seaSt.closing)) {
      onCloseSearch?.();
      return;
    }
    onToggleAdd?.();
  }

  function handlePickAddItem(it) {
    if (!it || it.sep || it.disabled) return;
    onCloseAdd?.();
    const delay = Math.round(130 / Math.max(0.1, timeScale()));
    setTimeout(() => it.onclick?.(), delay);
  }

  const menuWidthPx = $derived(Math.min(268, Math.max(216, hostW - ORB - GAP - 18)));
</script>

<!-- 展开「添加」液滴菜单时的轻柔点击外部挡板（z:4，左侧搜索钮留在 z:9 可直点接力） -->
<button
  type="button"
  class="wp-mb-scrim"
  bind:this={scrimEl}
  aria-label={t('收起添加菜单')}
  tabindex={addOpen ? 0 : -1}
  onpointerdown={(e) => { if (addOpen) { e.preventDefault(); onCloseAdd?.(); } }}
  onclick={() => { if (addOpen) onCloseAdd?.(); }}
></button>

<!-- 隐藏自然高度测量器 -->
<div class="wp-mb-measure" style:width={`${menuWidthPx}px`} bind:this={panelMeasureEl} aria-hidden="true">
  <div class="wp-mb-list">
    {#each addItems as it, i (i)}
      {#if it.sep}<div class="wp-mb-sep"></div>
      {:else}
        <div class="wp-mb-row" class:emph={it.emph}>
          <span class="ic"></span>
          <span class="lb">{it.label}{#if it.detail}<small>{it.detail}</small>{/if}</span>
        </div>
      {/if}
    {/each}
  </div>
</div>

<!-- 实时双融球宿主（自身绝无 z-index / transform / opacity，让 MorphGlass 与 Figma decor 采样底下列表） -->
<div class="wp-mb-host" class:off={!active} bind:this={hostEl}>
  <div class="wp-mb-shadow" bind:this={shadowEl} style="display:none"></div>
  <div class="wp-mb-glass" bind:this={glassEl} style="display:none"></div>
  <canvas class="wp-mb-rim" bind:this={rimCanvas} style="display:none"></canvas>

  <!-- 静止态零开销烘焙玻璃背板 -->
  <button
    type="button"
    class="wp-mb-bg-search wg wg-o wg-frost"
    bind:this={searchRestBg}
    use:glassBtn
    aria-label={t('搜索文件夹与文件')}
    onclick={handleSearchClick}
  ></button>

  <button
    type="button"
    class="wp-mb-bg-cta"
    bind:this={ctaRestBg}
    disabled={ctaDisabled}
    use:glassBtn={{ glow: true }}
    aria-label={ctaLabel}
    onclick={() => { if (!ctaDisabled) onPickCurrent?.(); }}
  ></button>

  <div
    class="wp-mb-bg-sbar wg wg-cap wg-frost"
    bind:this={searchBarRestBg}
    style="opacity:0;pointer-events:none"
    role="presentation"
    onclick={() => searchInputEl?.focus()}
  ></div>

  <!-- 菜单内容裁切框（z:9，官方 Figma decor 插在它前面 z:7） -->
  <div
    class="wp-mb-panel-clip"
    bind:this={panelClipEl}
    style="visibility:hidden"
    role="presentation"
    onpointerdown={onMenuDown}
    onpointermove={onMenuMove}
    onpointerup={onMenuUp}
    onpointercancel={onMenuUp}
  >
    <div class="wp-mb-panel-inner" bind:this={panelBodyEl} role="menu" aria-label={t('新建与操作')}>
      <div class="wp-mb-list">
        {#each addItems as it, i (it.sep ? 's' + i : it.label + i)}
          {#if it.sep}
            <div class="wp-mb-sep" role="separator" bind:this={rowEls[i]}></div>
          {:else}
            <button
              type="button"
              role="menuitem"
              class="wp-mb-row"
              class:emph={it.emph}
              class:on={selRow === i}
              disabled={it.disabled}
              bind:this={rowEls[i]}
              onclick={(e) => { if (e.detail === 0) handlePickAddItem(it); }}
            >
              <span class="ic">{@html it.icon || ''}</span>
              <span class="lb">{it.label}{#if it.detail}<small>{it.detail}</small>{/if}</span>
            </button>
          {/if}
        {/each}
      </div>
    </div>
  </div>

  <!-- 连续前景层 -->
  <span class="wp-mb-search-ic" bind:this={searchIconEl} aria-hidden="true">
    {@html ln('search', 19, 1.85)}
  </span>

  <div class="wp-mb-cta-tx" bind:this={ctaTxEl} aria-hidden={searching || addOpen ? 'true' : undefined}>
    <span class="cta-top">
      {@html ln('folderCheck', 16, 2)}
      <span class="cta-lb" use:swapText={ctaLabel}></span>
    </span>
    {#if curAbs}<span class="cta-path">{compactPath(curAbs, 30)}</span>{/if}
  </div>

  <div class="wp-mb-search-field" bind:this={searchFieldEl} style:width={`${Math.max(80, hostW - CANCEL_W - GAP - 54)}px`}>
    <input
      bind:this={searchInputEl}
      type="text"
      inputmode="search"
      enterkeyhint="search"
      placeholder={searchPh}
      autocomplete="off"
      spellcheck="false"
      value={draft}
      tabindex={searching ? 0 : -1}
      oninput={(e) => onSearchInput?.(e)}
      onkeydown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); onCloseSearch?.(); }
        else if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
    <button
      type="button"
      class="wp-mb-sclr"
      class:on={!!draft}
      aria-label={t('清空')}
      tabindex={searching && draft ? 0 : -1}
      onclick={(e) => { e.preventDefault(); onClearSearch?.(); searchInputEl?.focus(); }}
    >{@html ln('close', 11, 2.4)}</button>
  </div>

  <!-- 连续右侧按钮：wg-o ↔ wg-cap 双烘焙贴图无缝交叉 -->
  <button
    type="button"
    class="wp-mb-add-btn"
    bind:this={addBtnEl}
    use:glassBtn={{ glow: true }}
    aria-label={searching ? t('取消搜索') : addOpen ? t('收起添加菜单') : t('新建与更多')}
    onclick={handleAddOrCancelClick}
  >
    <i class="wp-mb-add-bg wg wg-o wg-frost" bind:this={addBgO}></i>
    <i class="wp-mb-add-bg wg wg-cap wg-frost" style="opacity:0" bind:this={addBgCap}></i>
    <span class="wp-mb-plus-ic" bind:this={plusIconEl}>{@html ln('plus', 21, 1.95)}</span>
    <span class="wp-mb-cancel-tx" bind:this={cancelTxEl}>{t('取消')}</span>
  </button>
</div>
