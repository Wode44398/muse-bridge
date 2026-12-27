<script>
  // 已生成的记忆：展开才取，收起就留着，再展开不重取
  import { t } from '../../../../lib/i18n.js';
  import { Act, Empty, Fold, Row } from '../../../ui.js';
  import { loadText, memoryText } from '../memory.svelte.js';
  let open = $state(false);
  const m = $derived(memoryText());
  function flip() { open = !open; if (open && !m.blocks) loadText(); }
</script>

<Row id="codexMemory.text" label={t('已生成的记忆')} chev="open" expanded={open} onclick={flip} />
<Fold {open}>
  {#if m.load === 'failed'}<Row label={t('读取失败')}>{#snippet trail()}<Act onclick={loadText}>{t('重试')}</Act>{/snippet}</Row>
  {:else if !m.blocks}<Row loading />
  {:else if !m.blocks.length}<Empty text={t('暂无已生成的记忆')} />
  {:else}<!-- svelte-ignore a11y_no_noninteractive_tabindex --><div class="text" role="region" aria-label={t('已生成的记忆')} tabindex="0">{m.blocks.join('\n\n')}</div>{/if}
</Fold>

<style>
  .text { max-height: min(52vh, 480px); overflow: auto; padding: 4px 0 18px; font-size: 14px; line-height: 23px; color: var(--lk-ink2); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
</style>
