<script>
  // 录音时盖在输入框位置上的那一条（输入框还在原处占着高度，所以输入栏不动）：
  // 波形从右端那颗小球里一格格流出来、向左走；小球跟着你的音量胀缩；右边是时长。
  // 整条画在一块画布上，由这一个 rAF 循环推（位置、高度、浓淡、小球都在同一帧里算），时长那几个字只在秒数变时滚一位。
  //   enter()        进场：小球先弹出来，一排底点从小球那一侧向左铺开
  //   exit('send')   发出去：柱子从左往右依次落回底点，整条淡掉，小球最后收
  //   exit('cancel') 取消：柱子一起塌下去，底点向小球收回去
  // 左端一句怎么取消（hint：左滑取消 / 左移取消 / Esc 取消）；拖过取消线（armed）时换成「松手取消」，柱子压低变淡，整条跟着手往左带一点。
  // 这两句的浓淡也由同一个循环写（不另起过渡）：它们紧挨着画布，另起的过渡走合成线程，主线程一卡就和波形错开。
  import { onMount, untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { anim, EASE, reduced, roll } from '../../lib/codex/motion.js';
  import { STEP, fmtTime } from '../../lib/codex/voice/level.js';

  let {
    recorder,
    hint = '',            // 左端那句怎么取消
    armed = false,        // 拖过了取消线
    pull = 0,             // 手指往左拖了多少（≤0）
    onlevel = null,       // 每帧报一次即时音量（发送键外的那一圈跟着它）
  } = $props();

  // 这一条的一生只对着一台录音器：挂上时记下，之后宿主把它清掉（发出 / 取消）也不影响退场
  const rec = untrack(() => recorder);
  let lastS = { ms: 0, live: 0, head: 0 };

  let cv = $state(null);
  let timeEl = $state(null);
  let hintA = $state(null), hintB = $state(null), hintIco = $state(null);

  const PITCH = 4, BAR = 2, MIN_H = 2, BALL = 3.5;
  let raf = 0;
  let phase = 'in';        // in | on | out
  let phaseAt = -1;        // 这一段从哪一刻开始（rAF 的时刻）
  let outKind = '';
  let outDone = null;
  let frozen = null;       // 退场时定住的那一帧（录音时刻、音量）
  let last = -1;
  let armK = 0, pullK = 0; // 压低 / 跟手的平滑值
  let shownTime = '';
  let cssW = 0, cssH = 0, dpr = 1;

  const clamp = (v) => Math.min(1, Math.max(0, v));
  const outCubic = (p) => 1 - Math.pow(1 - p, 3);
  const inCubic = (p) => p * p * p;
  const backOut = (p) => { const c = 1.9; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };

  function fit() {
    if (!cv) return;
    const r = cv.getBoundingClientRect();
    const d = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.round(r.width * d), h = Math.round(r.height * d);
    cssW = r.width; cssH = r.height; dpr = d;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  }

  function draw(now) {
    if (!cv || !cssW) return;
    const g = cv.getContext('2d');
    const dt = last < 0 ? 16 : Math.min(600, Math.max(0, now - last));
    last = now;
    if (phaseAt < 0 || Math.abs(now - phaseAt) > 36e5) phaseAt = now;
    const pt = Math.max(0, now - phaseAt);
    const s = frozen || (lastS = rec.sample(now));
    if (!frozen) onlevel?.(s.live);

    // 时长：秒数变了才滚
    const txt = fmtTime(s.ms);
    if (txt !== shownTime && timeEl) { roll(timeEl, txt, { instant: !shownTime }); shownTime = txt; }

    armK += ((armed ? 1 : 0) - armK) * (1 - Math.exp(-dt / 70));
    pullK += (pull - pullK) * (1 - Math.exp(-dt / 45));

    // 各段的总进度
    const inP = phase === 'in' ? clamp(pt / 340) : 1;
    if (phase === 'in' && pt >= 340) { phase = 'on'; phaseAt = now; }
    const send = phase === 'out' && outKind === 'send';
    const cancel = phase === 'out' && outKind === 'cancel';

    const W = cssW, H = cssH, mid = H / 2;
    const ballX = W - BALL - 2;
    const headX = ballX - BALL - 3;                 // 最新一格出现的位置
    const reach = headX;                            // 波形能铺多远
    const maxH = H - 6;
    const color = getComputedStyle(cv).color;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = color;

    const steps = s.ms / STEP;
    const whole = Math.floor(steps), part = steps - whole;
    const n = Math.ceil(reach / PITCH) + 2;
    const shift = pullK * 0.38;

    // 进场 / 取消时底点铺到多远；发送时的「落回」前沿
    const spread = phase === 'in' ? outCubic(inP) * (reach + 40)
      : cancel ? (1 - inCubic(clamp((pt - 70) / 190))) * (reach + 40) : reach + 40;
    const front = send ? clamp(pt / 210) * (reach + 60) : -1;
    const fade = send ? 1 - clamp((pt - 150) / 170) : 1;
    const squash = cancel ? 1 - outCubic(clamp(pt / 130)) : 1;

    for (let k = 0; k < n; k++) {
      const idx = whole - k;
      const x = headX - part * PITCH - k * PITCH;
      if (x < -BAR) break;
      const dist = headX - x;
      let lv = idx < 0 ? 0 : idx >= rec.samples.length ? s.head : rec.samples[idx];
      lv *= squash * (1 - 0.7 * armK);
      let a = clamp((spread - dist) / 40) * clamp(x / 44) * fade * (1 - 0.5 * armK);
      if (k === 0) a *= clamp(part * 2.5);            // 正在形成的那一格从小球里冒出来
      if (front >= 0) lv *= 1 - clamp((front - x) / 56);
      if (a <= 0.004) continue;
      const h = MIN_H + lv * (maxH - MIN_H);
      g.globalAlpha = a;
      g.beginPath();
      g.roundRect(x - BAR / 2 + shift, mid - h / 2, BAR, h, BAR / 2);
      g.fill();
    }

    // 小球：进场弹出来，录着时跟音量胀缩，退场收掉
    let bs = phase === 'in' ? backOut(clamp(pt / 280)) : 1;
    if (send) bs = 1 - inCubic(clamp((pt - 190) / 130));
    if (cancel) bs = 1 - inCubic(clamp((pt - 150) / 110));
    const live = frozen ? frozen.live * (1 - clamp(pt / 120)) : s.live;
    const br = BALL * Math.max(0, bs) * (1 + 0.5 * live * (1 - armK));
    if (br > 0.05) {
      g.globalAlpha = 1 - 0.45 * armK;
      g.beginPath();
      g.arc(ballX + shift, mid, br, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    // 左端那句：进场晚一点淡进来，退场先走；拖过线时两句对换
    const hv = phase === 'in' ? clamp((pt - 120) / 220) : phase === 'out' ? 1 - clamp(pt / 120) : 1;
    if (hintA) hintA.style.opacity = (hv * (1 - armK)).toFixed(3);
    if (hintB) hintB.style.opacity = (hv * armK).toFixed(3);
    if (hintIco) hintIco.style.opacity = (hv * (1 - armK)).toFixed(3);

    if (phase === 'out' && pt >= 330) {
      const f = outDone;
      outDone = null;
      stop();
      f?.();
    }
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    draw(now);
  }
  function stop() { cancelAnimationFrame(raf); raf = 0; }

  export function enter() {
    fit();
    phaseAt = performance.now();     // 各段从调用的那一刻起算（不是第一次回调）：主线程卡一下之后照实际过去的时间补上
    if (reduced()) { phase = 'on'; }
    if (timeEl && !reduced()) anim(timeEl, [{ opacity: 0, transform: 'translateX(5px)' }, { opacity: 1, transform: 'none' }], { dur: 260, ease: EASE.out, delay: 110 });
    if (!raf) raf = requestAnimationFrame(loop);
  }

  /** 退场演完才 resolve（宿主那时再把这一条拿掉）。 */
  export function exit(kind) {
    return new Promise((res) => {
      if (reduced() || !raf) { stop(); res(); return; }
      frozen = { ...lastS };
      phase = 'out';
      outKind = kind;
      phaseAt = performance.now();
      outDone = res;
      onlevel?.(0);
      if (timeEl) anim(timeEl, [{ opacity: 1 }, { opacity: 0 }], { dur: 150, ease: EASE.in, fill: 'forwards', keep: true });
    });
  }

  onMount(() => {
    fit();
    const ro = new ResizeObserver(fit);
    if (cv) ro.observe(cv);
    return () => { ro.disconnect(); stop(); };
  });
</script>

<div class="vx-strip" class:armed role="status" aria-label={t('正在录音')}>
  {#if hint}<span class="vx-hint" aria-hidden="true"><svg viewBox="0 0 12 12" bind:this={hintIco}><path d="M7.4 2.6L4 6l3.4 3.4" /></svg><span class="hs"><span bind:this={hintA}>{hint}</span><span class="b" bind:this={hintB}>{t('松手取消')}</span></span></span>{/if}
  <canvas bind:this={cv}></canvas>
  <span class="vx-time roll" bind:this={timeEl} aria-hidden="true"></span>
</div>

<style>
  .vx-strip { position: absolute; inset: 0; display: flex; align-items: center; gap: 10px; padding: 9px 16px 3px; overflow: hidden; color: var(--fg); }
  canvas { flex: 1; min-width: 0; height: 28px; display: block; color: var(--fg); }
  .vx-time { flex: none; min-width: 2.4em; font: 12.5px/1 var(--mono); font-variant-numeric: tabular-nums; color: var(--fg2); letter-spacing: .01em; }
  .vx-hint { flex: none; display: inline-flex; align-items: center; gap: 2px; font-size: 12.5px; color: var(--fg3); white-space: nowrap; }
  .vx-hint svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; opacity: 0; }
  /* 两句叠在同一处，谁显谁隐由脚本写 */
  .hs { position: relative; display: inline-block; }
  .hs > span { display: inline-block; opacity: 0; }
  .hs > .b { position: absolute; left: 0; top: 0; color: var(--fg); }
  @container cx (max-width: 640px) { .vx-strip { padding: 8px 14px 3px; } }
</style>
