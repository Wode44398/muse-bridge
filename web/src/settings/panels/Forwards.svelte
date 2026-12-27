<script>
  // 端口转发：一条一行，电脑离线时写明、只剩删除。删了能马上再建，不问
  import { slide } from 'svelte/transition';
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { devices, forwards, forwardShareUrl } from '../../lib/devices.svelte.js';
  import { Act, DUR, Empty, Row, reduced, usePage } from '../ui.js';
  import { forwardable } from '../adapters/devices.svelte.js';
  import { act, acting, broke } from '../write.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { nav } = useShell(), pg = usePage();
  const list = $derived(forwards.list.map((f) => {
    const d = devices.list.find((x) => x.id === f.deviceId), at = { item: f.token };
    return { f, at, off: !!d && !d.online, port: t('端口 {port}', { port: f.port }), who: f.deviceName || d?.name || '', url: forwardShareUrl(f).replace(/^https?:\/\//, ''), why: broke('devices.openForward', at) || broke('devices.copyForward', at) || broke('devices.dropForward', at) };
  }));
  const run = (what, at) => act(`devices.${what}`, at, { inline: true });
</script>

{#each list as x (x.f.token)}
  <div transition:slide|local={{ duration: reduced() ? 0 : DUR.base }}>
    <Row id="devices.forwards:{x.f.token}" label={x.f.label || x.port} sub={[x.who, x.f.label ? x.port : ''].filter(Boolean).join(' · ')} off={x.off} value={x.off ? t('设备离线') : !pg.tight ? x.url : ''} state={x.why ? 'broken' : ''} error={x.why}>
      {#snippet trail()}
        {#if !x.off}<Act onclick={() => run('openForward', x.at)}>{t('打开')}</Act><Act done={x.why ? '' : t('已复制')} busy={acting('devices.copyForward', x.at)} onclick={() => run('copyForward', x.at)}>{t('复制')}</Act>{/if}
        <Act disabled={ui.offline} busy={acting('devices.dropForward', x.at)} busyText={t('正在删除…')} onclick={() => run('dropForward', x.at)}>{t('删除')}</Act>
      {/snippet}
    </Row>
  </div>
{:else}{#if forwards.err}<Row label={t('读取失败')} />{:else if forwards.loaded}<Empty text={t('暂无端口转发')} />{:else}<Row loading />{/if}{/each}
{#if forwardable().length}<Row id="devices.newForward" icon="plus" label={t('新建转发')} onclick={() => nav.push({ page: 'me/forward-new' })} />
{:else if devices.loaded}<Row id="devices.noForward" label={t('暂无可转发端口的电脑')} sub={t('需要新版桌面客户端在线')} />{/if}
