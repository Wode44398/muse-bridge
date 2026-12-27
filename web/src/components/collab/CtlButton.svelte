<script>
  // 全组暂停 / 继续：一枚图形加字的小按钮。主页的详情卡与芯片的卡（inpage/CollabPop）用同一枚，点完在原处变成另一样。
  // ctl = { act: 'pause' | 'resume', busy, run }（lib/collab/groupActs.svelte.js 的 groupCtl）；end：靠右端。
  // 颜色写成带回落的：四个分页里取 --co-*，主页取墨色令牌（同 Row）。
  import Glyph from './inpage/Glyph.svelte';
  import { t } from '../../lib/i18n.js';
  let { ctl, end = false } = $props();
  const resume = $derived(ctl.act === 'resume');
</script>

<button type="button" class="ctl" class:end data-lp-ignore aria-busy={ctl.busy ? 'true' : undefined} disabled={ctl.busy} onclick={ctl.run}>
  <Glyph k={resume ? 'play' : 'pause'} size={13} />{resume ? t('继续全组') : t('暂停全组')}
</button>

<style>
  .ctl { position: relative; flex: none; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 10px 0 8px; border: 0; border-radius: 13px;
         background: var(--co-hover, var(--i-fill4)); color: var(--co-fg2, var(--i-label2)); font: inherit; font-size: 12px; line-height: 16px; font-weight: 500; letter-spacing: 0;
         white-space: nowrap; cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation;
         transition: transform .45s cubic-bezier(.3, 1.4, .45, 1), opacity .2s linear, color .18s linear; }
  /* 触屏：看着 26 高，能按到的有 42 */
  .ctl::after { content: ''; position: absolute; inset: -8px -4px; }
  .end { margin-left: auto; }
  .ctl:active { transform: scale(.95); transition-duration: .09s; }
  .ctl:disabled { opacity: .5; cursor: default; }
  .ctl:focus-visible { outline: 2px solid var(--co-fg2, var(--i-label2)); outline-offset: 1px; }
  @media (hover: hover) and (pointer: fine) { .ctl:hover:not(:disabled) { color: var(--co-fg, var(--i-label)); } }
</style>
