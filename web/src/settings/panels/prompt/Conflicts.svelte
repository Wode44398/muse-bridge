<script>
  // 官方恰好也改了用户改过的那几处：并排两份，选好一起应用。没选之前沿用用户的
  import { slide } from 'svelte/transition';
  import { cubicInOut } from 'svelte/easing';
  import { t } from '../../../lib/i18n.js';
  import { Act, DUR, Fold, Row, radios, reduced } from '../../ui.js';
  import Src from './Src.svelte';
  let { desk } = $props();
  const L = $derived(desk.s.body === 'tweak' && desk.view?.conflicts || []), sig = $derived(JSON.stringify([desk.s.id, L]));
  let open = $state(false), picks = $state({}), busy = $state(false);
  $effect.pre(() => { void sig; picks = {}; });
  const left = $derived(L.length - Object.keys(picks).length), op = $derived(desk.op('conflict'));
  async function apply() { busy = true; await desk.settle($state.snapshot(picks)); busy = false; }
  const dur = () => ({ duration: desk.bulk || reduced() ? 0 : DUR.slow ?? 280, easing: cubicInOut });
</script>

{#if L.length}<div transition:slide={dur()}>
  <Row id="{desk.product.row}conflicts" label={desk.product.words.conflict(L.length)} sub={t('选用前沿用你的版本')} value={left ? t('待选 {n}', { n: left }) : ''} tone="warn" chev="open" expanded={open} onclick={() => (open = !open)} state={op.state} error={op.error} />
  <Fold {open}>
    {#each L as c, i (c.n)}<div class="cf" role="radiogroup" use:radios aria-label={t('第 {n} 处', { n: i + 1 })}>
      {#each [['mine', 'custom', t('保留我的'), c.mine], ['theirs', 'official', t('采用官方'), c.theirs]] as [v, src, label, text] (v)}
        <button type="button" role="radio" aria-checked={picks[c.n] === v} tabindex={(picks[c.n] ?? 'mine') === v ? 0 : -1} class:on={picks[c.n] === v} onclick={() => (picks[c.n] = v)}><span><Src {src} size={12} />{label}</span><p>{text.trim() || t('（已删除）')}</p></button>{/each}
    </div>{/each}
    <div class="go"><span>{desk.dirty ? t('请先保存或还原正文') : ''}</span><Act {busy} busyText={t('正在应用…')} disabled={left > 0 || desk.dirty} onclick={apply}>{t('应用选择')}</Act></div>
  </Fold>
</div>{/if}

<style>
  .cf { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 10px 0 12px; } .cf + .cf { border-top: 1px solid var(--lk-line); }
  :global(.look.phone) .cf { grid-template-columns: 1fr; }
  button { display: flex; flex-direction: column; text-align: left; min-width: 0; padding: 10px 12px 12px; border-radius: 12px; box-shadow: inset 0 0 0 1px var(--lk-line); transition: box-shadow 160ms, background 160ms; }
  button.on { background: var(--lk-fill); box-shadow: inset 0 0 0 1.5px var(--lk-ink); }
  button:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; }
  span { display: flex; align-items: center; gap: 8px; font-size: 13px; line-height: 20px; }
  p { padding-top: 4px; font-size: 12.5px; line-height: 19px; color: var(--lk-ink2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .go { display: flex; justify-content: space-between; align-items: center; gap: 16px; min-height: 40px; color: var(--lk-ink2); }
</style>
