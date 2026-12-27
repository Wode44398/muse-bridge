<script>
  // 成员登录自己的 Claude 账号。真正的登录由服务器上的官方程序（claude setup-token）完成
  import { t } from '../../../lib/i18n.js';
  import OwnSignIn from '../agent/OwnSignIn.svelte';
  import { mineClaude } from '../../adapters/claudePool.svelte.js';
  let { arg = undefined, onclose } = $props();
</script>

<OwnSignIn {arg} {onclose} pool={mineClaude} name="Claude Code" how={t('由 Claude Code 官方程序发起登录，适用于 Claude Pro、Max、Team 与 Enterprise 订阅。')}
  tokenHint={t('在账号已登录的电脑上运行 claude setup-token，然后粘贴返回的长期令牌。')} tokenPlaceholder="sk-ant-oat…" />
