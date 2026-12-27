<script>
  // 分页首页的头，五家共用
  import Hero from '../agent/Hero.svelte';
  let { page, calm = true } = $props();
</script>
<Hero {page} {calm} home />
