<script>
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import DesktopPicker from '../../components/codex/DesktopPicker.svelte';
  import { desktopController } from '../../lib/codex/desktop.svelte.js';
  import { t } from '../../lib/i18n.js';
  const { fl } = $props();
  const sync = desktopController();
</script>

<DGroup label={t('桌面端导入与同步')} foot={sync.note}>
  <DRow title={t('自动同步')} highlight={fl('cx-desktop')}>
    {#snippet trailing()}
      <DSwitch checked={!!sync.data?.enabled} disabled={sync.busy || !sync.data} onchange={v => sync.toggle(v)} />
    {/snippet}
  </DRow>
  {#if !sync.groups}
    <DRow title={sync.busy ? t('正在读取…') : t('从 Codex 桌面端导入')} onclick={sync.scan} />
  {/if}
  <DesktopPicker {sync} />
</DGroup>
