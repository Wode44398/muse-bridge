<script>
  // 手机设置 › 号池里的一个账号 ›「冻结」一组（Claude 订阅号池、Antigravity、Codex 三个号池共用）：
  // 一行开关（冻上 = 直到手动解冻），冻着时下面展开五档时长，点哪档就从现在起冻多久。
  // 配色只用设置页的中性令牌：开着时雪花块反成墨底，不带哪一家的品牌色。
  import Toggle from '../../ios27/Toggle.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import Snowflake from '../../Snowflake.svelte';
  import { grow } from '../../../lib/arrive.js';
  import { FREEZE_CHOICES, chosenChoice, freezeClock, isFrozenNow, previewThaw, thawText, watchFreezeClock } from '../../../lib/poolFreeze.svelte.js';
  import { t, tr } from '../../../lib/i18n.js';

  // onfreeze(ms) / onthaw()：返回 { ok } 或 { error }
  let { acc, onfreeze, onthaw } = $props();

  $effect(() => watchFreezeClock());
  const frozen = $derived(isFrozenNow(acc, freezeClock.now));
  const chosen = $derived(chosenChoice(acc));
  const fresh = $derived(!!acc?.frozenAt && freezeClock.now - acc.frozenAt < 4000);
  let busy = $state(false);
  let err = $state('');

  async function run(fn) {
    if (busy) return;
    busy = true; err = '';
    const r = await fn();
    busy = false;
    if (r?.error) err = tr(r.error);
  }
  const toggle = () => run(() => (frozen ? onthaw() : onfreeze(0)));
</script>

<h2 class="ghead">{t('冻结')}</h2>
<div class="ig">
  <div class="r">
    <span class="r-main">
      <span class="tile" class:on={frozen} aria-hidden="true"><Snowflake size={17} stroke={1.8} play={frozen && fresh} /></span>
      <span class="r-tx">{t('冻结这个号')}{#if frozen}<span class="r-sub num">{thawText(acc.frozenUntil)}</span>{/if}</span>
      <Toggle checked={frozen} disabled={busy} onchange={toggle} label={t('冻结这个号')} />
    </span>
  </div>
  {#if frozen}
    <div class="choices" transition:grow>
      {#each FREEZE_CHOICES() as c (c.ms)}
        <button class="r ind" type="button" disabled={busy} onclick={() => { if (chosen !== c.ms) run(() => onfreeze(c.ms)); }}>
          <span class="r-main">
            <span class="r-tx">{c.label}{#if c.ms}<span class="r-sub num">{chosen === c.ms ? thawText(acc.frozenUntil) : previewThaw(c.ms)}</span>{/if}</span>
            {#if chosen === c.ms}<Sym name="checkmark" weight={600} size={15} class="ck" />{/if}
          </span>
        </button>
      {/each}
    </div>
  {/if}
</div>
{#if err}
  <p class="gfoot err">{err}</p>
{/if}

<style>
  @import './kit.css';
  /* 图标块：平时是浅底线稿，冻上反成墨底（跟开关同一刻翻过来） */
  .tile { flex: none; width: 30px; height: 30px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--i-label2); background: var(--i-fill3); transition: background-color 260ms var(--ea-std), color 260ms var(--ea-std); }
  .tile.on { color: var(--i-card); background: var(--i-label); }
  /* 包了一层（为了一起展开），第一行的分隔线要自己补 */
  .choices > .r:first-child .r-main::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1px; background: var(--i-sep); }
  .r.ind { padding-left: 60px; }
</style>
