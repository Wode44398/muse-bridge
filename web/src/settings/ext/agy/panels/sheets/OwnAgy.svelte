<script>
  // 成员添加自己的 Antigravity 账号：Google 登录，或 Gemini API Key；哪一种开着由管理员定。带 arg 是给已有的账号重新登录、更换 Key
  import { untrack } from 'svelte';
  import { t } from '../../../../../lib/i18n.js';
  import OwnSignIn from '../../../../panels/agent/OwnSignIn.svelte';
  import { mineAgy } from '../../pool.svelte.js';
  let { arg = undefined, onclose } = $props();
  const kind = untrack(() => mineAgy.data?.accounts?.find((a) => a.id === arg)?.kind), open = untrack(() => mineAgy.data?.ways || {});
  const ways = kind ? [kind === 'apikey' ? 'token' : 'login'] : [open.login?.ok && 'login', open.key?.ok && 'token'].filter(Boolean);
</script>

<OwnSignIn {arg} {onclose} {ways} pool={mineAgy} name="Antigravity" how={t('由 Antigravity 官方程序发起登录，登录信息仅由该程序使用。')}
  tokenLabel={t('API Key')} tokenField={t('API Key')} tokenHint={t('在 Google AI Studio 创建，用量由 Google 按 API 价格计费。')} tokenPlaceholder="AIza…" />
