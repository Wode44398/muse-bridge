<script>
  // 6 位数字的输入：一个真输入框（透明，盖在格子上，系统的短信验证码填充、粘贴、输入法都照常）+ 画出来的 6 个格子，
  // 三三分组好核对。只收数字，满 6 位按回车交给 onenter。
  import { t } from '../../lib/i18n.js';

  let { value = $bindable(''), invalid = false, id = '', autofocus = false, onenter } = $props();
  let el = $state();
  let focused = $state(false);
  const digits = $derived(value.split(''));

  export function focus() { try { el?.focus({ preventScroll: true }); el?.select(); } catch {} }
  $effect(() => { if (autofocus && el) focus(); });

  function onInput(e) {
    const v = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
    if (e.currentTarget.value !== v) e.currentTarget.value = v;
    value = v;
  }
  function onKey(e) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onenter?.(); }
  }
</script>

<div class="cc" class:invalid class:focused>
  <input
    bind:this={el}
    {id}
    class="cc-in"
    {value}
    type="text"
    inputmode="numeric"
    pattern="[0-9]*"
    autocomplete="one-time-code"
    enterkeyhint="done"
    maxlength="6"
    spellcheck="false"
    aria-label={t('6 位数字')}
    aria-invalid={invalid}
    oninput={onInput}
    onkeydown={onKey}
    onfocus={() => (focused = true)}
    onblur={() => (focused = false)}
  />
  <div class="cc-cells" aria-hidden="true">
    {#each [0, 1, 2, 3, 4, 5] as i (i)}
      {#if i === 3}<span class="cc-gap"></span>{/if}
      <span class="cc-cell" class:filled={i < digits.length} class:cur={focused && (i === digits.length || (i === 5 && digits.length === 6))}>{digits[i] || ''}</span>
    {/each}
  </div>
</div>

<style>
  .cc { position: relative; width: 100%; }
  /* 真输入框铺满格子那一块、字与光标透明：点哪一格都是聚焦它 */
  .cc-in {
    position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; outline: none;
    background: transparent; color: transparent; caret-color: transparent; font-size: 16px; letter-spacing: 1em;
    -webkit-text-fill-color: transparent; cursor: text;
  }
  .cc-in::selection { background: transparent; }
  .cc-cells { display: flex; align-items: center; gap: 6px; }
  .cc-gap { flex: 0 0 6px; display: flex; justify-content: center; }
  .cc-gap::before { content: ''; width: 6px; height: 1.5px; border-radius: 1px; background: var(--ca-muted); }
  .cc-cell {
    flex: 1 1 0; min-width: 0; height: 50px; border-radius: 10px;
    display: flex; align-items: center; justify-content: center;
    font-family: var(--ca-mono); font-size: 24px; line-height: 1; font-weight: 500; font-variant-numeric: tabular-nums;
    color: var(--ca-text); background: var(--ca-field); box-shadow: inset 0 0 0 1px var(--ca-line);
    transition: box-shadow .15s ease, background-color .15s ease;
  }
  .cc-cell.filled { background: var(--ca-surface); }
  .cc-cell.cur { box-shadow: inset 0 0 0 1.5px var(--ca-text); }
  .cc-cell.cur:empty::after { content: ''; width: 1.5px; height: 22px; background: var(--ca-text); animation: cc-blink 1.1s steps(1) infinite; }
  .invalid .cc-cell { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ca-red) 70%, transparent); }
  .invalid .cc-cell.cur { box-shadow: inset 0 0 0 1.5px var(--ca-red); }
  @keyframes cc-blink { 50% { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .cc-cell.cur:empty::after { animation: none; } }
</style>
