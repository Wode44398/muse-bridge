<script>
  // 某个插件的详情
  import PluginList from './PluginList.svelte';
  let { arg = '' } = $props();
</script>

{#key arg}<PluginList part="detail" id={arg} />{/key}
