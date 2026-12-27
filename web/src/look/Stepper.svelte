<script>
  // 步进：只用于几十档以内。next(值, 方向) 给下一档，步子可以不等；empty 是 0 有意义时写的字（不限、关闭）
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  let { value, min = -Infinity, max = Infinity, step = 1, next = (x, d) => +(x + d * step).toFixed(6), show = (x) => ({ n: x, unit: '' }), unit = '', empty = '', label = '', disabled = false, onchange } = $props();
  const v = $derived(value ?? 0), lo = $derived(next(v, -1)), hi = $derived(next(v, 1)), said = $derived(!v && empty ? { n: '', unit: empty } : show(v)), word = $derived(said.unit || (v || !empty ? unit : ''));
</script>
<span class="lk-stp" role="group" aria-label={label}>
  <button type="button" aria-label={t('减少')} disabled={disabled || lo < min || lo === v} onclick={() => onchange?.(lo)}><Ic n="minus" s={16} w={1.7} /></button>
  <span class="lk-stv" aria-live="polite">{#if said.n !== ''}<b>{said.n}</b>{/if}{word}</span>
  <button type="button" aria-label={t('增加')} disabled={disabled || hi > max || hi === v} onclick={() => onchange?.(hi)}><Ic n="plus" s={16} w={1.7} /></button>
</span>
