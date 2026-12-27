<script>
  // 宽屏右栏在没选任何一页时的样子：分页扇，下面是服务器与我的设备。看得见什么由身份定，和左栏同一份判断；取不到的不写。
  import { untrack } from 'svelte';
  import { me, pluginOn } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { devices, loadDevices } from '../../lib/devices.svelte.js';
  import { Act, Empty, Fan, Key, Page, Rings, Row, Scales, Section, Spring, TEXT, clamp, latency } from '../ui.js';
  import { env } from '../context.svelte.js';
  import { pendingItems } from '../restart.svelte.js';
  import { keepArches, myUsage } from '../state/arches.svelte.js';
  import { lastOn } from '../adapters/devices.svelte.js';
  import { whenText } from '../state/serverView.js';
  import { lineBrief, memberCount, statusWords, watchBrief } from '../state/brief.svelte.js';
  import { useShell } from './ctx.js';
  import { paint, shift } from './flight.svelte.js';
  import { onReconnect } from './reconnect.svelte.js';
  import { shown } from './rows.svelte.js';
  import RestartRow from './RestartRow.svelte';
  /** items：扇上哪几家，由外壳给（水面在不在也看它）；calm：水面到位了，扇子等它再打开 */
  let { items = [], calm = true, room = 0, onscroll = undefined, active = true } = $props();
  const { nav, flight } = useShell();
  const can = (id) => { const p = env.page(id); return !!p && shown(p); };
  $effect(() => { keepArches(items); });

  const server = $derived(can('server/overview')), members = $derived(can('server/members')), own = $derived(can('me/devices') && pluginOn('devices'));
  $effect(() => { const m = members; return untrack(() => watchBrief({ members: m })); });
  $effect(() => { if (own) loadDevices(true); });
  onReconnect(() => { if (own) loadDevices(true); });
  const line = $derived(server ? lineBrief() : null), share = (ms) => latency(false).share(ms || 30);
  const list = $derived([...devices.list].filter((d) => !d.revoked).sort((a, b) => Number(b.online) - Number(a.online)));
  const online = $derived(list.filter((d) => d.online).length);
  const kind = (d) => { const p = `${d.platform || ''} ${d.client?.platform || ''}`.toLowerCase(); return /android|ios|phone/.test(p) ? 'phone' : 'laptop'; };
  const when = (d) => whenText(lastOn(d), { day: true }) || t('从未连接');
  const use = $derived(myUsage());
  const meters = $derived(use ? [['day', t('今天'), use.today?.turns || 0, use.limits?.dayTurns], ['week', t('最近 7 天'), use.week?.turns || 0, use.limits?.weekTurns]].filter((x) => x[3]).map(([id, label, n, cap]) => ({ id, label, p: n / cap, n, unit: t('/ {n} 轮', { n: cap }), hot: n / cap >= .9 })) : []);
  const pending = $derived(pendingItems().length);

  // 从某一家退回来的：扇子由那一页的额度收回来，不再自己打开一次
  let fan = $state(), box = $state(null), holder = $state(), scrolled = $state(0), entered = untrack(() => !!flight.layer);
  const show = new Spring(entered ? 1 : 0, TEXT);
  $effect(() => (fan && items.length ? flight.home({ fan: () => fan, y: () => 318 - scrolled }) : undefined));
  const fl = $derived(flight.layer);
  paint(() => { if (!fl || !box) return null; const o = 1 - flight.gone, y = shift(flight.pan); return [[box.querySelector('.lk-hd'), o, y], [holder, 1, y], [box.querySelector('.lk-flow'), o, y]]; }, () => box);
  $effect(() => { if (fan && items.length && active && calm && !entered) untrack(() => { entered = true; show.set(1); fan.enter(); }); });
  $effect(() => { onscroll?.(scrolled); });
  const pad = $derived(Math.max(40, (room - 800) / 2));
</script>

<Page title={me.kind === 'none' ? t('设置') : 'Bridge'} subs={me.kind === 'none' ? [t('未登录')] : statusWords()} class="scroll" shore={false} y={items.length ? 318 : null} {pad} bind:scrolled bind:scroller={box}>
  {#if items.length}<div bind:this={holder}><div style:opacity={clamp(show.v)}><Fan bind:this={fan} {items} Y={318} line={false} sel={fl ? flight.id : ''} p={flight.p} hold={flight.dip} away={flight.away} flown={flight.flown} onopen={(id) => flight.open(items.find((x) => x.id === id))} /></div></div>{/if}
  <div class="lk-flow wide hm" class:after={items.length > 0}>
    <div class="lk-duo">
      {#if me.kind === 'none'}
        <Section title={t('账户')}><Row icon="users" label={t('登录')} chev="go" onclick={() => nav.go({ page: 'me/login' })} /></Section>
      {/if}
      {#if server}
        {#snippet more()}{#if pending}<span class="lk-hx"><Key />{t('{n} 项待处理', { n: 1 })}</span>{/if}{/snippet}
        <Section title={t('服务器')} act={more}>
          {#if line}{@const go = can('server/network')}
            <Row label={line.host} value={line.ms ? `${line.ms} ms` : ''} chev={go ? 'go' : ''} onclick={go ? () => nav.go({ page: 'server/network' }) : null}>{#snippet lead()}<Rings radii={[share(line.ms), ...line.all.map(share)]} at={0} on s={24} />{/snippet}</Row>{/if}
          <RestartRow />
          {#if members}<Row icon="users" label={t('成员')} value={memberCount() ? t('{n} 人', { n: memberCount() }) : ''} chev="go" onclick={() => nav.go({ page: 'server/members' })} />
          {:else}<Row icon="server" label={t('概况')} chev="go" onclick={() => nav.go({ page: 'server/overview' })} />{/if}
        </Section>
      {:else if meters.length}
        <Section title={t('用量')}><div class="use"><Scales items={meters} label={t('用量')} /></div></Section>
      {/if}
      {#if own}
        <Section title={t('我的设备')} note={online ? t('{n} 台在线', { n: online }) : ''}>
          {#each list.slice(0, 3) as d (d.id)}<Row icon={kind(d)} label={d.name} value={d.online ? t('在线') : when(d)} off={!d.online} chev="go" onclick={() => nav.go({ page: 'me/device', arg: d.id })} />{/each}
          {#if !list.length}{#if devices.loaded}<Empty text={t('暂无设备')} />{:else if !devices.err}<Row loading />{:else}<Row label={t('读取失败')}>{#snippet trail()}<Act onclick={() => loadDevices(true)}>{t('重试')}</Act>{/snippet}</Row>{/if}{/if}
        </Section>
      {/if}
    </div>
  </div>
</Page>

<style>
  .hm:global(.after) { padding-top: 10px; }
  .use { border-top: 1px solid var(--lk-line); padding-top: 14px; }
</style>
