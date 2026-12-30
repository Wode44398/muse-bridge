<script>
  // 开口仪表弹层的下半：上下文窗口（仪表中间的数字）+ 当前所选模型所属分组的额度桶（周限 = 环的填充段、
  // 5 小时 = 指示点；这两行标题前各带一枚小图例，对得上仪表上的哪一笔；选 Gemini 不显 Claude 限额，反之同理，外接模型不显）。
  // 还没发第一条消息时占用条上是预计值；条上的竖条是自动压缩点，主机账号可以拖（lib/agy/context.svelte.js）。
  // 上半是运行模式五档（ModelSheet kind=mode），这里不放按钮。
  import { agy, fallbackAgyCaps, refreshAgyQuota } from '../../lib/agy/store.svelte.js';
  import { groupModels } from '../../lib/agy/logic.js';
  import { agyContextPct, quotaGroupOfModel, quotaBuckets, gaugeQuota, fmtTokens, fmtResetIn, usageLevel } from '../../lib/agy/usage.js';
  import { agyAccLabel, agyPlanPill } from '../../lib/agy/pool-logic.js';
  import { compactPref, loadCompactPref, refreshDraftContext, saveCompactPref, shownContext } from '../../lib/agy/context.svelte.js';
  import { compactHint, knobView, lowestAt } from '../../lib/compactPoint.js';
  import CompactKnob from '../CompactKnob.svelte';
  import { t } from '../../lib/i18n.js';

  const activeModelId = $derived.by(() => {
    const fb = fallbackAgyCaps();
    return agy.model || groupModels(agy.configOptions, fb.models).current;
  });
  const targetGroup = $derived(quotaGroupOfModel(activeModelId));
  const ctx = $derived(shownContext());
  const ctxPct = $derived(agyContextPct(ctx));
  let drag = $state(null);
  const basis = $derived(ctx?.size ? { max: ctx.size, at: ctx.size, on: true } : null);
  const knob = $derived(knobView(basis, compactPref.frac, drag, lowestAt(basis?.max || 0)));
  const hint = $derived(compactHint(basis, knob, { used: ctx?.used, dragging: drag != null, fresh: !!ctx?.draft }));
  // 弹层打开时挂载：新对话取预计占用（换目标、型号、预设时跟着重取），已有对话只取压缩点
  $effect(() => { if (agy.sessionId) loadCompactPref(); else refreshDraftContext(true); });
  const buckets = $derived(quotaBuckets(agy.quota, activeModelId));
  const gq = $derived(gaugeQuota(agy.quota, activeModelId));
  const acct = $derived(agy.quota?.account || null);
  const acctTag = $derived(acct?.label ? [agyAccLabel(acct.label), agyPlanPill(acct.plan)].filter(Boolean).join(' · ') : '');
  const groups = $derived([...new Set(buckets.map((b) => b.group))]);
  const windowName = (b) => (b.window === '5h' ? t('5 小时') : b.window === 'weekly' ? t('每周') : b.window);
  const mark = (b) => (!gq ? '' : b.id === gq.weekly?.id ? 'arc' : b.id === gq.fiveH?.id ? 'dot' : '');
  let now = $state(Date.now());

  $effect(() => {
    const model = activeModelId;
    if (quotaGroupOfModel(model)) refreshAgyQuota({ force: true, model });
    const iv = setInterval(() => { now = Date.now(); }, 30_000);
    return () => clearInterval(iv);
  });
</script>

