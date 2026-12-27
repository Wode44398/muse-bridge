<script>
  // 浮起的按钮：有字的是胶囊，只有图标的是圆钮（label 给读屏）。primary 墨底，一页至多一颗
  import Ic from './Ic.svelte';
  let { icon = '', text = '', label = '', primary = false, busy = false, disabled = false, onclick, ...rest } = $props();
</script>
<button type="button" class={text ? 'lk-fpill' : 'lk-fbtn'} class:pri={primary} class:busy aria-label={text ? null : label} title={text ? null : label} aria-busy={busy || null} {disabled} onclick={(e) => !busy && onclick?.(e)} {...rest}>{#if icon}<Ic n={icon} s={text ? 18 : 20} w={icon === 'plus' ? 1.8 : 1.6} />{/if}{text}</button>
