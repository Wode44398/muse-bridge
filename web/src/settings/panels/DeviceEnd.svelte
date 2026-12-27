<script>
  // 断开、吊销、删除一台设备。在线时断开与吊销并在一个确认里选，先选能自己恢复的那种；已经吊销的只剩删除
  import { t, tc } from '../../lib/i18n.js';
  import { devices } from '../../lib/devices.svelte.js';
  import { Row } from '../ui.js';
  import { act, acting, blocked, broke } from '../write.svelte.js';
  import { ui } from '../../lib/state.svelte.js';
  let { arg } = $props();
  const d = $derived(devices.list.find((x) => x.id === arg)), at = $derived({ arg });
  let open = $state(false);
  const go = (what) => { open = false; act(`devices.${what}`, at, { inline: true }); };
  const why = $derived(broke('devices.stop', at) || broke('devices.revoke', at) || broke('devices.delete', at)), busy = $derived(acting('devices.stop', at) || acting('devices.revoke', at) || acting('devices.delete', at));
  const label = $derived(d?.revoked ? tc('device', '删除设备') : d?.online ? t('断开或吊销设备') : t('吊销设备'));
  const ask = $derived(!open || !d ? null : d.revoked ? { q: t('删除「{name}」？', { name: d.name }), t: t('设备将从列表中移除，它的端口转发一并删除。'), yes: t('删除'), red: true, fn: () => go('delete') }
    : d.online ? { q: t('断开或吊销「{name}」？', { name: d.name }), opts: [{ t: t('断开'), d: t('客户端将自动重新连接'), yes: t('断开') }, { t: t('吊销'), d: t('该电脑需重新登录才能连接'), yes: t('吊销'), red: true }], fn: (/** @type {number} */ i) => go(i ? 'revoke' : 'stop') }
    : { q: t('吊销「{name}」？', { name: d.name }), t: t('该电脑需重新登录才能连接。'), yes: t('吊销'), red: true, fn: () => go('revoke') });
</script>

{#if d}<Row danger {label} value={busy ? t('处理中…') : ''} disabled={busy || ui.offline} stale={ui.offline || blocked('devices.name', at) === 'stale'} state={why ? 'broken' : ''} error={why} onretry={() => (open = true)} onclick={() => (open = !open)} {ask} onask={() => (open = false)} />{/if}
