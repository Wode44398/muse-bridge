<script>
  // 清单里的名字；正文在 agent/Common.svelte
  import Panel from './agent/Common.svelte';
  let props = $props();
</script>
<Panel {...props} />
