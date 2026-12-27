<script>
  // 网络的头图：几条线路是同一座门洞上的几圈券，半径是延迟。正在用的那圈是实的；近 24 小时断过的时段是红点，没有记录的时段只有一道细线。
  // 一条线路的延迟都没有（没有公网、又量不到此刻这一条）就没有图，整页在岸上。
  import { untrack } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { isNativeDesktop } from '../../../lib/nativeDesktop.js';
  import { Head, Lines, Spring, TEXT, clamp, useLook, usePage } from '../../ui.js';
  import { rings, routes } from '../../adapters/network.svelte.js';
  import { cx } from '../../context.svelte.js';
  import { useShell } from '../../shell/ctx.js';
  import { lit } from '../../state/overview.svelte.js';
  let { calm = true } = $props();
  const pg = usePage(), lk = useLook(), { nav } = useShell();
  const wet = $derived(pg.Y !== undefined), list = $derived(rings()), active = $derived(routes().find((r) => r.active)?.id ?? null);
  // 正在用的那一条还没量到时先不画别的圈：没有主次，读数也没有着落
  const first = $derived(list.some((l) => l.id === active) ? list : []);
  const me = $derived({ icon: isNativeDesktop() || !cx.touch ? 'laptop' : lk.phone ? 'phone' : 'tablet', label: isNativeDesktop() || !cx.touch ? t('此电脑') : lk.phone ? tc('线路', '此手机') : t('此设备') });

  // 宽屏的水面由外面的岸画，还在升降时圈不画，到位了、读到了再码起来；手机上一页一条，由图画
  let art = $state(), entered = false;
  const show = new Spring(untrack(() => (calm ? 1 : 0)), TEXT);
  $effect(() => { if (calm) untrack(() => show.set(1)); });
  $effect(() => { if (calm && art && first.length && !entered) untrack(() => { entered = true; art.enter(); }); });
</script>

<Head title={t('网络')} />
{#if wet}<div style:opacity={clamp(show.v)}>{#if first.length}<Lines bind:this={art} lines={first} {active} {me} line={lk.phone} bind:hot={lit.line} onpick={(id) => nav.push({ page: 'server/line', arg: id })} />{:else}<Lines lines={[]} active="" {me} line={lk.phone} />{/if}</div>
{:else}<div class="dry"></div>{/if}

<style>
  .dry { height: 112px; }
  :global(.look.phone) .dry { height: 158px; }
</style>
