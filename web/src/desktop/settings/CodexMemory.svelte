<script>
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import MemoryText from '../../components/codex/MemoryText.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import DButton from '../kit/DButton.svelte';
  import { t } from '../../lib/i18n.js';
  import { memoryController } from '../../lib/codex/memory.svelte.js';

  const { fl } = $props();
  const mem = memoryController();
</script>

<DGroup label={t('Codex 记忆')} foot={mem.scope}>
  {#if mem.data}
    <DRow highlight={fl('cx-memory')} title={t('启用 Codex 记忆')} sub={t('从对话中生成记忆，并在后续对话中使用')}>
      {#snippet trailing()}
        <DSwitch checked={mem.data.enabled} disabled={mem.busy} onchange={v => mem.save('enabled', v)} />
      {/snippet}
    </DRow>
    <DRow title={t('从工具对话中生成记忆')} sub={t('包括使用 MCP 工具或网页搜索的对话')}>
      {#snippet trailing()}
        <DSwitch checked={mem.data.allowTools} disabled={mem.busy || !mem.data.enabled} onchange={v => mem.save('allowTools', v)} />
      {/snippet}
    </DRow>
    <DRow title={mem.viewTitle} chevron={false} onclick={mem.view} />
    {#if mem.blocks}<MemoryText blocks={mem.blocks} />{/if}
    <DRow title={t('删除 Codex 记忆')} sub={mem.cleared ? t('Codex 记忆已删除') : ''}>
      {#snippet trailing()}
        <DButton variant="danger" disabled={mem.busy} onclick={mem.reset}>{t('删除')}</DButton>
      {/snippet}
    </DRow>
  {:else if !mem.error}
    <DRow title={t('正在读取…')} />
  {/if}
  {#if mem.error}
    <DRow title={mem.error} danger>
      {#snippet trailing()}<DButton onclick={mem.reload}>{t('重试')}</DButton>{/snippet}
    </DRow>

  {/if}
</DGroup>
