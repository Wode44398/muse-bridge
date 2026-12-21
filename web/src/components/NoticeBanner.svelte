<script>
  // 会话消息通知的前台液态玻璃横幅（lib/notices.svelte.js 的渲染层）：
  //   · 材质：暗色墨玻璃 / 亮色水润玻璃，底层走 lib/liquid/noticeGlass.js（Figma GLASS 实时 DOM 折射 +
  //     collab/glass/rim.js 2D 亚像素抗锯齿动态边光，运动时高光随速度偏转 glint）；
  //   · 标识：全站统一的 agent 标志（Clawd / Codex / Antigravity / dimensio / 定时任务 / 月桥）+ 语义状态环；
  //   · 交互：单一 createDrive rAF 弹簧循环推全部位移、缩放、透明度、按压与边光；桌面端悬停 90ms 自动展开整叠
  //     （列表下方右缘浮出微型玻璃工具条「收起 / 全部清除」，避开顶部账户胶囊与窗口按钮）、移出 260ms 临界阻尼收回，
  //     单卡悬停右上时间原地淡换微型关闭圆钮 ×；手机端支持点叠边或下拉展开；全端支持跟手上划收起与单条左右横扫关闭。
  import './ios27/ink.css';
  import './collab/tokens.css';
  import { untrack, onDestroy } from 'svelte';
  import { banners, dismissBanner, openBanner, clearBanners } from '../lib/notices.svelte.js';
  import { createDrive, clamp } from '../lib/palette/drive.js';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import { NOTICE_GLASS, glassRefract, inkOverlayCss, createFixedRimPainter } from '../lib/liquid/noticeGlass.js';
  import AgentGlyph from './notice/AgentGlyph.svelte';

  const CARD_H = 74;
  const CARD_R = 26;
  const GAP = 10;
  const PEEK_STEP = 9;
  const BAR_H = 34;
  const AUTO_CLOSE_MS = 5500;
  const STIFFNESS = 280;
  const DAMPING = 0.84;

  // —— 环境：明暗、窄屏、是否支持鼠标悬停 ——
  const readDark = () => typeof document === 'undefined' || document.documentElement.dataset.theme !== 'light';
  const mqPhone = typeof matchMedia === 'function' ? matchMedia('(max-width: 759px)') : null;
  const mqHover = typeof matchMedia === 'function' ? matchMedia('(hover: hover) and (pointer: fine)') : null;
  let dark = $state(readDark());
  let phone = $state(!!mqPhone?.matches);
  let canHover = $state(mqHover ? !!mqHover.matches : true);

  $effect(() => {
    const onP = () => { phone = !!mqPhone?.matches; };
    const onH = () => { canHover = !!mqHover?.matches; };
    mqPhone?.addEventListener?.('change', onP);
    mqHover?.addEventListener?.('change', onH);
    let mo = null;
    try {
      mo = new MutationObserver(() => { dark = readDark(); });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch {}
    return () => {
      mqPhone?.removeEventListener?.('change', onP);
      mqHover?.removeEventListener?.('change', onH);
      mo?.disconnect();
    };
  });

  let hostW = $state(368);
  let barW = $state(118);
  let nowTs = $state(Date.now());
  const cardW = $derived(phone ? Math.min(400, Math.max(280, hostW)) : 368);
  const inkBg = $derived(inkOverlayCss(dark, NOTICE_GLASS.preset, NOTICE_GLASS.inkStrength));

  // 内部渲染槽位：保留退场动画中的卡片直到离场完结，不靠 {#key} 硬重挂
  let slots = $state([]);
  let expanded = $state(false);
  let hovered = $state(false);
  let hoveredKey = $state(null);

  let hoverInTimer = 0;
  let hoverOutTimer = 0;
  let autoTimers = new Map();
  let leaveGuard = new Map(); // 后台标签页 rAF 挂起时的兜底清理

  const slotEls = new Map();
  const barEl = { node: null, rim: null, rimCanvas: null };

  // 单一 rAF 物理引擎
  const drive = createDrive(render);
  const barP = drive.spring(0, 260, 0.92, 0.002);
  const anims = new Map();

  function springParams(closing = false) {
    return closing ? { k: STIFFNESS * 1.18, z: 0.96 } : { k: STIFFNESS, z: DAMPING };
  }

  function makeAnim(key, startY = -30) {
    const sp = springParams(false);
    const st = {
      x: drive.spring(0, sp.k, sp.z, 0.15),
      y: drive.spring(startY, sp.k, sp.z, 0.15),
      s: drive.spring(0.93, sp.k, sp.z, 0.001),
      a: drive.spring(0, 320, 0.96, 0.003),
      ca: drive.spring(1, 300, 0.96, 0.003),
      pr: drive.spring(0, 560, 0.92, 0.002),
      ring: drive.spring(0, 165, 0.86, 0.003),
      hov: drive.spring(0, 420, 0.96, 0.003),
      dragX: 0, dragY: 0, dragging: false,
      leaving: false, leaveDir: 'up', outDone: false,
    };
    st.ring.to = 1;
    anims.set(key, st);
    return st;
  }

  function dropAnim(key) {
    const st = anims.get(key);
    if (st) {
      for (const s of [st.x, st.y, st.s, st.a, st.ca, st.pr, st.ring, st.hov]) drive.drop(s);
      anims.delete(key);
    }
    const g = leaveGuard.get(key);
    if (g) { clearTimeout(g); leaveGuard.delete(key); }
  }

  function targetOf(idx, isExp) {
    const baseOffset = phone && isExp ? BAR_H : 0;
    if (isExp) {
      return { y: baseOffset + idx * (CARD_H + GAP), s: 1, a: idx < 4 ? 1 : 0, ca: idx < 4 ? 1 : 0 };
    }
    if (idx === 0) return { y: 0, s: 1, a: 1, ca: 1 };
    if (idx === 1) {
      const s = 0.95;
      return { y: CARD_H * (1 - s) + PEEK_STEP, s, a: 0.92, ca: 0 };
    }
    if (idx === 2) {
      const s = 0.90;
      return { y: CARD_H * (1 - s) + PEEK_STEP * 2, s, a: 0.78, ca: 0 };
    }
    const s = 0.86;
    return { y: CARD_H * (1 - s) + PEEK_STEP * 2.4, s, a: 0, ca: 0 };
  }

  function syncTargets() {
    const live = slots.filter((e) => !e.leaving);
    const isExp = expanded && live.length > 1;
    const sp = springParams(!isExp);
    barP.set(sp.k, isExp ? 0.86 : 0.96);
    barP.to = isExp ? 1 : 0;

    live.forEach((e, idx) => {
      const st = anims.get(e.key);
      if (!st || st.dragging) return;
      const tgt = targetOf(idx, isExp);
      st.x.set(sp.k, sp.z); st.x.to = 0;
      st.y.set(sp.k, sp.z); st.y.to = tgt.y;
      st.s.set(sp.k, sp.z); st.s.to = tgt.s;
      st.a.set(320, 0.98); st.a.to = tgt.a;
      st.ca.set(280, 0.98); st.ca.to = tgt.ca;
      st.hov.to = hoveredKey === e.key ? 1 : 0;
    });
    drive.wake(2);
  }

  function purgeDone(forceKey = null) {
    const kept = [];
    for (const e of slots) {
      const st = anims.get(e.key);
      if (e.leaving && (e.key === forceKey || !st || st.outDone)) {
        dropAnim(e.key);
        autoTimers.delete(e.key);
      } else kept.push(e);
    }
    if (kept.length !== slots.length) slots = kept;
  }

  function startLeaveAnim(key, dir = 'up', initVelX = 0, initVelY = 0) {
    const st = anims.get(key);
    if (!st) return;
    if (typeof document !== 'undefined' && document.hidden) {
      st.outDone = true;
      return;
    }
    st.leaving = true;
    st.leaveDir = dir;
    st.dragging = false;
    if (dir === 'left' || dir === 'right') {
      const sign = dir === 'left' ? -1 : 1;
      st.x.set(340, 0.98);
      st.x.v = initVelX || sign * 420;
      st.x.to = sign * (cardW + 64);
      st.s.set(360, 0.98); st.s.to = 0.95;
      st.a.set(420, 1); st.a.to = 0;
    } else if (dir === 'fade') {
      st.y.set(360, 0.98); st.y.to = st.y.x - 10;
      st.s.set(380, 0.98); st.s.to = 0.93;
      st.a.set(460, 1); st.a.to = 0;
    } else {
      st.y.set(380, 0.98);
      st.y.v = initVelY || -240;
      st.y.to = st.y.x - 44;
      st.s.set(380, 0.98); st.s.to = 0.92;
      st.a.set(480, 1); st.a.to = 0;
    }
    if (!leaveGuard.has(key)) {
      leaveGuard.set(key, setTimeout(() => { purgeDone(key); }, 850));
    }
    drive.wake(2);
  }

  // 同步 notices.svelte.js 的 banners.list 到内部 slots
  $effect(() => {
    const incoming = banners.list;
    untrack(() => {
      const incomingKeys = new Set(incoming.map((x) => x.key));
      const existingByKey = new Map(slots.map((s) => [s.key, s]));
      const next = [];
      const now = Date.now();
      nowTs = now;

      for (let i = 0; i < incoming.length; i++) {
        const raw = incoming[i];
        const prev = existingByKey.get(raw.key);
        if (prev && !prev.leaving) {
          prev.raw = raw;
          next.push(prev);
        } else {
          const startY = i === 0 ? -28 : targetOf(Math.max(0, i - 1), expanded).y;
          if (!anims.has(raw.key)) makeAnim(raw.key, startY);
          else {
            const st = anims.get(raw.key);
            st.leaving = false; st.outDone = false;
          }
          next.push({ key: raw.key, raw, leaving: false, leaveDir: 'up', at: raw.at || now });
          autoTimers.set(raw.key, { rem: AUTO_CLOSE_MS, lastTs: performance.now() });
        }
      }

      for (const prev of slots) {
        if (incomingKeys.has(prev.key)) continue;
        if (!prev.leaving) {
          prev.leaving = true;
          startLeaveAnim(prev.key, prev.leaveDir || 'up');
        }
        const st = anims.get(prev.key);
        if (st && !st.outDone) next.push(prev);
        else {
          dropAnim(prev.key);
          autoTimers.delete(prev.key);
        }
      }

      const liveN = next.filter((e) => !e.leaving).length;
      if (liveN <= 1 && expanded) expanded = false;
      slots = next;
      syncTargets();
    });
  });

  // 主题或视口宽度变化时刷新边光与几何
  $effect(() => {
    void dark; void cardW; void phone;
    untrack(() => {
      if (slots.length) { syncTargets(); drive.flush(); }
    });
  });

  // 仅在有通知可见时每 30 秒刷新一次相对时间文字
  $effect(() => {
    if (!slots.length) return;
    nowTs = Date.now();
    const id = setInterval(() => { nowTs = Date.now(); }, 30000);
    return () => clearInterval(id);
  });

  function formatWhen(at) {
    const mins = Math.floor(Math.max(0, nowTs - (at || nowTs)) / 60000);
    return mins < 1 ? t('刚刚') : t('{n} 分钟前', { n: mins });
  }

  function requestDismiss(key, dir = 'up', vx = 0, vy = 0) {
    const entry = slots.find((e) => e.key === key);
    if (entry && !entry.leaving) {
      entry.leaving = true;
      entry.leaveDir = dir;
      startLeaveAnim(key, dir, vx, vy);
    }
    dismissBanner(key);
  }

  function setExpanded(v) {
    const liveN = slots.filter((e) => !e.leaving).length;
    const next = !!v && liveN > 1;
    if (next === expanded) return;
    clearTimeout(hoverInTimer); clearTimeout(hoverOutTimer);
    expanded = next;
    syncTargets();
  }

  // 桌面端鼠标悬停自动展开、移出自动收起
  function onStageEnter() {
    if (phone || !canHover) return;
    hovered = true;
    clearTimeout(hoverOutTimer);
    if (slots.filter((e) => !e.leaving).length > 1 && !expanded) {
      clearTimeout(hoverInTimer);
      hoverInTimer = setTimeout(() => {
        if (hovered && slots.filter((e) => !e.leaving).length > 1) {
          expanded = true;
          syncTargets();
        }
      }, 90);
    }
  }
  function onStageLeave() {
    if (phone || !canHover) return;
    hovered = false;
    hoveredKey = null;
    clearTimeout(hoverInTimer);
    clearTimeout(hoverOutTimer);
    syncTargets();
    if (expanded) {
      hoverOutTimer = setTimeout(() => {
        if (!hovered && expanded) {
          expanded = false;
          syncTargets();
        }
      }, 260);
    }
  }

  // 手势：上划收起 / 下拉展开 / 左右横扫关闭 / 按压微缩
  let dragInfo = null;

  function onCardDown(e, entry, idx) {
    if (entry.leaving) return;
    if (e.target instanceof Element && e.target.closest('.lnb-x, .lnb-more')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const st = anims.get(entry.key);
    if (!st) return;
    st.pr.to = 1;
    drive.wake(2);
    dragInfo = {
      key: entry.key, idx, pid: e.pointerId,
      sx: e.clientX, sy: e.clientY,
      lastX: e.clientX, lastY: e.clientY, lastT: performance.now(),
      vx: 0, vy: 0, moved: false, axis: '',
    };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }

  function onCardMove(e, entry) {
    if (!dragInfo || dragInfo.key !== entry.key || dragInfo.pid !== e.pointerId) return;
    const st = anims.get(entry.key);
    if (!st) return;
    const dx = e.clientX - dragInfo.sx;
    const dy = e.clientY - dragInfo.sy;
    const now = performance.now();
    const dt = Math.max(4, now - dragInfo.lastT) / 1000;
    dragInfo.vx = dragInfo.vx * 0.4 + ((e.clientX - dragInfo.lastX) / dt) * 0.6;
    dragInfo.vy = dragInfo.vy * 0.4 + ((e.clientY - dragInfo.lastY) / dt) * 0.6;
    dragInfo.lastX = e.clientX; dragInfo.lastY = e.clientY; dragInfo.lastT = now;

    if (!dragInfo.moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
      dragInfo.moved = true;
      st.dragging = true;
      st.pr.to = 0;
      dragInfo.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y';
    }
    if (!st.dragging) return;

    const liveN = slots.filter((x) => !x.leaving).length;
    if (dragInfo.axis === 'x') {
      st.dragX = dx; st.dragY = 0;
      st.x.snap(dx);
      st.a.snap(clamp(1 - Math.abs(dx) / (cardW * 0.85), 0.15, 1));
    } else {
      st.dragX = 0;
      const effY = dy < 0 ? dy : dy * 0.36;
      st.dragY = effY;
      const base = targetOf(dragInfo.idx, expanded && liveN > 1).y;
      st.y.snap(base + effY);
      if (dy < 0) st.a.snap(clamp(1 + dy / 110, 0.2, 1));
    }
    drive.wake(1);
  }

  function onCardUp(e, entry) {
    if (!dragInfo || dragInfo.key !== entry.key || dragInfo.pid !== e.pointerId) return;
    const info = dragInfo;
    dragInfo = null;
    const st = anims.get(entry.key);
    if (!st) return;
    st.pr.to = 0;
    const wasDrag = st.dragging;
    st.dragging = false;
    const liveN = slots.filter((x) => !x.leaving).length;

    if (!wasDrag) {
      if (!expanded && liveN > 1 && info.idx > 0) setExpanded(true);
      else openBanner(entry.raw);
      drive.wake(2);
      return;
    }

    if (info.axis === 'x') {
      const proj = st.dragX + info.vx * 0.14;
      if (Math.abs(proj) > 84) requestDismiss(entry.key, proj < 0 ? 'left' : 'right', info.vx, 0);
      else { st.x.v = info.vx; syncTargets(); }
    } else {
      const projY = st.dragY + info.vy * 0.12;
      if (projY < -30) requestDismiss(entry.key, 'up', 0, info.vy);
      else if (!expanded && liveN > 1 && (e.clientY - info.sy) > 26) setExpanded(true);
      else { st.y.v = info.vy * 0.5; syncTargets(); }
    }
    st.dragX = 0; st.dragY = 0;
  }

  function onCardCancel(entry) {
    if (!dragInfo || dragInfo.key !== entry.key) return;
    dragInfo = null;
    const st = anims.get(entry.key);
    if (!st) return;
    st.pr.to = 0; st.dragging = false; st.dragX = 0; st.dragY = 0;
    syncTargets();
  }

  // 自动收起（5.5 秒；悬停 / 按住 / 展开时暂停）+ 底部极细微光进度丝
  let progTimer = 0;
  $effect(() => {
    const live = slots.filter((e) => !e.leaving);
    const paused = hovered || expanded || !!dragInfo;
    if (!live.length || paused) {
      clearInterval(progTimer); progTimer = 0;
      return;
    }
    const topKey = live[0].key;
    let rec = autoTimers.get(topKey);
    if (!rec) { rec = { rem: AUTO_CLOSE_MS, lastTs: performance.now() }; autoTimers.set(topKey, rec); }
    rec.lastTs = performance.now();
    progTimer = setInterval(() => {
      const now = performance.now();
      const dt = Math.max(0, Math.min(200, now - rec.lastTs));
      rec.lastTs = now;
      rec.rem = Math.max(0, rec.rem - dt);
      const refs = slotEls.get(topKey);
      if (refs?.prog) refs.prog.style.transform = `scaleX(${(rec.rem / AUTO_CLOSE_MS).toFixed(4)})`;
      if (rec.rem <= 0) {
        clearInterval(progTimer); progTimer = 0;
        requestDismiss(topKey, 'up');
      }
    }, 50);
    return () => { clearInterval(progTimer); progTimer = 0; };
  });

  // 单一 rAF 渲染循环
  function render() {
    let anyRemoved = false;
    const liveList = slots.filter((e) => !e.leaving);
    const liveIndex = new Map(liveList.map((e, i) => [e.key, i]));

    for (const entry of slots) {
      const st = anims.get(entry.key);
      const refs = slotEls.get(entry.key);
      if (!st || !refs?.slot) continue;

      const sc = st.s.x * (1 - st.pr.x * 0.024);
      const alpha = clamp(st.a.x, 0, 1);
      const contentA = clamp(st.ca.x, 0, 1);

      refs.slot.style.transform = `translate3d(${st.x.x.toFixed(2)}px, ${st.y.x.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
      refs.slot.style.zIndex = entry.leaving ? '4' : String(30 - (liveIndex.get(entry.key) ?? 9) * 5);

      // 不透明度分别写到投影与玻璃内层，避免给含 backdrop-filter 的祖先挂 opacity 阻断背景采样
      if (refs.shadow) refs.shadow.style.opacity = alpha.toFixed(3);
      if (refs.refract) refs.refract.style.opacity = alpha.toFixed(3);
      if (refs.ink) refs.ink.style.opacity = alpha.toFixed(3);
      if (refs.rimCanvas) refs.rimCanvas.style.opacity = alpha.toFixed(3);
      if (refs.body) {
        const ba = alpha * contentA;
        refs.body.style.opacity = ba.toFixed(3);
        refs.body.style.transform = ba < 0.995 ? `translate3d(0, ${((1 - ba) * 4).toFixed(2)}px, 0)` : '';
      }
      if (refs.when && refs.closeBtn) {
        const h = clamp(st.hov.x, 0, 1);
        refs.when.style.opacity = (1 - h).toFixed(3);
        refs.when.style.transform = h > 0.01 ? `scale(${(1 - h * 0.16).toFixed(3)})` : '';
        refs.closeBtn.style.opacity = h.toFixed(3);
        refs.closeBtn.style.transform = h < 0.99 ? `scale(${(0.76 + h * 0.24).toFixed(3)})` : '';
        refs.closeBtn.style.pointerEvents = h > 0.35 ? 'auto' : 'none';
      }
      if (refs.ringArc) {
        const rp = clamp(st.ring.x, 0, 1) * 100;
        refs.ringArc.setAttribute('stroke-dasharray', `${rp.toFixed(2)} ${(100 - rp).toFixed(2)}`);
      }
      if (refs.rim) {
        const speed = Math.hypot(st.x.v, st.y.v);
        const glintK = clamp(speed / 950, 0, 1);
        const dirSign = st.x.v !== 0 ? Math.sign(st.x.v) : (st.y.v >= 0 ? 1 : -1);
        const turn = (dirSign * glintK * 15 * Math.PI) / 180;
        const gain = 1 + glintK * 0.32 + st.pr.x * 0.14;
        refs.rim.draw({ w: cardW, h: CARD_H, r: CARD_R, dark, turn, gain });
      }

      if (entry.leaving && alpha < 0.015 && st.a.idle) {
        st.outDone = true;
        anyRemoved = true;
      }
    }

    if (barEl.node) {
      const bp = clamp(barP.x, 0, 1);
      const liveN = liveList.length;
      const underY = !phone && liveN > 0 ? liveN * CARD_H + (liveN - 1) * GAP + 8 : 0;
      const baseY = phone ? (1 - bp) * -8 : underY + (1 - bp) * -6;
      barEl.node.style.opacity = bp.toFixed(3);
      barEl.node.style.transform = `translate3d(0, ${baseY.toFixed(2)}px, 0) scale(${(0.94 + bp * 0.06).toFixed(4)})`;
      barEl.node.style.pointerEvents = bp > 0.4 ? 'auto' : 'none';
      if (barEl.rim && bp > 0.02) {
        const bw = barEl.node.offsetWidth;
        const bh = barEl.node.offsetHeight;
        if (bw > 10 && bh > 10) barEl.rim.draw({ w: bw, h: bh, r: bh / 2, dark, rimIntensity: NOTICE_GLASS.rimIntensity * 0.9 });
      }
    }

    if (anyRemoved) purgeDone();
  }

  function bindSlot(node, key) {
    const rimCanvas = node.querySelector('.lnb-rim');
    const refs = {
      slot: node,
      shadow: node.querySelector('.lnb-shadow'),
      refract: node.querySelector('.lnb-refract'),
      ink: node.querySelector('.lnb-ink'),
      rimCanvas,
      rim: rimCanvas ? createFixedRimPainter(rimCanvas, 420, CARD_H + 4) : null,
      body: node.querySelector('.lnb-body'),
      when: node.querySelector('.lnb-when'),
      closeBtn: node.querySelector('.lnb-x'),
      prog: node.querySelector('.lnb-prog-bar'),
      ringArc: node.querySelector('.ag-arc'),
    };
    slotEls.set(key, refs);
    drive.flush();
    return { destroy() { slotEls.delete(key); } };
  }

  function bindBar(node) {
    barEl.node = node;
    barEl.rimCanvas = node.querySelector('.lnb-bar-rim');
    barEl.rim = barEl.rimCanvas ? createFixedRimPainter(barEl.rimCanvas, 220, 34) : null;
    drive.flush();
    return { destroy() { barEl.node = null; barEl.rim = null; barEl.rimCanvas = null; } };
  }

  onDestroy(() => {
    clearTimeout(hoverInTimer);
    clearTimeout(hoverOutTimer);
    clearInterval(progTimer);
    for (const g of leaveGuard.values()) clearTimeout(g);
    leaveGuard.clear();
    drive.stop();
  });

  const liveCount = $derived(slots.filter((e) => !e.leaving).length);
  const stackHeight = $derived.by(() => {
    if (!liveCount) return 0;
    if (expanded && liveCount > 1) return liveCount * CARD_H + (liveCount - 1) * GAP + BAR_H;
    return CARD_H + Math.min(2, liveCount - 1) * PEEK_STEP;
  });

  const toneOf = (kind) => (
    kind === 'question' || kind === 'permission' ? 'need'
    : kind === 'error' ? 'err'
    : kind === 'done' ? 'done'
    : 'push'
  );
</script>

{#if slots.length > 0}
  <div class="lnb-wrap i27ink collab-ink" class:dark class:phone role="status" aria-live="polite" aria-label={t('通知')} bind:clientWidth={hostW}>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="lnb-stage" style:width="{cardW}px" style:height="{Math.max(CARD_H, stackHeight)}px"
      onmouseenter={onStageEnter} onmouseleave={onStageLeave}>

      <!-- 展开态微型液态玻璃工具条：桌面浮在展开列表下方右缘，手机居顶右 -->
      <div class="lnb-bar-wrap" bind:clientWidth={barW} use:bindBar>
        <div class="lnb-bar-glass" use:glassRefract={{ w: Math.max(96, barW), h: 28, r: 14, dark, frost: NOTICE_GLASS.frost * 0.85, refraction: NOTICE_GLASS.refraction * 0.85, dispersion: NOTICE_GLASS.dispersion }}></div>
        <div class="lnb-bar-ink" style:background={inkBg}></div>
        <canvas class="lnb-bar-rim" aria-hidden="true"></canvas>
        <div class="lnb-bar-acts">
          <button type="button" class="lnb-bact" onclick={() => setExpanded(false)}>{t('收起')}</button>
          <span class="lnb-bsep" aria-hidden="true"></span>
          <button type="button" class="lnb-bact" onclick={() => { setExpanded(false); clearBanners(); }}>{t('全部清除')}</button>
        </div>
      </div>

      {#each slots as entry (entry.key)}
        {@const item = entry.raw}
        {@const liveIdx = slots.filter((x) => !x.leaving).findIndex((x) => x.key === entry.key)}
        {@const isTop = liveIdx === 0 && !entry.leaving}
        {@const extraCount = isTop && !expanded && liveCount > 1 ? liveCount - 1 : 0}
        <div class="lnb-slot" use:bindSlot={entry.key}
          onmouseenter={() => { if (!phone && canHover && !entry.leaving) { hoveredKey = entry.key; syncTargets(); } }}
          onmouseleave={() => { if (hoveredKey === entry.key) { hoveredKey = null; syncTargets(); } }}>
          <div class="lnb-shadow" aria-hidden="true"></div>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="lnb-card" role="button" tabindex={entry.leaving ? -1 : 0}
            aria-label={t('{title}：{label}，{body}。点按打开', { title: item.title, label: item.label, body: String(item.body || '').replace(/[。.!！?？]+$/, '') })}
            onpointerdown={(e) => onCardDown(e, entry, Math.max(0, liveIdx))}
            onpointermove={(e) => onCardMove(e, entry)}
            onpointerup={(e) => onCardUp(e, entry)}
            onpointercancel={() => onCardCancel(entry)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBanner(item); }
              else if (e.key === 'Escape') { e.preventDefault(); requestDismiss(entry.key, 'fade'); }
            }}>
            <div class="lnb-refract" use:glassRefract={{ w: cardW, h: CARD_H, r: CARD_R, dark, frost: NOTICE_GLASS.frost, refraction: NOTICE_GLASS.refraction, dispersion: NOTICE_GLASS.dispersion }}></div>
            <div class="lnb-ink" style:background={inkBg}></div>
            <canvas class="lnb-rim" aria-hidden="true"></canvas>

            <div class="lnb-body">
              <AgentGlyph agent={item.agent} kind={item.kind} sub={item.sub} {dark} size={38} />
              <div class="lnb-main">
                <div class="lnb-row">
                  <span class="lnb-title" use:fadeOverflow>{item.title}</span>
                  {#if extraCount > 0}
                    <button type="button" class="lnb-more" aria-label={t('展开其余 {n} 条通知', { n: extraCount })}
                      onclick={(e) => { e.stopPropagation(); setExpanded(true); }}>+{extraCount}</button>
                  {/if}
                  <span class="lnb-meta">
                    <span class="lnb-when">{formatWhen(entry.at)}</span>
                    <button type="button" class="lnb-x" tabindex="-1" aria-label={t('关闭通知')}
                      onclick={(e) => { e.stopPropagation(); requestDismiss(entry.key, 'fade'); }}>
                      <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                        <path d="M2.6 2.6 9.4 9.4M9.4 2.6 2.6 9.4" />
                      </svg>
                    </button>
                  </span>
                </div>
                <div class="lnb-desc">
                  <span class="lnb-lbl" data-tone={toneOf(item.kind)}>{item.label}</span><span class="lnb-txt">{item.body}</span>
                </div>
              </div>
            </div>

            {#if isTop}
              <span class="lnb-prog" aria-hidden="true"><i class="lnb-prog-bar" data-kit-live></i></span>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .lnb-wrap {
    position: fixed; z-index: 4100; pointer-events: none;
    left: 10px; right: 10px; top: calc(var(--sat, 0px) + 10px);
    display: flex; justify-content: center;
    -webkit-tap-highlight-color: transparent;
    user-select: none; -webkit-user-select: none;
  }
  .lnb-wrap:not(.phone) {
    left: auto; right: 18px; top: 56px; width: 368px;
    justify-content: flex-end;
  }

  .lnb-stage { position: relative; pointer-events: none; }

  .lnb-bar-wrap {
    position: absolute; right: 2px; top: 0; height: 28px; z-index: 40;
    border-radius: 14px; overflow: hidden;
    display: inline-flex; align-items: center;
    opacity: 0; pointer-events: none;
    -webkit-app-region: no-drag; app-region: no-drag;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .26);
  }
  .lnb-wrap:not(.dark) .lnb-bar-wrap { box-shadow: 0 6px 18px rgba(24, 21, 17, .12), 0 0 0 .5px rgba(29, 27, 24, .08); }
  .lnb-bar-glass, .lnb-bar-ink, .lnb-bar-rim {
    position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  }
  .lnb-bar-rim { z-index: 2; }
  .lnb-bar-acts { position: relative; z-index: 3; display: inline-flex; align-items: center; padding: 0 4px; height: 100%; }
  .lnb-bact {
    height: 22px; padding: 0 10px; border: 0; border-radius: 11px; background: transparent;
    font: inherit; font-size: 12px; font-weight: 500; color: var(--i-label); opacity: .82; cursor: pointer;
  }
  .lnb-bact:hover { opacity: 1; background: var(--i-fill3); }
  .lnb-bsep { width: 1px; height: 11px; background: var(--i-sep); }

  .lnb-slot {
    position: absolute; left: 0; top: 0; width: 100%; height: 74px;
    transform-origin: 50% 0%;
    pointer-events: none;
  }
  .lnb-shadow {
    position: absolute; inset: 0; border-radius: 26px; pointer-events: none; opacity: 0;
    box-shadow: 0 14px 36px rgba(0, 0, 0, .38), 0 3px 10px rgba(0, 0, 0, .22);
  }
  .lnb-wrap:not(.dark) .lnb-shadow {
    box-shadow: 0 12px 30px rgba(24, 21, 17, .13), 0 2px 8px rgba(24, 21, 17, .06), 0 0 0 .5px rgba(29, 27, 24, .08);
  }

  .lnb-card {
    position: relative; width: 100%; height: 100%; border-radius: 26px; overflow: hidden;
    pointer-events: auto; touch-action: none; cursor: pointer; outline: none;
    -webkit-app-region: no-drag; app-region: no-drag;
    color: var(--i-label);
  }
  .lnb-card:focus-visible { outline: 2px solid var(--i-label2); outline-offset: 2px; }

  .lnb-refract, .lnb-ink, .lnb-rim {
    position: absolute; inset: 0; border-radius: inherit; pointer-events: none; opacity: 0;
  }
  .lnb-refract { z-index: 0; }
  .lnb-ink { z-index: 1; }
  .lnb-rim { z-index: 3; }

  .lnb-body {
    position: relative; z-index: 2; width: 100%; height: 100%; box-sizing: border-box;
    display: flex; align-items: center; gap: 11px; opacity: 0;
    padding: 0 15px 0 14px;
  }
  .lnb-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .lnb-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .lnb-title {
    flex: 1; min-width: 0;
    font-size: 14px; font-weight: 600; line-height: 19px; letter-spacing: -.15px;
    white-space: nowrap; overflow: hidden; color: var(--i-label);
  }
  .lnb-more {
    flex: none; height: 18px; padding: 0 6px; border: 0; border-radius: 9px;
    background: var(--i-fill2); color: var(--i-label2);
    font: inherit; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
    cursor: pointer; line-height: 18px;
  }
  .lnb-more:hover { background: var(--i-fill1, rgba(255, 255, 255, .18)); color: var(--i-label); }

  .lnb-meta {
    position: relative; flex: none; min-width: 34px; height: 22px;
    display: flex; align-items: center; justify-content: flex-end;
  }
  .lnb-when {
    font-size: 11.5px; line-height: 16px; color: var(--i-label2); white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .lnb-x {
    position: absolute; right: -2px; top: 0; width: 22px; height: 22px; border: 0; padding: 0;
    border-radius: 50%; display: grid; place-items: center; cursor: pointer;
    background: var(--i-fill2); color: var(--i-label2);
    opacity: 0; pointer-events: none;
  }
  .lnb-x:hover { background: var(--i-fill1, rgba(255, 255, 255, .2)); color: var(--i-label); }

  .lnb-desc {
    font-size: 12.8px; line-height: 17.5px; color: var(--nc-body);
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2;
    overflow: hidden; word-break: break-word;
  }
  .lnb-lbl { font-weight: 600; margin-right: 5px; }
  .lnb-lbl[data-tone='need'] { color: var(--c-need-ink); }
  .lnb-lbl[data-tone='done'] { color: var(--c-done-ink); }
  .lnb-lbl[data-tone='err'] { color: var(--c-err-ink); }
  .lnb-lbl[data-tone='push'] { color: var(--i-label2); }
  .lnb-txt { opacity: .88; }

  .lnb-prog {
    position: absolute; left: 26px; right: 26px; bottom: 2px; height: 1.5px; z-index: 4;
    border-radius: 1px; overflow: hidden; pointer-events: none;
    background: rgba(255, 255, 255, .07);
  }
  .lnb-wrap:not(.dark) .lnb-prog { background: rgba(29, 27, 24, .06); }
  .lnb-prog-bar {
    display: block; width: 100%; height: 100%; transform-origin: 0 50%;
    background: rgba(255, 250, 242, .34);
  }
  .lnb-wrap:not(.dark) .lnb-prog-bar { background: rgba(29, 27, 24, .24); }
</style>
