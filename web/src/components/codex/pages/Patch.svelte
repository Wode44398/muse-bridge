<script>
  import { t } from '../../../lib/i18n.js';
  let { diff, type = '' } = $props();
  let limit = $state(350);
  const lines = $derived((diff || '').split('\n'));
</script>
<div class="j-patch sel-text">
  {#each lines.slice(0,limit) as line}
    {@const op = type === 'add' ? '+' : type === 'delete' ? '-' : line[0]}
    <div class:pos={op === '+' && !line.startsWith('+++ ')} class:neg={op === '-' && !line.startsWith('--- ')} class:hunk={op === '@'}>{line || ' '}</div>
  {/each}
</div>
{#if lines.length > limit}<button class="j-link" onclick={() => limit += 500}>{t('显示更多行')}</button>{/if}