<script>
  // 「N 项更改在重启后生效」：写在页名下面的一条。动作当场做，确认就在它下面展开；等着、正在重启时换字
  import { t } from '../../lib/i18n.js';
  import { Notice } from '../ui.js';
  import { askRestart, closeDialog, dialog as d, pendingItems, restartWord } from '../restart.svelte.js';
  import RestartAsk from './RestartAsk.svelte';
  const me = $props.id(), pending = $derived(pendingItems()), Q = { q: t('重新启动服务器？') };
  $effect(() => () => { if (d.at === me) closeDialog(); });   // 换了页：正在重启的照样在后台等
</script>

{#snippet body()}<RestartAsk />{/snippet}
{#if pending.length}<Notice text={t('{n} 项更改在重启后生效', { n: pending.length })} act={restartWord()} onact={() => (d.open && d.at === me ? closeDialog() : askRestart(me))} ask={d.open && d.at === me ? Q : null} onask={closeDialog} askBody={body} />{/if}
