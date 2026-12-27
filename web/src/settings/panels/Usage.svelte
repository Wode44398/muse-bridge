<script>
  // 用量：成员自己的额度在最上面，下面是四个分页合在一起的用量统计（两套外壳共用一份，这里用它的 look 皮肤）
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import UsageView from '../../components/usage/UsageView.svelte';
  import { Meter } from '../ui.js';
  import { quota, quotaOfServer } from '../adapters/account.svelte.js';
  const rows = $derived(quota());
</script>

<div class="top">
{#if rows.length}
  <div class="quota" role="group" aria-label={t('额度')}>
    {#each rows as r (r.label)}<div><span>{r.label}</span>{#if r.off}<i class="none"></i>{:else}<Meter p={Math.min(1, r.ratio)} hot={r.hot || r.ratio >= .9} on />{/if}<b class:none={r.off} class:lk-warn={r.hot || r.ratio >= .9}>{r.value}</b></div>{/each}
  </div>
  {#if quotaOfServer()}<p class="lk-hint">{t('额度仅限制服务器账号的使用。')}</p>{/if}
{/if}
</div>
<div class="lk-raw"><UsageView variant="look" dark={ui.theme !== 'light'} /></div>

<style>
  /* 上面是标签，不是节名：收掉一节该留的那一段空 */
  .top { margin-top: -16px; }
  .quota { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 7px 30px; padding: 14px 0 15px; border-top: 1px solid var(--lk-line); }
  /* 三行跟着整排对齐：英文里名字折成两行时，几条线仍在一条线上 */
  .quota > div { display: grid; grid-row: span 3; grid-template-rows: subgrid; align-items: end; min-width: 0; max-width: 260px; padding-bottom: 11px; }
  .quota b { align-self: start; }
  .quota span { font-size: 13px; line-height: 18px; color: var(--lk-ink2); }
  /* 没开放的没有量可画：让出线的位置，三行仍对齐 */
  .quota i.none { height: 9px; }
  .quota b.none { color: var(--lk-ink2); }
  .quota b { font-size: 13px; line-height: 18px; font-weight: 400; font-variant-numeric: tabular-nums; }
</style>
