<script>
  // 生成密钥：名字在弹层里填；生成以后就在名单下面显示这一次
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Row } from '../ui.js';
  import { fresh, freshOf } from '../state/access.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import Once from './access/Once.svelte';
  const { nav } = useShell(), k = $derived(freshOf('key'));
</script>

{#if k}<Once title={t('新密钥：{name}', { name: k.label })} items={[{ label: t('密钥'), value: k.key, secret: true }]} note={t('仅显示一次。')} main={{ text: t('复制 agent 接入说明'), value: k.prompt || k.key }} ondone={() => (fresh.key = null)} />
{:else}<Row id="access.create" icon="plus" label={t('生成密钥')} disabled={ui.offline} onclick={() => nav.follow({ sheet: 'KeyNew', title: t('生成密钥') })} />{/if}
