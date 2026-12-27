<script>
  // 我的设备：一台一行，在线与否、允许 agent 做到哪一步各占一列；手机上两样叠在一起。离线的写最后一次在线的时间
  import { t } from '../../lib/i18n.js';
  import { devices } from '../../lib/devices.svelte.js';
  import { Empty, Row, usePage } from '../ui.js';
  import { mine, stateText, systemText, tierText } from '../adapters/devices.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { nav } = useShell(), pg = usePage(), list = $derived(devices.list);
</script>

{#each list as d (d.id)}
  {@const tier = tierText(d)}
  <Row id="devices.list:{d.id}" icon="laptop" label={d.name} tag={mine(d) ? t('此设备') : ''} sub={[systemText(d), d.client?.version ? t('客户端 {v}', { v: d.client.version }) : ''].filter(Boolean).join(' · ')} off={!d.online} chev="go" onclick={() => nav.push({ page: 'me/device', arg: d.id })}>
    {#snippet trail()}{#if !pg.tight}<span class="lk-qy">{stateText(d)}</span><span class="lk-qy lv">{tier}</span>{:else}<span class="stk"><span>{stateText(d)}</span><span>{tier}</span></span>{/if}{/snippet}
  </Row>
{:else}
  {#if devices.loaded}<Empty text={t('在电脑上安装 Bridge 桌面客户端并登录同一账号后，设备将显示在此处。')} />
  {:else if devices.err}<Row label={t('读取失败')} />
  {:else}<Row loading /><Row loading />{/if}
{/each}

<style>
  .lv { min-width: 58px; text-align: right; }
  .stk { display: grid; justify-items: end; font-size: 14px; line-height: 20px; color: var(--lk-ink2); white-space: nowrap; }
</style>
