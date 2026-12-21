<script>
  import { canCopyImage, copyImage } from '../preview/kit/actions.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { icon } from '../../modules/studio/icons.js';
  import { mediaSrc } from '../../modules/studio/media.svelte.js';

  let { asset, onclose } = $props();
  const item = $derived(asset?.kind === 'image' ? { kind: 'image', url: mediaSrc(asset) } : null);
  async function copy() {
    const result = copyImage(item);
    onclose?.();
    if (await result) showToast(t('已复制图片'));
    else showToast(t('无法复制图片'), 'err');
  }
</script>

{#if canCopyImage(item)}
  <button class="wm-i" role="menuitem" onclick={copy}>{@html icon('copy')}{t('复制图片')}</button>
{/if}
