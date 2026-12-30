<script>
  // 打开一件视频（方案 §12.2「打开一件 Focus」；图像打开的是工作台 bench/Bench，不走这里）：看 studio.focus。
  // 墙上那张原地放大成焦点（FLIP），底下纸色盖住墙；下面：提示词、mono 元信息（模型 · 宽×高 · 时长 · 用时 · 时间）、
  // 操作（重画 / 下载 / 接着做 / 更多）。视频就地播（简单控件，全屏走查看器）。返回 / Esc / 点空白关闭并飞回墙上原处。
  // 系统返回键由外壳接（浮层 → 焦点 → 挑选态 → 抽屉 → 主页）；Esc 在这里接（上面有浮层时让外壳先关浮层）。
  import { tick, untrack, onDestroy } from 'svelte';
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { layout } from '../../../lib/layout.svelte.js';
  import { openPreview, previewIsOpen, vertexAssetItem as vxItem } from '../../../lib/preview.svelte.js';
  import { studio, mediaSrc, assetDragSrc, closeFocus, rerun, continueActions, modelLabelOf, isActive, jobTiming, jobStateText } from '../../../modules/studio/media.svelte.js';
  import { layerCount } from '../../../modules/studio/layers.js';
  import { saveInPage } from '../../../lib/save.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { edgeFade } from '../../../modules/studio/edge.js';
  import { heal } from '../../../modules/studio/heal.js';
  import { icon } from '../../../modules/studio/icons.js';
  import { RATIO_GUESS, ratioOf } from '../../../modules/studio/masonry.js';
  import { anim, quiet, ease, EIN, EOUT, SPRING, SPRING_SOFT, glyph } from './fx.js';
  import Sources from './Sources.svelte';
  import { mmss, stamp, tookOf } from './when.js';

  let { page, scroller = null, onlift = null, onmenu = null } = $props();

  const compact = $derived(layout.compact);
  let open = $state(null);        // 正在显示的焦点（关闭动画期间 studio.focus 已经清了，它还在）
  let shown = $state(null);       // 正在看的那一件
  let root = $state(), bgEl = $state(), mediaEl = $state(), infoEl = $state(), colW = $state(0), stageH = $state(0);
  let closing = null, opening = null;
  let natural = $state({});       // 作品 id → 高 / 宽（缺宽高时大图加载出来再定）
  let tileSrc = $state('');       // 墙上那张已经加载好的封面：飞起来那一下先用它

  const ratio = $derived(ratioOf(shown?.w, shown?.h) ?? natural[shown?.id] ?? RATIO_GUESS);
  // 输入栏浮在底部（CreateFrame 在 .cf 上写 --cf-dock-h）：大图按「输入栏以上」的高度定，下面的提示词和操作一屏看得到
  let dockH = $state(160);
  // 输入栏长高时 CreateFrame 改写 .cf 上的变量：盯着它的 style 重量
  $effect(() => {
    if (!root) return;
    const read = () => { const v = parseFloat(getComputedStyle(root).getPropertyValue('--cf-dock-h')); if (v > 0 && Math.abs(v - dockH) > 1) dockH = v; };
    untrack(read);
    const cf = root.closest('.cf');
    if (!cf) return;
    const mo = new MutationObserver(read);
    mo.observe(cf, { attributes: true, attributeFilter: ['style'] });
    return () => mo.disconnect();
  });
  const SRCS_H = 90;   // 素材那一行（56 的块 + 角色小字 + 行距）
  const box = $derived.by(() => {
    const maxW = Math.max(120, Math.min(colW || 0, 920));
    const H = stageH || 600;
    const maxH = Math.max(160, Math.min(H * (compact ? 0.52 : 0.62), H - dockH - (compact ? 212 : 234) - (shown?.inputs?.length ? SRCS_H : 0)));
    let w = maxW, h = w * ratio;
    if (h > maxH) { h = maxH; w = h / ratio; }
    return { w: Math.round(w), h: Math.round(h) };
  });

  const tileOf = (id) => (id && scroller ? scroller.querySelector(`.sw-tile[data-asset="${CSS.escape(id)}"]`) : null);
  function onScreen(r) {
    const s = scroller?.getBoundingClientRect();
    return !!(r && r.width && s && r.bottom > s.top + 8 && r.top < s.bottom - 8);
  }

  // —— 开 / 关 ——
  $effect(() => {
    const f = page === 'video' && studio.focus?.page === page && studio.focus.asset ? studio.focus : null;
    const a = f?.asset;
    untrack(() => {
      if (f && !open) begin(f);
      else if (f && open && a && a.id !== shown?.id) {
        open = f; shown = a; tileSrc = '';
        tick().then(() => { if (open === f && !closing) vid?.play().catch(() => {}); });
      }
      else if (!f && open && !closing) end();
    });
  });

  async function begin(f) {
    closing?.cancel?.(); closing = null;
    const tile = tileOf(f.asset.id);
    const img = tile?.querySelector('img');
    tileSrc = img?.complete && img.naturalWidth ? img.currentSrc || img.src : '';
    if (img?.naturalWidth && !ratioOf(f.asset.w, f.asset.h)) natural = { ...natural, [f.asset.id]: img.naturalHeight / img.naturalWidth };
    const from = tile?.getBoundingClientRect();
    open = f; shown = f.asset;
    await tick();
    if (!mediaEl || open !== f) return;
    const still = quiet(root);
    if (from && onScreen(from)) onlift?.(f.asset.id);
    anim(bgEl, [{ opacity: 0 }, { opacity: 1 }], { d: still ? 120 : 220, e: EOUT });
    if (!still && from && onScreen(from)) {
      const to = mediaEl.getBoundingClientRect();
      const sx = from.width / to.width, sy = from.height / to.height;
      opening = anim(mediaEl, [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${sx}, ${sy})` }, { transform: 'none' }], { d: SPRING.ms, e: ease(SPRING) });
    } else if (!still) {
      opening = anim(mediaEl, [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { d: SPRING_SOFT.ms, e: ease(SPRING_SOFT) });
    }
    if (!still && infoEl) [...infoEl.children].forEach((c, i) => anim(c, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { d: SPRING_SOFT.ms, e: ease(SPRING_SOFT), delay: 90 + i * 45, fill: 'backwards' }));
    setTimeout(() => { if (open === f) vid?.play().catch(() => {}); }, still ? 0 : SPRING.ms * 0.6);
  }

  function end() {
    const f = open;
    vid?.pause();
    opening?.cancel(); opening = null;
    const done = () => { if (open === f) { open = null; shown = null; tileSrc = ''; closing = null; onlift?.(''); } };
    if (!mediaEl || quiet(root)) { done(); return; }
    const tile = tileOf(shown?.id);
    const to = tile?.getBoundingClientRect();
    anim(infoEl, [{ opacity: 1 }, { opacity: 0 }], { d: 110, e: EIN, fill: 'forwards' });
    anim(bgEl, [{ opacity: 1 }, { opacity: 0 }], { d: 260, e: EIN, delay: 60, fill: 'forwards' });
    let a;
    if (to && onScreen(to)) {
      onlift?.(shown.id);
      const from = mediaEl.getBoundingClientRect();
      const sx = to.width / from.width, sy = to.height / from.height;
      a = anim(mediaEl, [{ transform: 'none' }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${sx}, ${sy})` }], { d: SPRING_SOFT.ms, e: ease(SPRING_SOFT), fill: 'forwards' });
    } else {
      onlift?.('');
      a = anim(mediaEl, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.96)' }], { d: 180, e: EIN, fill: 'forwards' });
    }
    closing = a;
    if (!a) { done(); return; }
    a.finished.then(done).catch(() => {});
  }
  onDestroy(() => { if (open) onlift?.(''); });
  // Esc 关焦点（系统返回键由外壳接：浮层 → 焦点 → …）。上面还有浮层时让外壳先关浮层；正在输入框里打字时不抢
  function onKey(e) {
    // 核心查看器开在上面（点大图 / 视频全屏）时 Esc 是它的
    if (e.key !== 'Escape' || e.defaultPrevented || !open || closing || layerCount() || previewIsOpen()) return;
    if (studio.focus?.page !== page) return;
    const tg = e.target;
    if (tg?.isContentEditable || tg?.closest?.('input, textarea')) return;
    e.preventDefault();
    closeFocus();
  }

  // 换了一件、比例不同：从旧尺寸弹过去（scale 补，只动 transform）
  let lastBox = null, lastRatio = 0;
  $effect.pre(() => { box; if (mediaEl) lastBox = mediaEl.getBoundingClientRect(); });
  $effect(() => {
    const b = box, r = ratio;
    untrack(() => {
      const was = lastBox, rc = lastRatio && Math.abs(r - lastRatio) > 0.01;
      lastRatio = r;
      if (!rc || !was?.width || !mediaEl || quiet(root) || opening?.playState === 'running') return;
      const now = mediaEl.getBoundingClientRect();
      if (!now.width) return;
      anim(mediaEl, [{ transform: `translate(${was.left - now.left}px, ${was.top - now.top}px) scale(${was.width / now.width}, ${was.height / now.height})` }, { transform: 'none' }], { d: SPRING_SOFT.ms, e: ease(SPRING_SOFT) });
    });
  });

  // —— 视频 ——
  let vid = $state(), vPlaying = $state(false), vMuted = $state(true), vCur = $state(0), vDur = $state(0);
  $effect(() => { shown; untrack(() => { vCur = 0; vDur = Number(shown?.duration) || 0; vPlaying = false; }); });
  function vToggle() { if (!vid) return; vid.paused ? vid.play().catch(() => {}) : vid.pause(); }
  function vSeek(e) {
    const bar = e.currentTarget;
    const go = (ev) => { const r = bar.getBoundingClientRect(); if (vid && vDur) vid.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * vDur; };
    go(e);
    try { bar.setPointerCapture(e.pointerId); } catch {}
    const mv = (ev) => go(ev), up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
    bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  }
  function vFull() { vid?.pause(); openPreview([vxItem(shown, shown.prompt, tc('名词', '生成视频'), 'video')], 0); }

  // —— 点击：就地播 / 停 ——
  function mediaClick(e) {
    if (e.target.closest('.sf-vc')) return;
    vToggle();
  }
  function blank(e) { if (e.target === e.currentTarget || e.target.classList?.contains('sf-col')) closeFocus(); }

  // —— 信息与操作 ——
  const job = $derived(shown?.jobId ? studio.jobs.find((j) => j.id === shown.jobId) : null);
  // 提示词先截几行（长提示词会把元信息和操作挤到输入栏底下，一屏看不到），点一下展开全文；换一件收回去
  let promptOpen = $state(false);
  $effect(() => { shown?.id; untrack(() => { promptOpen = false; }); });
  const bits = $derived(shown ? [
    modelLabelOf(shown),
    shown.w && shown.h ? `${shown.w}×${shown.h}` : '',
    shown.duration || vDur ? mmss(shown.duration || vDur) : '',
    tookOf(job),
    stamp(shown.createdAt),
  ].filter(Boolean) : []);
  const pending = $derived(studio.focus?.pendingId && studio.focus.asset.id === shown?.id ? studio.jobs.find((j) => j.id === studio.focus.pendingId) : null);
  const conts = $derived(shown ? continueActions(shown) : []);
  function download() {
    if (saveInPage(assetDragSrc(shown))) return;
    const el = document.createElement('a');
    el.href = mediaSrc(shown); el.download = String(shown.prompt || 'studio').slice(0, 40);
    document.body.appendChild(el); el.click(); el.remove();
  }
  // 重画是另起一张：关掉焦点，墙最前面开一个新的取景框；模型不在了 rerun 会把参数放回输入栏，说一声
  async function redo() {
    const a = shown;
    closeFocus();
    const r = await rerun(a);
    if (!r?.ok && r?.error) showToast(r.error, r.reused ? undefined : 'err');
  }
