<script>
  // 成员添加自己的 Codex 账号：ChatGPT 设备码登录，或 OpenAI API Key；哪一种开着由管理员定。带 arg 是给已有的账号重新登录、更换 Key
  import { untrack } from 'svelte';
  import { t } from '../../../../../lib/i18n.js';
  import OwnSignIn from '../../../../panels/agent/OwnSignIn.svelte';
  import { mineCodex } from '../../pool.svelte.js';
  let { arg = undefined, onclose } = $props();
  const kind = untrack(() => mineCodex.data?.accounts?.find((a) => a.id === arg)?.kind), open = untrack(() => mineCodex.data?.ways || {});
  const ways = kind ? [kind === 'apikey' ? 'token' : 'login'] : [open.login?.ok && 'login', open.key?.ok && 'token'].filter(Boolean);
</script>

<OwnSignIn {arg} {onclose} {ways} pool={mineCodex} name="Codex" how={t('由 Codex 官方程序发起登录。请先在 ChatGPT 网页版「设置 › 安全」中开启设备码登录。')}
  tokenLabel={t('API Key')} tokenField={t('API Key')} tokenHint={t('在 platform.openai.com 创建，用量由 OpenAI 按 API 价格计费。')} tokenPlaceholder="sk-…" />
