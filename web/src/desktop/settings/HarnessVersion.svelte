<script>
  // 桌面设置 › 各 agent 分区底部的「运行组件」组：在用的版本、官方最新版、检查更新、更新、撤回。
  // 状态与文案在 lib/harnessVersion.svelte.js（与手机 / 网页那套共用），这里只画；不是主机管理员时整组不出现。
  import { onDestroy } from 'svelte';
  import HarnessGlyph from '../../components/HarnessGlyph.svelte';
  import DButton from '../kit/DButton.svelte';
  import DGroup from '../kit/DGroup.svelte';
  import { canCancel, canUpdate, currentSub, footText, harnessOf, jobLine, latestSub, latestValue, statusKind } from '../../lib/harnessVersion.svelte.js';
  import { t, tc } from '../../lib/i18n.js';

  let { agent, highlight = false } = $props();
  const h = harnessOf(agent);
  const stop = h.watch();
  onDestroy(stop);

  const st = $derived(h.st);
  const job = $derived(jobLine(st));
  const foot = $derived(h.err || footText(st));
</script>

{#if st && !h.gone}
  <DGroup label={t('运行组件')} {foot}>
    <div class="drow cr" class:hl={highlight}>
      <span class="cr-tx">
        <span class="cr-t">{st.name}</span>
        {#if currentSub(st)}<span class="cr-s">{currentSub(st)}</span>{/if}
        {#if st.path}<span class="cr-s hv-path sel-text">{st.path}</span>{/if}
      </span>
      <span class="cr-tr"><span class="hv-v sel-text">{st.current || '—'}</span></span>
    </div>
    <div class="drow cr">
      <span class="cr-tx">
        <span class="cr-t">{t('最新版本')}</span>
        {#if latestSub(st, h.busy)}<span class="cr-s" class:bad={!!st.checkError && h.busy !== 'check'}>{latestSub(st, h.busy)}</span>{/if}
      </span>
      <span class="cr-tr">
        <HarnessGlyph kind={statusKind(st, h.busy)} />
        <span class="hv-v">{latestValue(st)}</span>
        {#if canUpdate(st, h.busy)}<DButton size="sm" variant="primary" onclick={() => h.update()}>{t('更新到 {v}', { v: st.latest })}</DButton>{/if}
        <DButton size="sm" disabled={!!h.busy} onclick={() => h.check()}>{h.busy === 'check' ? t('正在检查…') : t('检查更新')}</DButton>
      </span>
    </div>
    {#if job}
      <div class="drow cr">
        <span class="cr-tx">
          <span class="cr-t">{job.title}</span>
          {#if job.sub}<span class="cr-s" class:bad={job.kind === 'bad'}>{job.sub}</span>{/if}
        </span>
        <span class="cr-tr">
          {#if canCancel(st, h.busy)}<DButton size="sm" onclick={() => h.cancel()}>{tc('settings', '撤回')}</DButton>
          {:else}<HarnessGlyph kind={job.kind} />{/if}
        </span>
      </div>
    {/if}
  </DGroup>
{/if}

<style>
  @import './kit.css';
  .hv-v { font-variant-numeric: tabular-nums; }
  .hv-path { font-family: var(--font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 12px; overflow-wrap: anywhere; }
</style>
