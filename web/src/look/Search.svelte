<script>
  // 搜索：side 是左栏顶上那一条线，其余是浮起的胶囊（手机放在底部）。有字时右端出清除，Esc 清空
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  let { value = $bindable(''), placeholder = '', label = '', side = false, el = $bindable(null), onkeydown = undefined, onfocus = undefined } = $props();
</script>
<label class="lk-srch {side ? 'side' : 'lk-fpill'}"><Ic n="search" s={side ? 16 : 18} /><input bind:this={el} bind:value placeholder={placeholder || t('搜索')} aria-label={label || placeholder || t('搜索')} type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false" {onfocus} onkeydown={(e) => { if (e.key === 'Escape' && value) { e.stopPropagation(); value = ''; } onkeydown?.(e); }} />{#if value}<button type="button" class="lk-clr" aria-label={t('清除')} onclick={(e) => { e.preventDefault(); value = ''; el?.focus(); }}><Ic n="x" s={16} /></button>{/if}</label>
