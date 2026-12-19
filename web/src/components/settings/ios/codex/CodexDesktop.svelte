<script>
  import Toggle from '../../../ios27/Toggle.svelte';
  import DesktopPicker from '../../../codex/DesktopPicker.svelte';
  import { t } from '../../../../lib/i18n.js';
  import { desktopController } from '../../../../lib/codex/desktop.svelte.js';
  const sync = desktopController();
</script>

<div class="ig">
  <div class="r" data-k="desktopAuto"><span class="r-main">
    <span class="r-tx">{t('自动同步')}</span>
    <Toggle label={t('自动同步')} checked={!!sync.data?.enabled} disabled={sync.busy || !sync.data} onchange={() => sync.toggle(!sync.data.enabled)} />
  </span></div>
</div>
<p class="gfoot">{sync.note}</p>
<div class="ig">
  {#if !sync.groups}
    <button type="button" class="r" data-k="desktopImport" disabled={sync.busy} onclick={sync.scan}>
      <span class="r-main"><span class="r-tx accent">{sync.busy ? t('正在读取…') : t('从 Codex 桌面端导入')}</span></span>
    </button>
  {/if}
  <DesktopPicker {sync} />
</div>
<style>
  @import '../kit.css';
</style>
