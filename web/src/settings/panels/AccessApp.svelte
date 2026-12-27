<script>
  // 手动登记应用：给要求自己填 Client ID 的应用（Muse）。登记以后在名单下面显示编号，要了密钥的只显示这一次
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Row } from '../ui.js';
  import { fresh, freshOf } from '../state/access.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import Once from './access/Once.svelte';
  const { nav } = useShell(), a = $derived(freshOf('app'));
</script>

{#if a}<Once title={t('新应用：{name}', { name: a.name })} items={[{ label: t('应用编号'), value: a.id }, ...(a.secret ? [{ label: t('应用密钥'), value: a.secret, secret: true }] : [])]}
  note={a.secret ? t('请将编号和密钥填入对方应用的连接器设置，对应 Client ID 与 Client Secret。密钥仅显示一次。') : t('请将编号填入对方应用的连接器设置，对应 Client ID。')} ondone={() => (fresh.app = null)} />
{:else}<Row id="connector.register" icon="plus" label={t('登记应用')} disabled={ui.offline} onclick={() => nav.follow({ sheet: 'AppNew', title: t('登记应用') })} />{/if}
