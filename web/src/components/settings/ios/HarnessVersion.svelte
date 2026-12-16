<script>
  // 设置（手机 / 网页那套）› 各分页根页底部的「运行组件」组：在用的版本、官方最新版、检查更新、更新、撤回。
  // 状态与文案在 lib/harnessVersion.svelte.js（与桌面那套共用），这里只画；不是主机管理员时整组不出现。
  import { onDestroy } from 'svelte';
  import HarnessGlyph from '../../HarnessGlyph.svelte';
  import { canCancel, canUpdate, currentSub, footText, harnessOf, jobLine, latestSub, latestValue, statusKind } from '../../../lib/harnessVersion.svelte.js';
  import { t, tc } from '../../../lib/i18n.js';

  let { agent } = $props();
  const h = harnessOf(agent);
  const stop = h.watch();
  onDestroy(stop);

  const st = $derived(h.st);
  const job = $derived(jobLine(st));
  const foot = $derived(footText(st));
</script>

{#if st && !h.gone}
  <h2 class="ghead">{t('运行组件')}</h2>
  <div class="ig" data-k="harness">
    <div class="r">
      <span class="r-main hv-top"><span class="r-tx"><span>{st.name}</span>{#if currentSub(st)}<span class="r-sub">{currentSub(st)}</span>{/if}{#if st.path}<span class="r-sub hv-path">{st.path}</span>{/if}</span><span class="r-d num">{st.current || '—'}</span></span>
    </div>
    <div class="r">
      <span class="r-main">
        <span class="r-tx"><span>{t('最新版本')}</span>{#if latestSub(st, h.busy)}<span class="r-sub" class:err={!!st.checkError && h.busy !== 'check'}>{latestSub(st, h.busy)}</span>{/if}</span>
        <span class="r-d num"><HarnessGlyph kind={statusKind(st, h.busy)} /><span>{latestValue(st)}</span></span>
      </span>
    </div>
    {#if job}
      <div class="r">
        <span class="r-main">
          <span class="r-tx"><span>{job.title}</span>{#if job.sub}<span class="r-sub" class:err={job.kind === 'bad'}>{job.sub}</span>{/if}</span>
          {#if canCancel(st, h.busy)}<button class="hv-x" type="button" onclick={() => h.cancel()}>{tc('settings', '撤回')}</button>
          {:else}<HarnessGlyph kind={job.kind} />{/if}
        </span>
      </div>
    {/if}
    {#if canUpdate(st, h.busy)}
      <button class="r" type="button" onclick={() => h.update()}>
        <span class="r-main center"><span class="r-tx accent">{t('更新到 {v}', { v: st.latest })}</span></span>
      </button>
    {/if}
    <button class="r" type="button" disabled={!!h.busy} onclick={() => h.check()}>
      <span class="r-main center"><span class="r-tx accent">{h.busy === 'check' ? t('正在检查…') : t('检查更新')}</span></span>
    </button>
  </div>
  {#if h.err}<p class="gfoot err">{h.err}</p>{/if}
  {#if foot}<p class="gfoot">{foot}</p>{/if}
{/if}

<style>
  @import './kit.css';
  .r-sub.err { color: var(--i-red); }
  .hv-top { align-items: flex-start; }
  .hv-path {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 12px; line-height: 17px; word-break: break-all; user-select: text; -webkit-user-select: text;
  }
  .hv-x {
    flex: none; padding: 3px 12px; border-radius: 999px; border: 0; font: inherit; font-size: 14px; line-height: 20px;
    color: var(--i-accent); background: color-mix(in srgb, var(--i-accent) 12%, transparent); cursor: pointer;
  }
  .hv-x:active { background: color-mix(in srgb, var(--i-accent) 20%, transparent); }
</style>
