<script>
  // 两枚图标合用一个底。items：[{ id, icon, label, onclick, key }]
  import Ic from './Ic.svelte';
  import { useLook } from './context.svelte.js';
  let { items } = $props();
  const lk = useLook();
</script>
<span class="lk-fbtn lk-two">{#each items as a (a.id)}<button type="button" aria-label={a.label} title={a.label} onclick={a.onclick}><Ic n={a.icon} s={lk.phone ? 20 : 18} /></button>{/each}</span>
