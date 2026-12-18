<script>
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { chatMemory } from '../../lib/codex/memory.svelte.js';
  import Popover from './Popover.svelte';

  const { session, thread } = $props();
  const mem = untrack(() => chatMemory(session, thread));
</script>

<Popover id="memories" side="top" align="start" width={315} label={t('此对话的记忆')}>
  <div class="pop-sec">
    <div class="note">{t('此对话的记忆')}</div>
    {#each mem.rows as row (row.key)}
      <button type="button" class="mi" role="menuitemcheckbox" aria-checked={row.checked}
        disabled={mem.busy || !mem.enabled || row.disabled} onclick={() => mem.toggle(row.key)}>
        <span class="lb">{row.label}</span>
        <span class="sw" aria-hidden="true" data-on={row.checked ? 'true' : 'false'}></span>
      </button>
    {/each}
    {#if mem.error}
      <div class="note" role="alert">{mem.error}</div>
      <button type="button" class="mi" role="menuitem" onclick={mem.reload}>{t('重试')}</button>
    {:else if !mem.rows.length}
      <div class="note">{t('正在读取…')}</div>
    {:else if !mem.enabled}
      <div class="note">{t('请先在设置中启用 Codex 记忆')}</div>
    {:else if mem.excluded}
      <div class="note">{t('此对话已使用外部工具，无法生成记忆')}</div>
    {/if}
  </div>
</Popover>

<style>
  .note { padding: 6px 10px; font-size: 13px; line-height: 1.5; color: var(--fg2); }
</style>
