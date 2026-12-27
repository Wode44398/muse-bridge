<script>
  // 要开新设置外壳、它还在下载时的一小条提示。不挡住底下：人可以去别处，去了就算不开了（host.svelte.js）。
  // 晚一点才出：多数时候几十毫秒就好，一闪反而像出了错
  import { t } from '../lib/i18n.js';
</script>

<div class="w" role="status"><i aria-hidden="true"></i>{t('正在加载设置…')}</div>

<style>
  .w { position: fixed; left: 50%; bottom: calc(108px + var(--sab, 0px)); z-index: 60; transform: translateX(-50%); display: flex; align-items: center; gap: 9px; padding: 10px 16px; border-radius: 20px; background: rgba(38, 36, 32, .94); color: #f1ece2; font-size: 14px; line-height: 20px; white-space: nowrap; pointer-events: none; animation: in 160ms 250ms ease-out both; }
  i { width: 13px; height: 13px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: spin .8s linear infinite; }
  @keyframes in { from { opacity: 0; } }
  @keyframes spin { to { transform: rotate(1turn); } }
</style>