</script>

<svelte:window onkeydown={onKey} />

{#if open && shown}
  <div class="sf" class:compact bind:this={root} bind:clientHeight={stageH}>
    <div class="sf-bg" bind:this={bgEl}></div>
    <div class="sf-scroll" use:edgeFade={{ top: 18, bot: 0 }} onclick={blank} role="presentation">
      <div class="sf-col" bind:clientWidth={colW}>
        <div class="sf-media video" bind:this={mediaEl} style:width="{box.w}px" style:height="{box.h}px"
          role="button" tabindex="0" aria-label={vPlaying ? t('暂停') : t('播放')}
          onclick={mediaClick} onkeydown={(e) => { if (e.key === 'Enter') mediaClick(e); }}>
          <img class="sf-poster" src={tileSrc || mediaSrc(shown, 'preview')} alt="" aria-hidden="true" />
          {#key shown.id}
            <video bind:this={vid} src={mediaSrc(shown)} poster={mediaSrc(shown, 'preview')} playsinline loop muted={vMuted} preload="auto"
              use:heal={{ src: mediaSrc(shown) }}
              onplay={() => (vPlaying = true)} onpause={() => (vPlaying = false)}
              ontimeupdate={() => { if (vid) vCur = vid.currentTime || 0; }}
              onloadedmetadata={() => { if (vid && isFinite(vid.duration)) vDur = vid.duration; if (vid?.videoWidth && !ratioOf(shown.w, shown.h)) natural = { ...natural, [shown.id]: vid.videoHeight / vid.videoWidth }; }}></video>
          {/key}
          <div class="sf-vc" role="group" aria-label={t('播放控制')}>
            <button class="sf-vb" type="button" aria-label={vPlaying ? t('暂停') : t('播放')} onclick={vToggle}>{@html icon(vPlaying ? 'pause' : 'play')}</button>
            <div class="sf-bar" role="slider" tabindex="0" aria-label={t('进度')} aria-valuemin="0" aria-valuemax={Math.round(vDur)} aria-valuenow={Math.round(vCur)}
              onpointerdown={vSeek} style="--p:{vDur ? (vCur / vDur) * 100 : 0}%"><i></i></div>
            <span class="mono sf-vtime">{mmss(vCur)} / {mmss(vDur)}</span>
            <button class="sf-vb" type="button" aria-label={vMuted ? t('取消静音') : t('静音')} onclick={() => (vMuted = !vMuted)}>{@html glyph(vMuted ? 'mute' : 'volume')}</button>
            <button class="sf-vb" type="button" aria-label={t('全屏')} onclick={vFull}>{@html glyph('expand')}</button>
          </div>
        </div>

        <div class="sf-info" bind:this={infoEl}>
          {#if shown.prompt}<div class="sf-prompt sel-text" class:open={promptOpen} role="button" tabindex="0" aria-expanded={promptOpen}
            onclick={() => (promptOpen = !promptOpen)} onkeydown={(e) => { if (e.key === 'Enter') promptOpen = !promptOpen; }}>{shown.prompt}</div>{/if}
          <Sources asset={shown} />
          <div class="sf-meta mono">{#each bits as b, i (i)}<span>{b}</span>{/each}</div>
          {#if pending}
            <div class="sf-meta" role="status"><span>{jobStateText(pending)}</span>
              {#if isActive(pending)}{#if jobTiming(pending)}<span>{jobTiming(pending)}</span>{/if}{:else if pending.error}<span>{tr(pending.error)}</span>{/if}
            </div>
          {/if}
          <div class="sf-acts">
            <button class="sf-b" type="button" onclick={redo}>{@html icon('reuse')}<span>{t('重新生成')}</span></button>
            <button class="sf-b" type="button" onclick={download}>{@html icon('download')}<span>{t('下载')}</span></button>
            {#if conts.length}
              <button class="sf-b" type="button" aria-haspopup="menu" onclick={(e) => onmenu?.({ asset: shown, anchor: e.currentTarget, only: 'continue', align: 'start' })}>{@html icon('next')}<span>{t('继续')}</span></button>
            {/if}
            <button class="sf-b icon" type="button" aria-label={t('更多')} title={t('更多')} aria-haspopup="menu" onclick={(e) => onmenu?.({ asset: shown, anchor: e.currentTarget, align: 'start' })}>{@html icon('more')}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
{/if}
