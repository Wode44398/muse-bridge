<script>
  // 把自己写的插件发布到社区
  import PluginList from './PluginList.svelte';
  let { arg = '' } = $props();
</script>

{#key arg}<PluginList part="publish" id={arg} />{/key}
