<script>
  // 重新登录某个 ChatGPT 账号：打开就发起，登录成功自己关上
  import { t } from '../../../../../lib/i18n.js';
  import { showToast } from '../../../../../lib/toast.svelte.js';
  import { cx } from '../../../../../lib/codex/settings.svelte.js';
  import pool from '../../pool.svelte.js';
  import Device from '../../parts/Device.svelte';
  let { arg, onclose } = $props();
  cx.errors = { ...cx.errors, login: '' };
  async function done() { await pool.reread?.('list'); showToast(t('登录成功')); onclose?.(); }
</script>

<Device accountId={arg} auto ondone={done} />
<p class="lk-hint how">{t('请先在 ChatGPT 网页版「设置 › 安全」中开启设备码登录。')}</p>

<style>
  .how { border-top: 1px solid var(--lk-line); padding: 12px 0 0 !important; }
</style>
