<script>
  // 安卓 App 的下载二维码：手机相机扫开就能下。公网与局域网地址都有时可以换一个。
  import { t } from '../../lib/i18n.js';
  import { Act } from '../ui.js';
  import { serverInfoNow } from '../adapters/download.svelte.js';
  import { createDownload } from '../state/download.svelte.js';
  const dl = createDownload({ active: () => true, info: serverInfoNow });
</script>

<div class="qr">
  <div class="code" class:wait={!dl.dlQr} role="img" aria-label={t('安卓 App 下载二维码')}>{#if dl.dlQr}{@html dl.dlQr}{/if}</div>
  <div class="to">
    <span class="url">{dl.dlUrl}</span>
    {#if dl.dlUrls.lan && dl.dlUrls.pub}<Act onclick={() => { dl.dlWhich = dl.dlPick === 'pub' ? 'lan' : 'pub'; }}>{dl.dlPick === 'pub' ? t('改用局域网地址') : t('改用公网地址')}</Act>{/if}
  </div>
</div>

<style>
  .qr { display: flex; align-items: center; gap: 20px; padding: 14px 0; border-top: 1px solid var(--lk-line); }
  /* 暗色主题里也要白底，反白的码很多相机认不出 */
  .code { flex: none; width: 148px; height: 148px; padding: 10px; border-radius: 12px; background: #fff; box-shadow: 0 0 0 .5px var(--lk-line); }
  .code.wait { background: var(--lk-fill); }
  .code :global(svg) { width: 100%; height: 100%; }
  .to { min-width: 0; display: grid; justify-items: start; gap: 10px; }
  .url { color: var(--lk-ink2); font-size: 13px; line-height: 19px; overflow-wrap: anywhere; user-select: text; }
</style>
