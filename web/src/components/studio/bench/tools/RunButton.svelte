<script>
  // 工具面板的主键：按下去发一个任务。发送中原地转（不改宽）；这条链有一轮在等结果时淡下去（一次只等一轮）；没发成在键下面写原因。
  import { t } from '../../../../lib/i18n.js';
  import { icon as ic } from '../../../../modules/studio/icons.js';

  let { label = '', icon = '', busy = false, disabled = false, onrun } = $props();

  let sending = $state(false), err = $state('');
  async function go() {
    if (sending || busy || disabled) return;
    sending = true; err = '';
    try {
      const r = await onrun?.();
      if (r && r.ok === false) err = r.error || t('生成失败');
    } finally { sending = false; }
  }
</script>

<button class="bw-btn pri" class:sending type="button" disabled={busy || disabled} aria-busy={sending} onclick={go}
  title={busy ? t('此编辑链中有一轮正在生成') : null}>
  <span class="bw-btn-ic">{#if sending}<span class="bw-spin" aria-hidden="true"></span>{:else if icon}{@html ic(icon)}{/if}</span><span>{label}</span>
</button>
{#if err}<p class="bw-err">{@html ic('warn')}<span>{err}</span></p>{/if}
