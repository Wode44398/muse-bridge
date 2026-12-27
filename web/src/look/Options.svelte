<script>
  // 单选列表：名字一列、说明一列，各自对齐。确认里挑做法、行里选项带说明时用
  import { norm, radios, stop } from './options.js';
  let { options, value, label = '', disabled = false, onchange } = $props();
  const L = $derived(norm(options));
</script>
<div class="lk-ops" role="radiogroup" aria-label={label} use:radios>{#each L as o, i (o.value)}<button type="button" role="radio" aria-checked={o.value === value} tabindex={stop(L, value, i)} class:on={o.value === value} disabled={disabled || !!o.off} onclick={() => onchange?.(o.value)}><i class="lk-rd"></i><span>{o.label}</span><em>{o.off || o.desc || ''}</em></button>{/each}</div>
