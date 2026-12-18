<script>
  import MemoryText from '../../../codex/MemoryText.svelte';
  import Toggle from '../../../ios27/Toggle.svelte';
  import { t } from '../../../../lib/i18n.js';
  import { memoryController } from '../../../../lib/codex/memory.svelte.js';

  let { onModal } = $props();
  const mem = memoryController(v => onModal?.(v));
</script>

{#if mem.data}
  <div class="ig">
    <div class="r" data-k="memory">
      <span class="r-main">
        <span class="r-tx">{t('启用 Codex 记忆')}<span class="r-sub">{t('从对话中生成记忆，并在后续对话中使用')}</span></span>
        <Toggle label={t('启用 Codex 记忆')} checked={mem.data.enabled} disabled={mem.busy} onchange={() => mem.save('enabled', !mem.data.enabled)} />
      </span>
    </div>
    <div class="r" data-k="memoryTools">
      <span class="r-main" class:dim={!mem.data.enabled}>
        <span class="r-tx">{t('从工具对话中生成记忆')}<span class="r-sub">{t('包括使用 MCP 工具或网页搜索的对话')}</span></span>
        <Toggle label={t('从工具对话中生成记忆')} checked={mem.data.allowTools} disabled={mem.busy || !mem.data.enabled} onchange={() => mem.save('allowTools', !mem.data.allowTools)} />
      </span>
    </div>
  </div>
  <p class="gfoot">{mem.scope}</p>
  <div class="ig">
    <button type="button" class="r" data-k="memoryView" disabled={mem.busy} aria-expanded={!!mem.blocks} onclick={mem.view}>
      <span class="r-main"><span class="r-tx accent">{mem.viewTitle}</span></span>
    </button>
    {#if mem.blocks}<MemoryText blocks={mem.blocks} />{/if}
  </div>
  <div class="ig">
    <button type="button" class="r" disabled={mem.busy} onclick={mem.reset}>
      <span class="r-main center"><span class="r-tx red">{t('删除 Codex 记忆')}</span></span>
    </button>
  </div>
  {#if mem.cleared}<p class="gfoot" role="status">{t('Codex 记忆已删除')}</p>{/if}
{:else if !mem.error}
  <p class="gfoot">{t('正在读取…')}</p>
{/if}
{#if mem.error}
  <p class="gfoot err" role="alert">{mem.error}</p>
  <div class="ig"><button class="r" type="button" onclick={mem.reload}><span class="r-main"><span class="r-tx accent">{t('重试')}</span></span></button></div>

{/if}

<style>
  @import '../kit.css';
</style>
