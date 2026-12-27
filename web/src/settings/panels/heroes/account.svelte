<script>
  // 某个账号的头，有账号池的几家共用
  import AccountHead from '../agent/AccountHead.svelte';
  let { page, arg } = $props();
</script>
<AccountHead {page} {arg} />