<div class="us">
  <div class="us-sec">
    <div class="us-head">
      <span class="us-name">{t('上下文窗口')}</span>
      {#if ctxPct != null}
        <span class="us-val {usageLevel(ctxPct)}">{ctx.draft ? t('预计 {v}', { v: ctxPct + '%' }) : ctxPct + '%'}</span>
      {/if}
    </div>
    {#if ctxPct != null}
      <div class="us-meter">
        <div class="us-bar {usageLevel(ctxPct)}"><span style:width="{Math.max(ctxPct, 1.5)}%"></span></div>
        {#if knob.on && compactPref.can}<CompactKnob view={knob} dragging={drag != null} ondrag={(f) => (drag = f)} oncommit={(f) => { drag = null; saveCompactPref(f); }} />{/if}
      </div>
      <div class="us-sub">{fmtTokens(ctx.used)} / {fmtTokens(ctx.size)} tokens</div>
      {#if hint}<div class="us-sub">{hint}</div>{/if}
    {:else}
      <div class="us-sub">{t('暂时无法获取上下文占用。')}</div>
    {/if}
  </div>

  {#if targetGroup}
    <div class="us-sec">
      <div class="us-head">
        <span class="us-name">{t('额度')}</span>
        {#if acctTag}<span class="us-acct">{acctTag}</span>{/if}
      </div>
      {#if buckets.length}
        {#each groups as g (g)}
          <div class="us-group">{g}</div>
          {#each buckets.filter((b) => b.group === g) as b (b.id)}
            <div class="us-row" class:tight={!!mark(b)}>
              <div class="us-head">
                <span class="us-label">
                  {#if mark(b) === 'arc'}
                    <svg class="us-mark" viewBox="0 0 12 12" aria-label={t('仪表填充段')}><path d="M2.2 8.6A4.6 4.6 0 0 1 9.8 3.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
                  {:else if mark(b) === 'dot'}
                    <svg class="us-mark" viewBox="0 0 12 12" aria-label={t('仪表指示点')}><circle cx="6" cy="6" r="2.6" fill="currentColor" /></svg>
                  {/if}
                  {windowName(b)}
                  {#if b.resetAt}<span class="us-reset">· {fmtResetIn(b.resetAt, now)}</span>{/if}
                </span>
                <span class="us-val {usageLevel(b.usedPct)}">{Math.round(b.usedPct)}%</span>
              </div>
              <div class="us-bar {usageLevel(b.usedPct)}"><span style:width="{Math.max(b.usedPct, 1.5)}%"></span></div>
            </div>
          {/each}
        {/each}
      {:else if acct?.kind === 'apikey'}
        <div class="us-sub">{t('按量计费，由 Google 结算')}</div>
      {:else if agy.quota?.error}
        <div class="us-sub">{t('暂时无法获取额度')}</div>
      {:else if Array.isArray(agy.quota?.buckets) && agy.quota.buckets.length > 0}
        <div class="us-sub">{t('当前账号暂无该模型额度')}</div>
      {:else if agy.daemon?.blocked}
        <div class="us-sub">{t('暂无可用账号')}</div>
      {:else}
        <div class="us-sub">{t('正在读取…')}</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .us {
    padding: 2px 0 4px;
  }
  .us-sec {
    padding: 9px 12px 8px;
    border-top: 1px solid var(--ag-divider);
  }
  .us-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .us-name {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ag-on-faint);
    letter-spacing: 0.01em;
  }
  .us-acct {
    font-size: 11.5px;
    color: var(--ag-on-faint);
    max-width: 170px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .us-label {
    font-size: 12px;
    color: var(--ag-on-sub);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .us-val {
    font-size: 12px;
    color: var(--ag-on-sub);
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .us-val.warn { color: var(--ag-warn); }
  .us-val.err { color: var(--ag-err); }
  .us-group {
    margin-top: 9px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ag-on-sub);
  }
  .us-row { margin-top: 6px; }
  .us-reset { color: var(--ag-on-faint); margin-left: 2px; }
  .us-sec > .us-head + .us-bar { margin-top: 7px; }
  /* 压缩点滑块压在条上，上下多留一点给手柄 */
  .us-meter { position: relative; margin: 10px 0 8px; --ck-bar: 4px; --ck-card: var(--ag-pop-bg); --ck-dim: var(--ag-on-faint); --ck-on: var(--ag-on); }
  .us-meter .us-bar { margin-top: 0; }
  .us-bar {
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--ag-on) 10%, transparent);
    overflow: hidden;
    margin-top: 5px;
  }
  .us-bar > span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: color-mix(in srgb, var(--ag-on) 55%, transparent);
  }
  .us-bar.warn > span { background: var(--ag-warn); }
  .us-bar.err > span { background: var(--ag-err); }
  .us-sub {
    margin-top: 4px;
    font-size: 11.5px;
    color: var(--ag-on-faint);
    font-variant-numeric: tabular-nums;
  }
  .us-mark { width: 11px; height: 11px; display: inline-block; vertical-align: -1px; margin-right: 4px; color: var(--ag-on-dim); }
</style>
