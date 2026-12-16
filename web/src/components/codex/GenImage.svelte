<script>
  // Codex 自带生图（imageGeneration）在一轮正文里的那张图。
  //
  // Codex 开始画时先发一次 item/started（status in_progress，没路径、也没有中间预览），画完 item/completed 带 savedPath，
  // 中间隔十几到几十秒（12-03 实测 13 秒、31 秒）。所以：
  //   在眼前开始的 —— 先摆一块方的占位卡：「正在生成图片」扫光 + 走秒，卡面一道很淡的光斜着慢慢扫过；
  //   图到了 —— 先在卡里不可见地载好，载好才动：外框按图的比例从方块变形成图的大小，卡上的字先淡出，
  //   图从模糊、略放大里「显影」出来；演完把尺寸交还给样式表（之后窗口变窄也跟着缩）。
  //   打开旧线程 / 重连时已经有图 —— 直接摆图，不演。
  //   没生成出来（额度用完、这一轮停在半路）—— 一枚小卡说清楚，不留一块转不完的占位。
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { t } from '../../lib/i18n.js';
  import { codexArtifactUrl, openPreview } from '../../lib/preview.svelte.js';

  let { sid = '', path = '', status = 'run', live = false, failure = null } = $props();

  // 占位卡边长；图的上限跟样式表里 img 的 max-width / max-height 一致，变形的终点才会和交还后的尺寸对上
  const BOX = 240, MAX_W = 360, MAX_H = 320;
  const SETTLE_MS = 760;

  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const phase = $derived(path ? 'img' : status === 'run' && live ? 'wait' : 'fail');
  const src = $derived(path ? codexArtifactUrl(sid, path, { name: baseName(path) }) : '');

  // 挂上时还在画 → 这张要演；已经有图的直接摆
  const develop = untrack(() => !path && status === 'run');
  let el = $state(null);
  let size = $state(null);          // 变形期间钉住的外框尺寸；null = 交给样式表
  let shown = $state(!develop);     // 图已经显出来
  let secs = $state(0);
  let timer = 0;

  const box = $derived(size || (phase === 'wait' || (phase === 'img' && !shown) ? { w: BOX, h: BOX } : null));

  $effect(() => {
    if (phase !== 'wait') return;
    const t0 = Date.now();
    secs = 0;
    const id = setInterval(() => { secs = Math.floor((Date.now() - t0) / 1000); }, 1000);
    return () => clearInterval(id);
  });
  $effect(() => () => clearTimeout(timer));

  function onLoad(e) {
    if (shown) return;
    const img = e.currentTarget;
    const nw = img.naturalWidth || BOX, nh = img.naturalHeight || BOX;
    const avail = Math.min(MAX_W, el?.parentElement?.clientWidth || MAX_W);
    const k = Math.min(1, avail / nw, MAX_H / nh);
    // 外框此刻还是方块（已经画在屏上），换成目标尺寸就是变形的起点；图同时开始显影（样式里晚 90ms 起步）
    size = { w: Math.round(nw * k), h: Math.round(nh * k) };
    shown = true;
    timer = setTimeout(() => { size = null; }, SETTLE_MS);
  }
  // 载不出来就别卡在占位上：按普通图摆，交给浏览器
  function onError() { if (!shown) { size = null; shown = true; } }

  function open() {
    if (!path) return;
    openPreview({ origin: 'codex', id: sid, path, name: baseName(path), kind: 'image' });
  }

  const failText = $derived(
    failure?.type === 'usageLimitExceeded' ? t('图片生成失败：额度已用尽')
      : status === 'run' ? t('图片生成未完成')
        : t('图片生成失败'),
  );
</script>

{#if phase === 'fail'}
  <div class="gi-fail sq">
    <Icon name="image" size={16} />
    <span>{failText}</span>
  </div>
{:else}
  <button
    bind:this={el}
    class="gi sq"
    class:pinned={!!box}
    class:shown
    class:develop
    style:width={box ? box.w + 'px' : null}
    style:height={box ? box.h + 'px' : null}
    onclick={open}
    disabled={!path || !shown}
    title={path || t('正在生成图片')}
  >
    {#if src}<img {src} alt="" decoding="async" onload={onLoad} onerror={onError} />{/if}
    {#if develop && !(shown && !size)}
      <span class="gi-wait" aria-live="polite">
        <span class="gi-light"></span>
        <span class="gi-label">
          <Icon name="image" size={16} />
          <span class="shimmer">{t('正在生成图片')}</span>
        </span>
        <span class="gi-secs">{t('{n} 秒', { n: secs })}</span>
      </span>
    {/if}
  </button>
{/if}

<style>
  .gi {
    position: relative; align-self: flex-start; display: block; padding: 0; --r: 12px; overflow: hidden;
    border: 1px solid var(--line2); background: var(--fill1); box-sizing: content-box;
    transition: width calc(var(--k) * 560ms) var(--ease-out), height calc(var(--k) * 560ms) var(--ease-out), background-color var(--d-4);
  }
  .gi:disabled { cursor: default; }
  .gi:not(:disabled) { cursor: zoom-in; }

  /* 交还给样式表之后：和以前的 .t-gen 一样的上限 */
  .gi img { display: block; max-width: min(100%, 360px); max-height: 320px; }

  /* 钉住尺寸期间：图铺满外框，外框变形时图跟着裁 */
  .gi.pinned img { position: absolute; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; object-fit: cover; }

  /* 演的那张：图先藏着（载好才显影） */
  .gi.develop img { opacity: 0; filter: blur(14px); transform: scale(1.06); }
  .gi.develop.shown img {
    opacity: 1; filter: blur(0); transform: none;
    transition:
      opacity calc(var(--k) * 420ms) var(--ease-out) calc(var(--k) * 90ms),
      filter calc(var(--k) * 720ms) var(--ease-out) calc(var(--k) * 90ms),
      transform calc(var(--k) * 720ms) var(--ease-out) calc(var(--k) * 90ms);
  }
  .gi.develop.shown { background: transparent; }

  .gi-wait {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    color: var(--fg3); font-size: 13px; pointer-events: none;
    /* 只填起点（backwards）：填终点会让动画一直压着 opacity，显影时字的淡出过渡就不起作用、一下子没了 */
    animation: gi-in var(--d-4) var(--ease-out) backwards;
    transition: opacity calc(var(--k) * 180ms) var(--ease-io);
  }
  .gi.shown .gi-wait { opacity: 0; }
  .gi-label { position: relative; display: inline-flex; align-items: center; gap: 6px; }
  .gi-secs { position: relative; font-size: 12px; font-variant-numeric: tabular-nums; opacity: .8; }
  /* 卡面一道很淡的斜光，慢慢扫过：告诉人「还在画」，又不抢回答 */
  .gi-light {
    position: absolute; inset: 0;
    background: linear-gradient(115deg, transparent 35%, var(--fill2) 50%, transparent 65%) 0 0 / 260% 100% no-repeat;
    animation: gi-sweep calc(var(--k) * 2.6s) var(--ease-io) infinite;
  }
  @keyframes gi-sweep { from { background-position: 130% 0; } to { background-position: -30% 0; } }
  @keyframes gi-in { from { opacity: 0; } }

  .gi-fail {
    align-self: flex-start; display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 12px;
    --r: 10px; border: 1px solid var(--line2); color: var(--fg3); font-size: 13px;
    animation: gi-in var(--d-4) var(--ease-out) both;
  }
</style>
