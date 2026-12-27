<script>
  // 插件市场里的一条：地址里写着哪个市场
  import { entryOf } from '../state/plugins.svelte.js';
  import PluginList from './PluginList.svelte';
  let { arg = '' } = $props();
  const e = $derived(entryOf(arg));
</script>

{#key arg}<PluginList part="entry" id={e.id} ch={e.ch} />{/key}
