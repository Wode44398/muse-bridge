<script>
  // 「账号」页的头，有账号池的几家共用。手机上额度只画在首页：这一页的每一行都带着额度，再画一遍就把名单挤出屏幕了
  import Hero from '../agent/Hero.svelte';
  let { page, calm = true } = $props();
</script>
<Hero {page} {calm} />
