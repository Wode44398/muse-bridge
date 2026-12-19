<script>
  // 手机 / 网页设置（iOS 外壳）› Codex 的号池与撞线换号（嵌在 'ag-codex' 主页顶部，只给管理员）。
  import Sym from '../../../ios27/Sym.svelte';
  import Toggle from '../../../ios27/Toggle.svelte';
  import { SI } from '../../../../lib/settingsIcons.js';
  import { t } from '../../../../lib/i18n.js';
  import { grow } from '../../../../lib/arrive.js';
  import FrozenTag from '../../../FrozenTag.svelte';
  import { isFrozenNow } from '../../../../lib/poolFreeze.svelte.js';
  import { cx, loadCodexPool, setRouter, routerOn } from '../../../../lib/codex/settings.svelte.js';
  import {
    accLabel,
    planLabel,
    kindLabel,
    coolingText,
    usageRows,
    usageTone,
    resetText,
    routeStrategies,
    optionLabel,
    visibleCodexAccounts,
  } from '../../../../lib/codex/settings-logic.js';

  let { push } = $props();

  const svgOf = (name, w = 1.8) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${SI[name] || ''}</svg>`;

  const accounts = $derived(visibleCodexAccounts(cx.pool?.accounts, cx.pool?.activeId));
  const router = $derived(cx.pool?.router || null);

  // 行尾的短状态（正常态「使用中 / 在跑」放在名字旁 .cur，留出整行宽度排两列用量条）
  function rowStatus(acc) {
    if (acc.disabled) return { text: t('已停用'), tone: '' };
    if (acc.pending) return { text: t('登录中'), tone: '' };
    if (!acc.loggedIn) return { text: t('未登录'), tone: 'warn' };
    const c = coolingText(acc.cooling);
    if (c) return { text: c, tone: 'warn' };
    if (acc.host?.state === 'error' || acc.host?.state === 'backoff') return { text: t('进程异常'), tone: 'err' };
    return null;
  }
  const pct = (v) => Math.max(0, Math.round(Number(v) || 0));
</script>

{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}

<!-- 1. Codex 账号 -->
<div class="ghead-row">
  <h2 class="ghead">{t('Codex 账号')}</h2>
  <button
    class="gh-ico"
    class:busy={cx.usageBusy}
    type="button"
    onclick={() => loadCodexPool({ usage: true, force: true })}
    disabled={cx.usageBusy}
    aria-label={cx.usageBusy ? t('正在刷新…') : t('刷新用量')}
  >{@html svgOf('refresh', 1.8)}</button>
</div>

<div class="ig">
  {#each accounts as acc (acc.id)}
    {@const st = rowStatus(acc)}
    {@const rows = usageRows(acc.limits)}
    {@const plan = planLabel(acc.plan)}
    <!-- 第一次用时账号行晚到：从 0 长出来把下面平滑推开；有快照时跟着页面一起出现，不播 -->
    <button class="r acct-r" class:frozen={isFrozenNow(acc)} type="button" transition:grow onclick={() => push?.('cx:acct:' + acc.id, accLabel(acc))}>
      <span class="r-main">
        <span class="r-tx">
          <span class="acct-name">
            <span>{accLabel(acc)}</span>
            {#if plan}<span class="pill">{plan}</span>{/if}
            {#if acc.kind && acc.kind !== 'chatgpt' && kindLabel(acc.kind)}<span class="pill">{kindLabel(acc.kind)}</span>{/if}
            {#if isFrozenNow(acc)}
              <FrozenTag {acc} skin="ios" />
            {:else if routerOn()}
              {#if acc.host?.activeTurns > 0}<span class="cur">{t('{n} 轮运行中', { n: acc.host.activeTurns })}</span>{/if}
            {:else if acc.id === cx.pool?.activeId && !acc.disabled}
              <span class="cur">{t('使用中')}</span>
            {/if}
          </span>
          {#if !rows.length && acc.limits === undefined && cx.usageBusy}
            <!-- 额度还在路上（总线推来的号池不带额度）：先按到齐后的样子占两格（5 小时 / 每周），回来只是数字填进去，行高不变 -->
            <span class="mini cx-mini" aria-hidden="true">
              {#each [t('5 小时'), t('每周')] as name (name)}
                <span class="mini-m pend">
                  <span class="mini-h"><span class="mini-l">{name}</span><b>—</b></span>
                  <span class="mini-bar"><i style:width="0%"></i></span>
                  <span class="mini-r">&nbsp;</span>
                </span>
              {/each}
            </span>
          {:else if rows.length}
            <span class="mini cx-mini">
              {#each rows as r (r.key)}
                {@const tone = usageTone(r.usedPercent)}
                {@const p = pct(r.usedPercent)}
                <span class="mini-m">
                  <span class="mini-h"><span class="mini-l">{r.name}</span><b class={tone}>{p}%</b></span>
                  <span class="mini-bar"><i class={tone} style:width="{Math.min(100, p)}%"></i></span>
                  <span class="mini-r">{resetText(r.resetsAt)}</span>
                </span>
              {/each}
            </span>
          {/if}
        </span>
        {#if st}<span class="r-d" class:warn={st.tone === 'warn'} class:err={st.tone === 'err'}>{st.text}</span>{/if}
        {@render chev()}
      </span>
    </button>
  {/each}

  <button class="r" type="button" onclick={() => push?.('cx:add', t('添加 ChatGPT 账号'))}>
    <span class="r-main"><span class="r-tx accent">{t('添加 ChatGPT 账号')}</span></span>
  </button>
</div>
{#if cx.errors.pool}<p class="gfoot err">{cx.errors.pool}</p>{/if}

<!-- 2. 撞上限额时（号池晚到时整组长出来） -->
{#if cx.pool}
  <div class="grp" transition:grow>
  <h2 class="ghead">{t('达到用量上限时')}</h2>
  <div class="ig">
    <div class="r">
      <span class="r-main">
        <span class="r-tx">
          {t('额度用尽时自动切换账号')}
          {#if accounts.length < 2}<span class="r-sub">{t('至少需要 2 个账号')}</span>{/if}
        </span>
        <Toggle
          checked={routerOn()}
          disabled={!router || cx.busy === 'router'}
          onchange={() => setRouter({ enabled: !routerOn() })}
          label={t('额度用尽时自动切换账号')}
        />
      </span>
    </div>
    {#if routerOn()}
      <button class="r ind" type="button" onclick={() => push?.('cx:strategy', t('分派方式'))}>
        <span class="r-main">
          <span class="r-tx">{t('分派方式')}</span>
          <span class="r-d">{optionLabel(routeStrategies(), router?.strategy || 'smart')}</span>
          {@render chev()}
        </span>
      </button>
      <div class="r ind">
        <span class="r-main">
          <span class="r-tx">{t('会话中无缝切换账号')}</span>
          <Toggle
            checked={router?.seamless !== false}
            disabled={cx.busy === 'router'}
            onchange={() => setRouter({ seamless: router?.seamless === false })}
            label={t('会话中无缝切换账号')}
          />
        </span>
      </div>
    {/if}
  </div>
  {#if cx.errors.router}<p class="gfoot err">{cx.errors.router}</p>{/if}
  </div>
{/if}

<style>
  @import '../kit.css';
  .mini.cx-mini {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 14px;
  }
  .mini-l {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mini.cx-mini .mini-h b {
    flex: none;
  }
</style>
