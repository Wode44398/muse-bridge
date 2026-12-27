<script>
  // 个人额度：去填六格的那一页。清单里的跳转带不上「是哪一位」，所以这一行自己画
  import { t } from '../../lib/i18n.js';
  import { Row } from '../ui.js';
  import { draftCount } from '../draft.svelte.js';
  import { formatLoc } from '../core/loc.js';
  import { useShell } from '../shell/ctx.js';
  import { blocked, viewCell } from '../write.svelte.js';
  let { arg } = $props();
  const { nav } = useShell(), loc = $derived({ page: 'server/quota', arg }), n = $derived(draftCount(formatLoc(loc)));
</script>

<Row label={t('个人额度')} value={n ? t('{n} 项未保存', { n }) : viewCell('members.u.quota', { arg })?.value || ''} tone={n ? 'warn' : ''} stale={blocked('members.u.name', { arg }) === 'stale'} chev="go" onclick={() => nav.push(loc)} />
