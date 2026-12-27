<script>
  // 高级 › 运行组件：在用的版本、官方最新版、检查更新、更新、撤回。Media Studio 之外的四家共用，状态与文案在 lib/harnessVersion.svelte.js。
  // 平台托管的实例由平台换版本，只留版本，不出动作
  import { onDestroy, untrack } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { canCancel, canUpdate, confirmDetail, currentSub, footText, harnessOf, jobLine, latestSub, latestValue, statusKind } from '../../../lib/harnessVersion.svelte.js';
  import { ActionRow, Act, Ask, Empty, Row } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  let { agent } = $props();
  const h = untrack(() => harnessOf(agent));
  onDestroy(h.watch());
  const st = $derived(h.st), job = $derived(jobLine(st)), foot = $derived(footText(st)), own = $derived(!cx.controlled.includes('update'));
  const kind = $derived(statusKind(st, h.busy)), KIND = { bad: 'err', newer: 'warn' };
  const latest = $derived({ label: t('最新版本'), sub: latestSub(st), value: latestValue(st), tone: KIND[kind] || '', state: h.err ? 'broken' : '', error: h.err });
  let ask = $state.raw(null);
  const update = () => { ask = { q: t('更新 {name} 到 {v}？', { name: st.name, v: st.latest }), t: confirmDetail(st), yes: t('更新'), fn: () => h.update({ sure: true }) }; };
  const acts = $derived([...(canUpdate(st, h.busy) ? [{ id: 'up', text: t('更新到 {v}', { v: st.latest }), onclick: update }] : []),
    { id: 'check', text: t('检查更新'), busy: h.busy === 'check', busyText: t('正在检查…'), off: !!h.busy, onclick: () => h.check() }]);
</script>

{#if st}
  <Row id="{agent}Runtime.current" label={st.name} sub={currentSub(st)} value={st.current || '—'} below={st.path ? path : null} />
  {#snippet path()}<p class="path">{st.path}</p>{/snippet}
  {#if own}
    <!-- 手机上版本号和两个动作排不进一行，动作放到行下 -->
    {#if cx.wide}<ActionRow id="{agent}Runtime.latest" {...latest} {acts} />
    {:else}<Row id="{agent}Runtime.latest" {...latest} below={under} />{/if}
    {#snippet under()}<div class="lk-acts">{#each acts as a (a.id)}<Act busy={a.busy} busyText={a.busyText} disabled={a.off} onclick={a.onclick}>{a.text}</Act>{/each}</div>{/snippet}
    <Ask {ask} onclose={() => (ask = null)} />
    {#if job}<Row label={job.title} sub={job.sub} tone={job.kind === 'bad' ? 'err' : ''} trail={canCancel(st, h.busy) ? undo : null} />{/if}
    {#snippet undo()}<Act onclick={() => h.cancel()}>{tc('settings', '撤回')}</Act>{/snippet}
  {/if}
  {#if foot}<p class="lk-hint foot">{foot}</p>{/if}
{:else if h.gone}<Empty text={t('当前服务器版本不支持此功能')} />
{:else if h.lost}<Row label={t('读取失败')}>{#snippet trail()}<Act onclick={() => h.load()}>{t('重试')}</Act>{/snippet}</Row>
{:else}<Row id="{agent}Runtime.current" loading /><Row id="{agent}Runtime.latest" loading />{/if}

<style>
  .path { font: 12px/17px var(--lk-mono); color: var(--lk-ink3); word-break: break-all; user-select: text; margin-top: -6px !important; padding-bottom: 12px !important; }
  .foot { padding-top: 10px !important; }
</style>
