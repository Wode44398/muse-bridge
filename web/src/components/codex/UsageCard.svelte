<script>
  // 上下文与额度卡（锚在托盘右端的上下文环上）。环只管「看」，卡里写明白：
  //   上下文：条 + 已用 / 共多少 + 百分比（打开时条从 0 长到当前值、数字从 0 滚上来）+ 「压缩上下文」键；
  //           压的时候键原地转圈，压完被腾出来的那一截留一道淡影慢慢褪掉，键变成「已压缩」，片刻后卡片自己收起；
  //           还没发第一条消息时条上是预计占用；条上的竖条是自动压缩点，管理员可以拖（lib/codex/context.svelte.js）；
  //   额度：  这条线程所属号的 5 小时 / 每周窗口（剩多少、何时重置）+ 在用的号 +「换号」（管理员）。
  // 读不到额度就直说，不弹提示条。
  import { tick, untrack } from 'svelte';
  import { t, tc, isEn } from '../../lib/i18n.js';
  import { codex, current, loadUsage, isAdmin } from '../../lib/codex/store.svelte.js';
  import { cxPop, closePop, openPop } from '../../lib/codex/ui.svelte.js';
  import { anim, EASE, roll, reduced } from '../../lib/codex/motion.js';
  import { haptic } from '../../lib/codex/feedback.js';
  import { accLabel, planLabel, visibleCodexAccounts, whoseLabel } from '../../lib/codex/settings-logic.js';
  import { fmtTok, quotaRows } from '../../lib/codex/picker/format.js';
  import { compaction, startCompact, clearCompaction } from '../../lib/codex/picker/compact.svelte.js';
  import { compactBasisOf, compactPref, loadCompactPref, refreshDraftContext, saveCompactPref, shownContext } from '../../lib/codex/context.svelte.js';
  import { compactHint, knobView, lowestAt } from '../../lib/compactPoint.js';
  import CompactKnob from '../CompactKnob.svelte';
  import Popover from './Popover.svelte';
  import Icon from './Icon.svelte';

  const open = $derived(cxPop.id === 'usage');
  const thread = $derived(current());
  const ctx = $derived(shownContext());
  const pct = $derived(ctx ? Math.round(ctx.pct) : 0);
  const mine = $derived(!!thread.id && compaction.id === thread.id);
  const phase = $derived(mine ? compaction.phase : '');
  const freed = $derived(mine && phase === 'ok' && compaction.before && compaction.after
    ? Math.max(0, compaction.before.used - compaction.after.used) : 0);

  const usage = $derived(codex.usage);
  const rows = $derived(quotaRows(usage));
  const accounts = $derived(Array.isArray(codex.pool?.accounts) ? codex.pool.accounts : []);
  const acct = $derived(accounts.find((a) => a.id === codex.usageAccount) || null);
  const acctText = $derived(acct ? [whoseLabel(codex.pool, acct), accLabel(acct), planLabel(acct.plan)].filter(Boolean).join(' · ') : '');
  const canSwitch = $derived(isAdmin() && visibleCodexAccounts(accounts, codex.pool?.activeId).length > 1);

  let drag = $state(null);
  const basis = $derived(compactBasisOf(ctx));
  const knob = $derived(knobView(basis, compactPref.frac, drag, lowestAt(basis?.max || 0)));
  const hint = $derived(compactHint(basis, knob, { used: ctx?.used, dragging: drag != null, fresh: !!ctx?.draft }));

  let barEl = $state(null);
  let ghostEl = $state(null);
  let btnEl = $state(null);

  // 打开就刷新一次额度（这条线程所属的号）
  $effect(() => {
    if (open) untrack(() => { loadUsage(); if (codex.sessionId) loadCompactPref(); else refreshDraftContext(true); });
  });
  $effect(() => { refreshDraftContext(); });   // 新对话换项目、型号、预设时跟着重取

  // 卡片收起后，「已压缩」不再留着
  $effect(() => {
    if (!open && phase === 'ok') clearCompaction(thread.id);
  });

  // 压完：淡影留在原来的长度，条慢慢缩到新长度，影子褪掉；片刻后卡片自己收起
  let lastPhase = '';
  $effect(() => {
    const p = phase;
    if (p === lastPhase) return;
    const was = lastPhase;
    lastPhase = p;
    if ((p === '' || p === 'err') && btnEl) btnEl.style.width = '';
    if (p !== 'ok' || was !== 'busy' || !open) return;
    haptic('done');
    const b = compaction.before;
    if (b && compaction.after && ghostEl && barEl && !reduced()) {
      ghostEl.style.setProperty('--w', Math.round(b.pct) + '%');
      anim(ghostEl, [{ opacity: 0.9 }, { opacity: 0 }], { dur: 1200, ease: EASE.out, delay: 200, fill: 'none' });
      anim(barEl, [{ width: Math.round(b.pct) + '%' }, { width: Math.round(compaction.after.pct) + '%' }], { dur: 1100, ease: EASE.soft, fill: 'none' });
    }
    const id = thread.id;
    setTimeout(() => { if (cxPop.id === 'usage' && compaction.id === id && compaction.phase === 'ok') closePop('usage'); }, 1400);
  });

  function compact() {
    if (!thread.id || phase === 'busy') return;
    const btn = btnEl, from = btn?.offsetWidth;
    haptic('tick');
    startCompact(thread.id);
    // 「正在压缩」比原来的字长：宽度从旧的过渡到新的，之后锁住，压完换字不再跳
    if (btn) tick().then(() => {
      btn.style.width = '';
      const to = btn.offsetWidth;
      btn.style.width = from + 'px';
      void btn.offsetWidth;
      btn.style.width = to + 'px';
    });
  }

  function switchAcct(e) {
    // 账号菜单本来锚在窄栏头像上；手机上窄栏收在抽屉里，就锚在这个键上
    const rail = document.querySelector('.cx .rl-me');
    const anchor = rail && rail.offsetParent && rail.getBoundingClientRect().width ? rail : e.currentTarget;
    openPop('acct', anchor);
  }

  /* 打开时数据跟着长出来：条从 0 长到当前值（错开一点），数字从 0 滚上来 */
  function grow(node, delay = 0) {
    if (!reduced()) anim(node, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { dur: 600, ease: EASE.soft, delay });
  }
  function rollPct(node, text) {
    roll(node, '0%', { instant: true });
    if (reduced()) roll(node, text, { instant: true });
    else roll(node, text, { stagger: 30 });
    return { update(next) { roll(node, next); } };
  }
  function rollNum(node, text) {
    roll(node, '0', { instant: true });
    if (reduced()) roll(node, text, { instant: true });
    else roll(node, text, { stagger: 30 });
    return { update(next) { roll(node, next); } };
  }
