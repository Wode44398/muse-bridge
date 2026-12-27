<script>
  // 一个组合键：平时是几枚键帽；点一下开始录入，按下的修饰键当场显示，按到主键就存。旁边给「停用」和「恢复默认」。
  import { t } from '../../../lib/i18n.js';
  import { Act } from '../../ui.js';
  import { acceleratorOf, capsOf, modsOf } from '../../state/accelerator.js';
  let { label = '', value = '', pending = false, bad = false, changed = false, on = false, onopen, onclose, onrecord, onreset } = $props();
  let held = $state(/** @type {string[]} */ ([])), box = $state();
  const caps = $derived(on ? held.flatMap(capsOf) : capsOf(value));

  // 挂在捕获阶段：设置页在 window 上听 Esc，录入时按 Esc 只该取消录入；客户端里别的快捷键也不能趁这时触发
  function key(e) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;   // 用回车打开的，按着不放会一直重复
    if (e.type === 'keyup') { held = modsOf(e); return; }
    if (e.code === 'Escape') { onclose?.(); return; }
    if (e.code === 'Backspace' || e.code === 'Delete') { onclose?.(); onrecord?.(''); return; }
    const a = acceleratorOf(e);
    held = modsOf(e);
    if (a) { onclose?.(); onrecord?.(a); }
  }
  // 点到别处就是不录了
  const away = (e) => { if (!box?.contains(e.target)) onclose?.(); };
  $effect(() => {
    if (!on) return;
    held = [];
    const blur = () => onclose?.();
    window.addEventListener('keydown', key, true); window.addEventListener('keyup', key, true); window.addEventListener('pointerdown', away, true); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('keyup', key, true); window.removeEventListener('pointerdown', away, true); window.removeEventListener('blur', blur); };
  });
</script>

<span class="rc" bind:this={box}>
  {#if on}
    {#if changed}<Act onclick={() => { onclose?.(); onreset?.(); }}>{t('恢复默认')}</Act>{/if}
    {#if value}<Act onclick={() => { onclose?.(); onrecord?.(''); }}>{t('停用')}</Act>{/if}
  {/if}
  <button type="button" class="cb" class:on class:pend={pending} class:bad aria-pressed={on} aria-label="{label}，{on ? t('按下组合键…') : capsOf(value).join(' ') || t('已停用')}" title={on ? t('按 Esc 取消') : t('更改快捷键')} onclick={() => (on ? onclose?.() : onopen?.())}>
    {#each caps as c, i (i)}<kbd>{c}</kbd>{/each}
    {#if on}<span class="tip">{caps.length ? '…' : t('按下组合键…')}</span>{:else if !caps.length}<span class="none">{t('已停用')}</span>{/if}
  </button>
</span>

<style>
  .rc { display: inline-flex; align-items: center; gap: 14px; }
  .cb { display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; height: 30px; position: relative; }
  .cb::before { content: ''; position: absolute; inset: -7px 0; }
  /* 录入中：和输入框聚焦时同一道线 */
  .cb.on { min-width: 148px; }
  .cb.on::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 1.5px; background: var(--lk-ink); }
  .cb:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; border-radius: 8px; }
  .cb.on:focus-visible { outline: 0; }
  kbd { font: 500 12px/22px var(--lk-sans); min-width: 24px; height: 22px; padding: 0 7px; text-align: center; border-radius: 6px; background: var(--lk-press); color: var(--lk-ink); transition: background-color 140ms; }
  .cb:hover:not(.on) kbd { background: var(--lk-fill); box-shadow: inset 0 0 0 1px var(--lk-line); }
  /* 还没存成：和开关的空心同一个意思 */
  .pend kbd { background: transparent; box-shadow: inset 0 0 0 1px var(--lk-ink2); }
  .bad kbd { color: var(--lk-red); }
  .tip { color: var(--lk-ink2); font-size: 13px; }
  .none { color: var(--lk-ink3); }
</style>
