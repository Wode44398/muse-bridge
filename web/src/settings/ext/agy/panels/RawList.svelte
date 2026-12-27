<script>
  // agy 换了输出格式、清单认不出来时，把它原样写的给人看
  import { t } from '../../../../lib/i18n.js';
  import { cellOf } from '../../../adapters/index.js';
  let { from } = $props();
  const raw = $derived(String(cellOf(from)?.value || ''));
</script>
<p class="lk-hint">{t('无法识别 agy 的输出，以下为原始内容。')}</p>
<pre>{raw}</pre>
<style>
  pre { margin: 0; padding: 0 0 16px; font: 12px/18px var(--lk-mono); color: var(--lk-ink2); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
</style>
