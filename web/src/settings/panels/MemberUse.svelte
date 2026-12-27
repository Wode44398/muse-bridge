<script>
  // 今日与近 7 日各用了上限的几成。设了上限的才有尺寸线：没有上限就没有几成可言
  import { t } from '../../lib/i18n.js';
  import { Scales } from '../ui.js';
  import { member } from '../adapters/members.svelte.js';
  import { hot, turns } from '../state/membersView.js';
  let { arg } = $props();
  const n = $derived(turns(member(arg)));
  const items = $derived(!n ? [] : [['day', t('今日轮次'), n.day, n.dayMax], ['week', t('近 7 日轮次'), n.week, n.weekMax]].filter(([, , , max]) => max).map(([id, label, used, max]) => ({ id, label, p: Math.min(1, used / max), n: used, unit: `/ ${max}`, hot: hot(used, max) })));
</script>

{#if items.length}<div class="use"><Scales {items} label={t('轮次')} /></div>{/if}

<style>
  .use { padding: 0 0 20px; }
  .use :global(.lk-rs1) { width: 148px; }
  :global(.look.phone) .use :global(.lk-rs1) { width: 0; }
</style>
