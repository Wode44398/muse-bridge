<script>
  // 清单里的名字；正文在 agent/Runtime.svelte
  import Panel from './agent/Runtime.svelte';
  let props = $props();
</script>
<Panel {...props} />