</script>

<Popover id="usage" side="top" align="end" gap={12} class="usage-pop" role="dialog" label={t('上下文与额度')}>
  <div class="up-sec">
    <div class="up-hd">
      <b>{t('上下文')}</b>
      <span class="sub">
        {#if ctx?.draft}
          {t('预计占用 {used} · 共 {total}', { used: fmtTok(ctx.used), total: fmtTok(ctx.total) })}
        {:else if ctx && ctx.total}
          {t('已用 {used} · 共 {total}', { used: fmtTok(ctx.used), total: fmtTok(ctx.total) })}{#if freed} · {t('已释放 {n}', { n: fmtTok(freed) })}{/if}
        {:else if ctx}
          {t('已用 {used}', { used: fmtTok(ctx.used) })}
        {/if}
      </span>
      {#if ctx}<span class="up-num roll" use:rollPct={pct + '%'}></span>{/if}
    </div>
    {#if ctx}
      <div class="up-meter">
        <div class="up-bar">
          <i bind:this={barEl} style="--w:{pct}%" use:grow={40}></i>
          <i class="ghost" bind:this={ghostEl}></i>
        </div>
        {#if knob.on && compactPref.can}<CompactKnob view={knob} dragging={drag != null} ondrag={(f) => (drag = f)} oncommit={(f) => { drag = null; saveCompactPref(f); }} />{/if}
      </div>
      {#if hint && !phase}<p class="up-note up-line" class:last={!thread.id || ctx.draft}>{hint}</p>{/if}
      {#if phase === 'err'}
        <p class="up-note err">{compaction.error || t('压缩失败，请稍后重试')}</p>
      {/if}
      {#if thread.id && !ctx.draft}
        <button
          type="button"
          class="tbtn up-compact"
          class:pri={pct >= 85 && !phase}
          class:busy={phase === 'busy'}
          class:ok={phase === 'ok'}
          bind:this={btnEl}
          onclick={compact}
          aria-busy={phase === 'busy'}
        >
          {#if phase === 'busy'}
            <svg class="spin" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.2" /></svg>
            <span class="lbl">{t('正在压缩上下文…')}</span>
          {:else if phase === 'ok'}
            <Icon name="check" class="ic" />
            <span class="lbl">{t('已压缩')}</span>
          {:else}
            <Icon name="shrink" class="ic" />
            <span class="lbl">{t('压缩上下文')}</span>
          {/if}
        </button>
      {/if}
    {:else}
      <p class="up-note none">{thread.id ? t('暂无上下文用量数据，完成一轮对话后显示。') : t('暂时无法获取上下文占用。')}</p>
    {/if}
  </div>

  <div class="pop-sep"></div>

  <div class="up-sec">
    <div class="up-acct">
      <b>{t('额度')}</b>
      <span>{acctText}</span>
      {#if canSwitch}<button type="button" class="lnk" onclick={switchAcct}>{t('切换账号')}</button>{/if}
    </div>
    {#if !usage}
      <p class="up-note none">{t('正在读取额度…')}</p>
    {:else if !usage.available || !rows.length}
      <p class="up-note none">{t('暂时无法获取此账号的额度。')}{#if usage.reason === 'not-running'}{t('该账号的 Codex 尚未启动，完成一轮对话后可查看。')}{/if}</p>
    {:else}
      {#each rows as r, i (r.key)}
        <div class="up-row">
          <span class="k">{r.label}</span>
          <span class="mini"><i style="--w:{r.left}%" use:grow={120 + i * 60}></i></span>
          <!-- 语序随语言：中文「剩余 80%」，英文「80% left」 -->
          <span class="v">{#if isEn()}<span class="roll" use:rollNum={String(r.left)}></span>% {tc('用量后缀', '剩余')}{:else}{t('剩余')} <span class="roll" use:rollNum={String(r.left)}></span>%{/if}</span>
          {#if r.reset}<span class="t">{r.reset}</span>{/if}
        </div>
      {/each}
      {#if usage.stale}<p class="up-stale">{t('以上为上次获取的数据，可能不是最新。')}</p>{/if}
    {/if}
  </div>
</Popover>

<style>
  .up-hd .sub { min-width: 0; }
  /* 压缩点滑块压在条上：条高 6px，上下多留一点给手柄 */
  .up-meter { position: relative; margin: 12px 0 10px; --ck-bar: 6px; --ck-card: var(--menu); --ck-dim: var(--fg3); --ck-on: var(--fg); }
  .up-meter .up-bar { margin: 0; }
  .up-line { margin-bottom: 10px; font-variant-numeric: tabular-nums; }
  .up-line.last { margin-bottom: 0; }
  .up-bar i:not(.ghost) { transition: width calc(var(--k, 1) * 480ms) var(--ease-out); }
  .up-compact { transition: background-color var(--d-2, 150ms), color var(--d-2, 150ms), width var(--d-3, 220ms) var(--ease-out); }
  .up-compact :global(.ic) { width: 15px; height: 15px; }
  .up-compact.ok :global(.ic) { animation: up-pop calc(var(--k, 1) * 360ms) cubic-bezier(.34, 1.56, .64, 1) both; }
  .up-note.err { color: var(--warn); }
  .up-note.none { margin-bottom: 0; }
  .up-stale { margin: 6px 0 0; font-size: 11.5px; color: var(--fg3); }
  @keyframes up-pop { from { transform: scale(.5); opacity: 0; } to { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .up-compact.ok :global(.ic) { animation: none; } }
</style>
