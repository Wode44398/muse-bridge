<script>
  import { t } from '../../lib/i18n.js';
  const { blocks } = $props();
</script>

<div class="mem-text" role="region" aria-label={t('Codex 记忆')}>
  {#if blocks.length}{blocks.join('\n\n')}{:else}{t('暂无已生成的记忆')}{/if}
</div>

<style>
  .mem-text {
    padding: 14px 16px; max-height: min(52vh, 480px); overflow: auto;
    white-space: pre-wrap; overflow-wrap: anywhere; user-select: text;
    font-size: 14px; line-height: 1.6; text-align: left;
  }
</style>
