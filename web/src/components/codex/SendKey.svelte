<script>
  // Codex 输入栏右下角的发送键：同一颗键的几个样子靠同一条线索串起来，不加颜色、不加光。
  //   none   空着又没在跑、这个型号也不收音频：这一格让出去（0 宽），模型按钮顺势挪到最右
  //   voice  空着又没在跑、型号收音频：四根竖条（Codex 语音键的图标：短、最高、中、最短），没有黑芯，和「+」同一种安静的键
  //   ready  有字 / 正在录：黑芯从中心胀满。竖条变箭头是同一组笔画在变——中间两根并成箭杆，两边两根翻上去成两翼
  //   busy   跑着：停止方块，跟对话里那颗小球同一个节奏呼吸
  //   steer  跑着又打了字：方块压扁成 Codex 的「_」，插话的箭头从横线上画出来
  // 语音只有按住才录：
  //   按下    黑芯开始胀、竖条开始并成箭头（蓄力，就是它要变成的样子）
  //   按满 holdMs  开始录，这颗键此时已经是发送键：松开 = 发出；往左拖过线再松开 = 取消（armed 时黑芯收掉）；键外一圈跟着音量呼吸
  //   没按满就松开（点了一下）  弹回竖条，四根依次跳一下，键上方冒出一句「按住说话」（从键里长出来的同一种黑）
  //   键盘：焦点在这颗键上时按住空格 / 回车同理
  // 让位、黑芯、笔画、提示都由同一个 rAF 里的弹簧推，不走 CSS 过渡：
  // 黑芯走合成线程（transform / opacity 过渡）、笔画变形只能在主线程算的话，主线程一卡两样就错开。
  // 每一下都从当前样子接着走，系统开了「减少动态效果」时只换样子不演。
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { anim, EASE, reduced } from '../../lib/codex/motion.js';
  import { haptic } from '../../lib/codex/feedback.js';

  let {
    deliveryLabel = '',
    st = 'none',           // none | voice | ready | busy | steer
    touch = false,         // 触屏：不写按键提示
    rec = false,           // 正在录（此时 st 是 ready：松开 = 发出这条语音）
    armed = false,         // 按住说话时拖过了取消线
    holdMs = 260,          // 按多久算按住
    onpress = null,        // 点一下：ready = 发送，busy = 停止，steer = 插话（voice 不走这里：点一下只提示）
    onqueue = null,        // 长按 / 右键（只在 steer）：稍后发送
    onholdstart = null,    // 按满了：开始录。参数 'touch' | 'mouse' | 'key'
    onholdmove = null,     //         横向挪了多少（≤0 = 往左）
    onholdend = null,      //         松开（参数 true = 被系统打断）
  } = $props();

  let btn = $state(null);
  let arrow = $state(null);
  let trail = $state(null);
  let stopEl = $state(null);
  let steerIco = $state(null);
  let pressing = $state(false);
  let fly = $state(false);
  let holding = $state(false);
  let charging = $state(false);   // 按着、还没松（蓄力 → 录着）
  let tipText = $state('');       // 键上方那句提示（空 = 不在）

  let coreEl = $state(null);
  let riseEl = $state(null);
  let tipEl = $state(null);
  let l0 = $state(null), l1 = $state(null), l2 = $state(null), l3 = $state(null);
  let launched = false;      // launch() 已经演了「发出去」，状态变成 busy 时别再演一遍
  let steered = false;
  let prev = untrack(() => st);
  let lpTimer = 0;
  let lpFired = false;
  let holdOff = null;
  let via = 'mouse';
  let tipTimer = 0;

  const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘+⏎' : 'Ctrl+⏎';
  const busyish = $derived(st === 'busy' || st === 'steer');
  const label = $derived(
    st === 'steer' ? deliveryLabel || t('插话') : st === 'busy' ? t('停止') : st === 'voice' ? t('语音消息') : rec ? t('发送语音') : t('发送'),
  );
  const title = $derived(
    st === 'steer'
      ? deliveryLabel || (touch ? t('插话 · 长按稍后发送') : t('插话（Enter）：将在本轮下一步读取 · 稍后发送（{key}）', { key: modKey }))
      : st === 'busy' ? t('停止')
      : st === 'voice' ? t('按住说话')
      : rec ? t('松开发送')
      : touch ? t('发送') : t('发送（Enter）'),
  );

  /* ---------------- 让位、黑芯、竖条⇄箭头、提示：四根弹簧，一个 rAF ---------------- */
  //   yield 0 = 让位（0 宽），1 = 在场      宽度、左边距、浓淡、大小、笔画从下面升上来的那几像素
  //   core  0 = 没有黑芯，1 = 胀满
  //   glyph 0 = 竖条，1 = 箭头
  //   tip   0 = 没有提示，1 = 提示在
  // 弹簧同 EASE.snap（回弹 .18、0.34 秒），按固定小步积分：帧间隔忽长忽短轨迹也不变。
  // 起点是「落点变了的那一刻」，不是第一次回调：主线程卡一下之后照实际过去的时间补上，和同在主线程的颜色过渡落在同一刻。
  const K = 494.6, C = 36.47, STEP = 1 / 240;
  // 四根线，各是 [x1, y1, x2, y2]（20 网格）。竖条照官方 voice-regular-16 换算（16 网格的 1.5 粗圆头条 → 这里 1.67 粗的圆头线）；
  // 箭头：第 0、3 根从杆顶到两翼尖，第 1、2 根并成箭杆。每根的第一个端点是「上头」——竖条的上端翻到箭头的杆顶
  const BARS = [[4.44, 7.96, 4.44, 12.04], [8.28, 4.07, 8.28, 15.93], [12.1, 6.11, 12.1, 13.52], [15.93, 8.51, 15.93, 11.49]];
  const ARROW = [[10, 5, 5.3, 9.7], [10, 5.2, 10, 15.4], [10, 5.2, 10, 15.4], [10, 5, 14.7, 9.7]];
  const SW_BARS = 1.67, SW_ARROW = 2;
  const sp = { g: 1, gv: 0, gt: 1, c: 0, cv: 0, ct: 0, y: 0, yv: 0, yt: 0, p: 0, pv: 0, pt: 0 };
  let spRaf = 0, spLast = 0, spInit = false;
  let ripAt = -1, ripAmp = 0;      // 四根依次跳一下：从哪一刻起、跳多高（网格单位）
  const RIP_GAP = 70, RIP_LEN = 360;
  const mix = (a, b, k) => a + (b - a) * k;
  const f2 = (v) => v.toFixed(2);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  function paintKey(now = 0) {
    const g = sp.g, c = Math.max(0, sp.c), y = sp.y, yc = clamp01(y), tp = clamp01(sp.p);
    if (btn) {
      btn.style.width = `calc(var(--cx-send-size) * ${Math.max(0, y).toFixed(4)})`;
      btn.style.marginLeft = (-4 * (1 - yc)).toFixed(2) + 'px';
      btn.style.opacity = Math.min(1, yc * 1.8).toFixed(3);
      btn.style.scale = (0.5 + 0.5 * yc).toFixed(4);
    }
    if (riseEl) riseEl.style.translate = `0 ${((1 - yc) * 7).toFixed(2)}px`;
    if (coreEl) {
      coreEl.style.transform = `scale(${(0.42 + 0.58 * c).toFixed(4)})`;
      coreEl.style.opacity = Math.min(1, c / 0.3).toFixed(3);
    }
    if (tipEl) {
      tipEl.style.opacity = Math.min(1, tp * 1.5).toFixed(3);
      tipEl.style.translate = `0 ${((1 - tp) * 6).toFixed(2)}px`;
      tipEl.style.scale = (0.9 + 0.1 * sp.p).toFixed(4);
    }
    if (!l0) return;
    const sw = f2(mix(SW_BARS, SW_ARROW, clamp01(g)));
    const els = [l0, l1, l2, l3];
    for (let i = 0; i < 4; i++) {
      const a = BARS[i], b = ARROW[i];
      // 跳一下：这一根在自己的时刻上下各长出一点（只在竖条的样子里）
      let hop = 0;
      if (ripAt >= 0) {
        const ph = (now - ripAt - i * RIP_GAP) / RIP_LEN;
        if (ph > 0 && ph < 1) hop = ripAmp * Math.sin(Math.PI * ph) * (1 - clamp01(g));
      }
      els[i].setAttribute('d', `M${f2(mix(a[0], b[0], g))} ${f2(mix(a[1] - hop, b[1], g))}L${f2(mix(a[2], b[2], g))} ${f2(mix(a[3] + hop, b[3], g))}`);
      // 线宽写在 style 上：theme.css 给 .send svg path 定了 stroke-width，样式表压得过属性、压不过行内样式
      els[i].style.strokeWidth = sw;
    }
  }

  const near = (v, tg, vel) => Math.abs(v - tg) < 5e-4 && Math.abs(vel) < 5e-3;
  function spTick(now) {
    // rAF 给的时刻和 performance.now() 理应同一根轴；差得离谱（个别壳里不同轴）就按一帧算
    let dt = (now - spLast) / 1000;
    if (!(dt >= 0)) dt = 0; else if (dt > 5) dt = 1 / 60; else if (dt > 0.6) dt = 0.6;
    spLast = now;
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      sp.gv += (-K * (sp.g - sp.gt) - C * sp.gv) * h; sp.g += sp.gv * h;
      sp.cv += (-K * (sp.c - sp.ct) - C * sp.cv) * h; sp.c += sp.cv * h;
      sp.yv += (-K * (sp.y - sp.yt) - C * sp.yv) * h; sp.y += sp.yv * h;
      sp.pv += (-K * (sp.p - sp.pt) - C * sp.pv) * h; sp.p += sp.pv * h;
    }
    if (ripAt >= 0 && (Math.abs(now - ripAt) > 36e5 || now - ripAt > RIP_LEN + 3 * RIP_GAP)) ripAt = -1;
    const rest = ripAt < 0 && near(sp.g, sp.gt, sp.gv) && near(sp.c, sp.ct, sp.cv) && near(sp.y, sp.yt, sp.yv) && near(sp.p, sp.pt, sp.pv);
    if (rest) { sp.g = sp.gt; sp.c = sp.ct; sp.y = sp.yt; sp.p = sp.pt; sp.gv = sp.cv = sp.yv = sp.pv = 0; }
    paintKey(now);
    if (rest) {
      spRaf = 0;
      if (sp.pt === 0 && tipText) tipText = '';      // 提示收完了才把它拿掉
      return;
    }
    spRaf = requestAnimationFrame(spTick);
  }

  // 从竖条让位（换到了不收音频的型号）：走完之前这颗键还是竖条的样子（颜色、没有底）
  let ghostVoice = $state(false);
  let preSt = untrack(() => st);
  $effect.pre(() => {
    const cur = st;
    untrack(() => {
      if (cur !== 'none') ghostVoice = false; else if (preSt === 'voice') ghostVoice = true;
      preSt = cur;
    });
  });

  let yLag = 0;
  function kick() {
    if (spRaf) return;
    if (ripAt >= 0 || sp.g !== sp.gt || sp.c !== sp.ct || sp.y !== sp.yt || sp.p !== sp.pt) { spLast = performance.now(); spRaf = requestAnimationFrame(spTick); } else paintKey();
  }

  // 每个样子的落点：让位时不在场；竖条没有黑芯（按着时先朝发送键变过去）；有字 / 录着 / 跑着都是黑芯 + 箭头（跑着时箭头被停止方块盖住）；拖过取消线时黑芯收掉
  let lastSt = untrack(() => st);
  $effect(() => {
    const cur = st;
    const charge = charging;
    // 让位时笔画不动（要么已经看不见，要么正要走——竖条就以竖条的样子走）
    const gt = cur === 'voice' ? (charge ? 1 : 0) : cur === 'none' ? untrack(() => sp.gt) : 1;
    const ct = cur === 'ready' ? (rec && armed ? 0 : 1) : cur === 'busy' || cur === 'steer' ? 1 : cur === 'voice' && charge ? 1 : 0;
    const yt = cur === 'none' ? 0 : 1;
    void coreEl; void l0; void btn;
    untrack(() => {
      const from = lastSt;
      lastSt = cur;
      sp.gt = gt; sp.ct = ct;
      clearTimeout(yLag);
      if (!spInit || reduced()) { spInit = true; sp.yt = yt; sp.g = gt; sp.c = ct; sp.y = yt; sp.gv = sp.cv = sp.yv = 0; paintKey(); return; }
      // 一轮收尾回到竖条、或从让位里长出来：这时笔画看不见（被停止方块盖着 / 0 宽），直接换成要的那一种，不在众目睽睽下变形
      if ((from === 'busy' || from === 'steer' || from === 'none') && from !== cur) { sp.g = gt; sp.gv = 0; }
      // 换型号带来的让位 / 回来（竖条 ⇄ 没有）晚半拍：先让模型按钮上的名字滚完，这颗键再走 / 再来。
      // 名字逐字滚动走合成线程，键的宽度由这里的弹簧推（会带着模型按钮横移）——两样同时动，主线程一卡就错开
      const swap = (from === 'voice' && cur === 'none') || (from === 'none' && cur === 'voice');
      if (swap) yLag = setTimeout(() => { sp.yt = yt; if (yt) drawWings(60); kick(); }, 480);
      else sp.yt = yt;
      kick();
    });
  });
  $effect(() => () => { cancelAnimationFrame(spRaf); clearTimeout(yLag); clearTimeout(tipTimer); });

  /** 四根竖条依次跳一下（鼠标移上来、点了一下没按住时）。 */
  function ripple(amp) {
    if (reduced()) return;
    ripAt = performance.now();
    ripAmp = amp;
    kick();
  }

  function hideTip() {
    clearTimeout(tipTimer);
    if (!tipText) return;
    sp.pt = 0;
    kick();
  }

  /** 键上方冒出一句提示，过一会儿自己收（点了一下没按住：「按住说话」；录得太短由输入栏来叫）。 */
  export function nudge(text) {
    tipText = text;
    sp.pt = 1;
    if (reduced()) { sp.p = 1; }
    clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, 1900);
    ripple(2.2);
    haptic('tick');
    kick();
  }

  function scaleOf(el) {
    try {
      const tf = getComputedStyle(el).transform;
      if (!tf || tf === 'none') return 1;
      const m = new DOMMatrixReadOnly(tf);
      return Math.hypot(m.a, m.b) || 1;
    } catch { return 1; }
  }

  // 两翼从杆顶同时画出来（两条翼各自 pathLength=1）
  function drawWings(delay = 0) {
    if (!arrow) return;
    for (const p of arrow.querySelectorAll('.ah')) anim(p, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { dur: 220, ease: EASE.out, delay });
  }

  // 一轮收尾、输入框空着、型号收音频：竖条从下面升回来、两边两根画出来（笔画这时已经直接换成竖条，见上面的落点）
  function voiceBack(delay = 110) {
    anim(arrow, [{ transform: 'translateY(7px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { dur: 380, ease: EASE.pop, delay });
    drawWings(delay + 90);
  }

  // 停止方块从中心转正长出来（别处发起的轮接上时、排队的那条开跑时）
  function popStop() {
    anim(stopEl, [{ transform: 'scale(0) rotate(-30deg)', opacity: 0 }, { transform: 'scale(1) rotate(0)', opacity: 1 }], { dur: 460, ease: EASE.pop });
    anim(btn, [{ transform: 'scale(.9)' }, { transform: 'scale(1.04)', offset: 0.4 }, { transform: 'scale(1)' }], { dur: 380, ease: EASE.out });
  }

  // 一轮收尾、输入框空着：方块从它此刻呼吸到的大小缩没，键随即收回 0 宽
  function shrinkStop() {
    const sc = scaleOf(stopEl);
    anim(stopEl, [{ transform: `scale(${sc})`, opacity: 1 }, { transform: 'scale(.3)', opacity: 0 }], { dur: 150, ease: EASE.in });
  }

  // 一轮收尾、输入框里有字：方块缩没，箭头落回来
  function landFx() {
    const sc = scaleOf(stopEl);
    anim(stopEl, [{ transform: `scale(${sc})`, opacity: 1 }, { transform: 'scale(.3)', opacity: 0 }], { dur: 140, ease: EASE.in });
    anim(arrow, [{ transform: 'translateY(9px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], { dur: 380, ease: EASE.pop, delay: 90 });
  }

  function morph(from, to) {
    const k = from + '>' + to;
    if (to === 'busy' && from === 'ready') { if (launched) { launched = false; return; } popStop(); return; }
    if (to === 'busy' && from === 'steer') { steered = false; return; }   // 插话发出去那一下 steerFly 已演；或字删了，CSS 收回成方块
    if (to === 'busy' || (to === 'steer' && from !== 'busy')) { popStop(); return; }
    if (k === 'none>ready') { drawWings(120); return; }   // 让位 → 发送：键由弹簧长出来（见上），这里只把两翼画出来（none>voice 的在晚半拍的那一下里画）
    if (to === 'voice' && (from === 'busy' || from === 'steer')) { shrinkStop(); voiceBack(); return; }   // 一轮收尾：方块缩没，竖条升回来
    if (to === 'none' && (from === 'busy' || from === 'steer')) { shrinkStop(); return; }
    if (to === 'ready' && (from === 'busy' || from === 'steer')) { landFx(); return; }
    // voice ⇄ ready：竖条和箭头是同一组笔画，由弹簧推（见上），这里不用另演
  }

  $effect(() => {
    const s = st;
    const p = prev;
    prev = s;
    if (p === s || !btn) return;
    if (reduced()) { launched = steered = false; return; }
    untrack(() => morph(p, s));
  });

  /** 发出去：箭头从圆顶穿出去（键是圆形裁切，箭头不淡出、直接出画），带一道残影；停止方块从中心转正长出来。 */
  export function launch() {
    if (reduced() || !btn) return;
    launched = true;
    anim(arrow, [{ transform: 'translateY(1.6px)', opacity: 1 }, { transform: 'translateY(-24px)', opacity: 1 }], { dur: 210, ease: EASE.in });
    anim(trail, [{ opacity: 0, transform: 'translateY(6px) scaleY(.2)' }, { opacity: 0.5, transform: 'translateY(-2px) scaleY(1)', offset: 0.45 }, { opacity: 0, transform: 'translateY(-16px) scaleY(.4)' }], { dur: 280, ease: EASE.out, delay: 30 });
    anim(stopEl, [{ transform: 'scale(0) rotate(-30deg)', opacity: 0 }, { transform: 'scale(1) rotate(0)', opacity: 1 }], { dur: 460, ease: EASE.pop, delay: 130 });
    anim(btn, [{ transform: 'scale(.9)' }, { transform: 'scale(1.04)', offset: 0.4 }, { transform: 'scale(1)' }], { dur: 380, ease: EASE.out });
    // 万一这一下没发出去（被拦下），别让下一次变成 busy 时少演一遍
    setTimeout(() => { launched = false; }, 600);
  }

  /** 插话发出去：箭头从「_」上射出圆顶，横线留在原地，随后长回停止方块。 */
  export function steerFly() {
    if (reduced() || !steerIco) return;
    steered = true;
    fly = true;
    const paths = [...steerIco.querySelectorAll('path')];
    const a = anim(steerIco, [{ transform: 'translateY(1.6px)' }, { transform: 'translateY(-22px)' }], { dur: 200, ease: EASE.in, keep: true });
    const reset = () => {
      paths.forEach((p) => { p.style.transition = 'none'; p.style.strokeDashoffset = '1'; });
      try { a?.cancel(); } catch {}
      fly = false;
      requestAnimationFrame(() => paths.forEach((p) => { p.style.transition = ''; p.style.strokeDashoffset = ''; }));
    };
    if (a) a.finished.then(reset, () => { fly = false; });
    else reset();
    setTimeout(() => { steered = false; }, 600);
  }

  /** 键盘发的：屏幕上也按一下（先收，90ms 后再做 then）。 */
  export function press(then) {
    if (reduced()) { then?.(); return; }
    pressing = true;
    setTimeout(() => { pressing = false; then?.(); }, 90);
  }

  export function rect() {
    return btn?.getBoundingClientRect() || null;
  }

  /** 录着时每帧报一次音量：键外那一圈的粗细跟着走（写的是自定义属性，圈本身不挂过渡）。 */
  export function level(v) {
    btn?.style.setProperty('--lv', (Math.max(0, Math.min(1, v)) || 0).toFixed(3));
  }

  function clearLp() { clearTimeout(lpTimer); lpTimer = 0; }

  /* ---------------- 按住才录 ---------------- */
  function beginCharge(how, e) {
    if (charging || holding) return;
    hideTip();
    via = how;
    charging = true;
    lpFired = false;
    const go = () => { lpTimer = 0; if (charging) startHold(e); };
    if (holdMs <= 0) go(); else lpTimer = setTimeout(go, holdMs);
  }
  function startHold(e) {
    holding = true;
    lpFired = true;
    onholdstart?.(via);
    if (via === 'key' || !e) return;
    const x0 = e.clientX, id = e.pointerId;
    try { btn?.setPointerCapture(id); } catch {}      // 鼠标拖出窗口也收得到松开
    const mv = (ev) => { if (ev.pointerId === id) onholdmove?.(Math.min(0, ev.clientX - x0)); };
    const up = (ev) => { if (ev.pointerId === id) endCharge(ev.type === 'pointercancel'); };
    holdOff = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      try { btn?.releasePointerCapture(id); } catch {}
      holdOff = null;
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  function endCharge(cut = false) {
    if (holding) {
      holdOff?.();
      holding = false;
      charging = false;
      onholdend?.(cut);
      return;
    }
    if (!charging) return;
    // 没按满就松开：弹回去，提示要按住
    clearLp();
    charging = false;
    if (!cut) nudge(t('按住说话'));
  }
  // 按着的工夫里这颗键不再是语音键了（开始打字、这一轮被别处占了）：没按满的直接作罢
  $effect(() => {
    if (st !== 'voice' && untrack(() => charging && !holding)) untrack(() => { clearLp(); charging = false; });
    if (st !== 'voice') untrack(hideTip);
  });

  function onDown(e) {
    if (e.button !== 0 || st === 'none') return;
    if (st === 'voice') {            // 不做「按下缩一下」：蓄力本身就是按下的反馈
      if (onholdstart) beginCharge(e.pointerType === 'touch' ? 'touch' : 'mouse', e);
      return;
    }
    pressing = true;
    lpFired = false;
    clearLp();
    if (st === 'steer' && onqueue) {
      lpTimer = setTimeout(() => {
        lpTimer = 0;
        lpFired = true;
        pressing = false;
        haptic('tick');
        onqueue();
      }, 450);
    }
  }
  function onUp() {
    if (charging && !holding) { endCharge(); return; }
    if (!holding) clearLp();
  }
  function onLeave(e) {
    pressing = false;
    if (holding) return;
    // 没按满就移开 / 被系统打断：作罢，不提示
    if (charging) { if (e?.type === 'pointercancel' || via !== 'key') endCharge(true); return; }
    clearLp();
  }
  function onClick(e) {
    pressing = false;
    if (st === 'voice' || holding || rec) {
      // 点一下不录。指针的那一下在松开时已经提示过；这里只管没有指针的点击（读屏、脚本）
      if (st === 'voice' && e.detail === 0 && !charging && !lpFired) nudge(t('按住说话'));
      lpFired = false;
      return;
    }
    clearLp();
    if (lpFired) { lpFired = false; return; }
    if (st === 'none') return;
    onpress?.(st);
  }
  // 键盘：焦点在这颗键上时，按住空格 / 回车 = 按住说话
  const holdKey = (e) => e.key === ' ' || e.key === 'Enter';
  function onKeyDown(e) {
    if (!holdKey(e) || !(st === 'voice' || charging || holding)) return;
    e.preventDefault();
    if (!e.repeat && st === 'voice' && onholdstart) beginCharge('key', null);
  }
  function onKeyUp(e) {
    if (!holdKey(e) || via !== 'key' || !(charging || holding)) return;
    e.preventDefault();
    endCharge();
  }
  function onEnter(e) {
    if (st === 'voice' && e.pointerType === 'mouse' && !charging && !tipText) ripple(1.5);
  }
  function onContext(e) {
    // 触屏长按也会来一次 contextmenu：不弹系统菜单
    if (st === 'voice' || holding || rec) { e.preventDefault(); return; }
    if (st !== 'steer' || !onqueue) return;
    e.preventDefault();
    if (lpFired) return;
    clearLp();
    pressing = false;
    lpFired = !!touch;      // 触屏长按也会来一次 contextmenu：松手那一下不算点
    onqueue();
  }

  $effect(() => () => { clearLp(); holdOff?.(); });
</script>

<button
  bind:this={btn}
  type="button"
  class="send"
  class:voice={st === 'voice' || (st === 'none' && ghostVoice)}
  class:ready={st === 'ready'}
  class:busy={busyish}
  class:steer={st === 'steer'}
  class:press={pressing}
  class:charge={charging && st === 'voice'}
  class:talk={rec}
  class:armed={rec && armed}
  class:fly
  data-idle={st === 'none' ? 'none' : undefined}
  aria-label={label}
  aria-hidden={st === 'none' ? 'true' : undefined}
  tabindex={st === 'none' ? -1 : undefined}
  {title}
  onpointerdown={onDown}
  onpointerup={onUp}
  onpointerleave={onLeave}
  onpointercancel={onLeave}
  onpointerenter={onEnter}
  onkeydown={onKeyDown}
  onkeyup={onKeyUp}
  onclick={onClick}
  oncontextmenu={onContext}
>
  <span class="core" bind:this={coreEl}></span>
  <span class="trail" bind:this={trail}></span>
  <!-- 箭头和竖条是同一组四根线：第 0、3 根 = 两翼 ⇄ 两边的短条，第 1、2 根 = 箭杆 ⇄ 中间两根 -->
  <svg class="arrow" bind:this={arrow} viewBox="0 0 20 20" aria-hidden="true"><g bind:this={riseEl}><path class="ah" pathLength="1" bind:this={l0} /><path bind:this={l1} /><path bind:this={l2} /><path class="ah" pathLength="1" bind:this={l3} /></g></svg>
  <span class="stop" bind:this={stopEl}></span>
  <svg class="steer-ico" bind:this={steerIco} viewBox="0 0 20 20" aria-hidden="true"><path class="sh" pathLength="1" d="M10 13.2V5.6"/><path class="hd" pathLength="1" d="M10 5.3L6.2 9.1"/><path class="hd" pathLength="1" d="M10 5.3L13.8 9.1"/></svg>
</button>
{#if tipText}<span class="vx-tip" bind:this={tipEl} role="status">{tipText}</span>{/if}

<style>
  /* 让位（宽度、左边距、浓淡、大小）由脚本里的弹簧每帧写，这几样上不挂 CSS 过渡。
     宽度 / 边距（主线程）和浓淡 / 缩放（合成线程）各走各的过渡的话，主线程一卡两样就错开。大小写在 scale 上，不占 transform（按下、回弹还用它）。
     键外那一圈（box-shadow）平时不带过渡，只有鼠标悬停时才淡入：录着时它由脚本每帧写粗细，录完要在同一帧没掉 */
  :global(.cx .comp-bar .send) {
    -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; touch-action: manipulation;
    background: transparent;
    transition: transform calc(var(--k) * 260ms) var(--ease-out), box-shadow 0s, color var(--d-3), background-color var(--d-2);
  }
  :global(.cx .comp-bar .send.press) { transition-duration: calc(var(--k) * 80ms), 0s, var(--d-3), var(--d-2); }
  @media (hover: hover) and (pointer: fine) {
    :global(.cx .comp-bar .send:hover:not(.talk)) { transition-duration: calc(var(--k) * 260ms), var(--d-2), var(--d-3), var(--d-2); }
  }
  :global(.cx .comp-bar .send[data-idle="none"]) { pointer-events: none; }
  :global(.cx .comp-bar .send .arrow .ah) { stroke-dasharray: 1 1; stroke-dashoffset: 0; }

  /* ---------------- 语音 ---------------- */
  /* 黑芯与笔画由脚本每帧写（见上面的弹簧）：这两样上不挂 CSS 过渡，否则每帧都在追上一帧。
     键自己不铺底色（theme.css 的那圈灰一直被黑芯盖着）：竖条没有底，底色要是跟着淡入，又是一样和弹簧不同步的东西 */
  :global(.cx .comp-bar .send .core) { transition: none; }

  :global(.cx .comp-bar .send.voice) { color: var(--fg2); cursor: pointer; touch-action: none; }
  :global(.cx .comp-bar .send.talk) { touch-action: none; }
  @media (hover: hover) and (pointer: fine) {
    :global(.cx .comp-bar .send.voice:hover) { background: var(--fill3); color: var(--fg); }
  }
  /* 按着（蓄力）：笔画的颜色跟着黑芯换过去 */
  :global(.cx .comp-bar .send.voice.charge) { color: var(--btn-fg); background: transparent; }

  /* 录着：键外一圈跟着音量呼吸（--lv 由脚本每帧写） */
  :global(.cx .comp-bar .send.talk) { box-shadow: 0 0 0 calc(2.5px + var(--lv, 0) * 6px) var(--fill3); }
  /* 拖过取消线：黑芯收掉（脚本推），箭头留成一枚淡的线稿（松手不会发） */
  :global(.cx .comp-bar .send.talk.armed) { color: var(--fg3); }

  /* 提示：从键上方冒出来的一小块，和黑芯同一种黑（像是从键里长出来的），尖角对着键的正中。浓淡、位移、大小由脚本推 */
  .vx-tip {
    position: absolute; z-index: 3; right: 6px; bottom: 47px; height: 26px; padding: 0 10px;
    display: inline-flex; align-items: center; border-radius: 13px;
    background: var(--btn); color: var(--btn-fg); font-size: 12.5px; line-height: 1; white-space: nowrap;
    pointer-events: none; opacity: 0; transform-origin: calc(100% - 18px) 100%;
  }
  .vx-tip::after { content: ''; position: absolute; right: 14px; bottom: -3px; width: 8px; height: 8px; border-radius: 1.5px; background: inherit; transform: rotate(45deg); }
</style>
