<script>
  // 从名称或路径安装插件：服务器上跑 agy plugin install，要等几秒到几十秒
  import { t, tr } from '../../../../lib/i18n.js';
  import { api } from '../../../../lib/api.js';
  import { errorText } from '../../../../lib/adminUserChange.js';
  import { showToast } from '../../../../lib/toast.svelte.js';
  import { LineForm } from '../../../ui.js';
  import { plugins } from '../cli.svelte.js';
  let what = $state(''), busy = $state(false), why = $state('');
  async function install(target) {
    if (busy) return;
    busy = true; why = '';
    try { plugins.take(await api.post('/api/agy/plugins/install', { target })); what = ''; showToast(t('已安装')); }
    catch (e) { why = tr(errorText(e)) || t('安装失败'); }
    finally { busy = false; }
  }
</script>
<div class="f" data-row="agyPlugins.install">
  <LineForm bind:value={what} label={t('名称或路径')} placeholder="plugin@marketplace" yes={t('安装')} {busy} busyText={t('正在安装…')} onsubmit={install} />
  {#if why}<p class="lk-hint bad" role="alert">{why}</p>{/if}
</div>
<style>
  .f { border-top: 1px solid var(--lk-line); }
  .bad { color: var(--lk-red); padding-top: 4px !important; }
</style>
