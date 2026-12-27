<script>
  // 当场查来的系统信息与截屏，跟在按它的那两行下面
  import { t } from '../../lib/i18n.js';
  import { Act, Row } from '../ui.js';
  import { closeShot, probeOf } from '../adapters/serverDevices.svelte.js';
  import { sysRows } from '../state/deviceView.js';
  let { arg, show = 'sys' } = $props();
  const got = $derived(probeOf(arg)), shot = $derived(got.shot);
</script>

{#if show === 'sys'}{#each sysRows(got.sys) as r (r.label)}<div class="in"><Row label={r.label} value={r.value.length > 26 ? '' : r.value} sub={r.value.length > 26 ? r.value : ''} /></div>{/each}
{:else if shot}
  <figure><img alt={t('远程屏幕')} src="data:{shot.mimeType || 'image/jpeg'};base64,{shot.image}" /><figcaption><span>{shot.fw || shot.w} × {shot.fh || shot.h}</span><Act onclick={() => closeShot(arg)}>{t('收起')}</Act></figcaption></figure>
{/if}

<style>
  .in { padding-left: 20px; }
  figure { margin: 0; padding: 4px 0 14px; }
  img { display: block; max-width: 100%; border-radius: 12px; box-shadow: 0 0 0 .5px rgba(128, 120, 108, .5); }
  figcaption { display: flex; justify-content: space-between; align-items: center; padding-top: 8px; font-size: 13px; color: var(--lk-ink2); }
</style>
