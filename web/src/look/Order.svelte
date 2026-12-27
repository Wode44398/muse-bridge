<script>
  // 换次序：上移、下移两枚。第一项不能再上、最后一项不能再下，按钮留在原处变淡，一列里的位置才对得齐
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  let { label = '', first = false, last = false, disabled = false, onmove } = $props();
</script>
<span class="lk-ord" role="group" aria-label={label}>
  <button type="button" aria-label={t('上移')} title={t('上移')} disabled={disabled || first} onclick={() => onmove?.(-1)}><Ic n="up" s={17} /></button>
  <button type="button" aria-label={t('下移')} title={t('下移')} disabled={disabled || last} onclick={() => onmove?.(1)}><Ic n="down" s={17} /></button>
</span>
