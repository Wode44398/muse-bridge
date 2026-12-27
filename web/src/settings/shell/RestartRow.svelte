<script>
  // 待重启的那一行：根页、首页放在服务器一组里，图标与标签对着上下几行的列。页里用横条（RestartNotice）
  import { t } from '../../lib/i18n.js';
  import { Act, Key, Row } from '../ui.js';
  import { askRestart, closeDialog, dialog as d, pendingItems, restartWord } from '../restart.svelte.js';
  import RestartAsk from './RestartAsk.svelte';
  const me = $props.id(), n = $derived(pendingItems().length), mine = $derived(d.open && d.at === me), Q = { q: t('重新启动服务器？') };
  $effect(() => () => { if (d.at === me) closeDialog(); });
</script>

{#snippet body()}<RestartAsk />{/snippet}
{#if n}<Row label={t('{n} 项更改在重启后生效', { n })} ask={mine ? Q : null} onask={closeDialog} askBody={body}>
  {#snippet lead()}<Key s={13} />{/snippet}{#snippet trail()}<Act busy={d.going === 'now'} busyText={restartWord()} onclick={() => (mine ? closeDialog() : askRestart(me))}>{restartWord()}</Act>{/snippet}</Row>{/if}
