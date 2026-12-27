<script>
  // 离开前问未保存的改动：保存、放弃、继续编辑。登记时给了 words 的没有东西可存，只问走不走
  import { t } from '../../lib/i18n.js';
  import { Btn, Pop } from '../ui.js';
  import { setAsker } from '../guard.js';
  let answer = $state.raw(null);
  $effect(() => setAsker((g) => new Promise((r) => { answer = Object.assign((/** @type {any} */ a) => { answer = null; r(a); }, { words: g.words }); })));
  $effect(() => () => answer?.('stay'));   // 外壳没了：等着的那一步别悬着
</script>

<Pop what={answer} role="alertdialog" width={360} label={answer?.words?.title || t('保存更改？')} onclose={() => answer?.('stay')}>
  {#snippet children(a)}
    <div class="lk-sheet lv">
      <h3 class="lk-akt">{a.words?.title || t('保存更改？')}</h3>
      <p class="lk-akp">{a.words?.text || t('此页面有未保存的更改。')}</p>
      <div class="lk-fa">
        {#if a.words}
          <Btn kind="quiet" onclick={() => answer?.('discard')}>{a.words.leave}</Btn>
          <Btn kind="main" onclick={() => answer?.('stay')}>{a.words.stay}</Btn>
        {:else}
          <Btn kind="quiet" onclick={() => answer?.('stay')}>{t('继续编辑')}</Btn>
          <Btn onclick={() => answer?.('discard')}><span class="lk-err">{t('放弃')}</span></Btn>
          <Btn kind="main" onclick={() => answer?.('save')}>{t('保存')}</Btn>
        {/if}
      </div>
    </div>
  {/snippet}
</Pop>

<style>
  /* 三颗等宽在 360 宽的屏上各只有一百出头，左右留白收一点，英文也放得下 */
  :global(.look.phone) .lv :global(.lk-btn) { padding: 0 8px; font-size: 15px; }
</style>
