<script>
  // 清单里的名字；正文在 agent/Pages.svelte
  import Panel from './agent/Pages.svelte';
  let props = $props();
</script>
<Panel {...props} />
