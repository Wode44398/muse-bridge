<script>
  // 更换服务器：填地址；安卓 App 也能扫另一台设备上的配对二维码；此电脑装了服务器的桌面客户端能换回它。
  // 断线时设置里就靠它改地址，所以随外壳一起下载（panels/index.js 的 PINNED）。
  import { onDestroy } from 'svelte';
  import { ui } from '../../../lib/state.svelte.js';
  import { t, tc } from '../../../lib/i18n.js';
  import { inAndroidApp } from '../../../lib/pluginPanels.svelte.js';
  import { getServerBase } from '../../../lib/server.js';
  import { isNativeDesktop } from '../../../lib/nativeDesktop.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { Btn, Field, Foot, Row } from '../../ui.js';
  import { leave } from '../../guard.js';
  import { changeServer, clientLink } from '../../state/server-address.js';
  let { onclose } = $props();
  let address = $state(isNativeDesktop() ? '' : getServerBase() || ''), why = $state(''), going = $state('');
  /** 桌面客户端连着哪种服务器 */
  let link = $state.raw(/** @type {any} */ (null)), alive = true;
  onDestroy(() => { alive = false; });
  // 连着此电脑上的服务器时不预填：那是只有客户端自己用的本机地址
  clientLink().then((s) => { link = s; if (s?.kind === 'remote' && !address) address = s.origin || ''; });
  async function change(how) {
    if (going) return;
    going = how; why = '';
    try { if (await changeServer(address, { local: how === 'local', alive: () => alive })) { onclose?.(); showToast(t('正在连接新的服务器…')); } }
    catch (e) { why = e?.message || t('更换失败，请重试'); }
    going = '';
  }
  // 扫到的那台替换当前的连接与登录，和填地址是一回事
  async function scan() { if (!(await leave('close'))) return; onclose?.(); ui.pairScan = { mode: 'connect' }; }
</script>

<form onsubmit={(e) => { e.preventDefault(); change('address'); }}>
  <Field label={t('服务器地址')} bind:value={address} placeholder="https://bridge.example.com" mode="url" bad={why} focus oninput={() => (why = '')} />
  {#if inAndroidApp()}<Row icon="qr" label={t('扫描二维码')} chev="go" onclick={scan} />{/if}
  {#if link?.serverComponent && link.kind !== 'managed'}<Row icon="server" label={t('使用本机服务器')} value={going === 'local' ? t('正在连接…') : ''} chev="go" disabled={!!going} onclick={() => change('local')} />{/if}
  {#if link?.kind === 'managed'}<p class="lk-hint stops">{t('更换后，此电脑上的服务器将停止运行，进行中的对话将中断。')}</p>{/if}
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" busy={going === 'address'} busyText={t('正在连接…')} disabled={going === 'local'}>{tc('connection', '更换')}</Btn></Foot>
</form>

<style>
  .stops { padding: 12px 0 0; }
</style>
