<script>
  // 重新授权某个 Google 账号，成功了自己关上
  import { t } from '../../../../../lib/i18n.js';
  import { showToast } from '../../../../../lib/toast.svelte.js';
  import { settled } from '../../pool.svelte.js';
  import Google from '../../parts/Google.svelte';
  let { arg, onclose } = $props();
</script>
<Google accountId={arg} ondone={(r) => { settled(r); showToast(t('授权已更新')); onclose?.(); }} />
