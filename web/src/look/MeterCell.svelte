<script>
  // 表里的一项用量：一条尺寸线，线后写百分数，线下写重置时间；手机上一行排开，前面写它是哪一项。p 是用了几成，null 是没有数；给了 rest 就是还剩几成，读屏也照着念
  import { t } from '../lib/i18n.js';
  import Meter from './Meter.svelte';
  import { HOT } from './geom.js';
  import { leftPct } from './leaf.js';
  let { p = null, label = '', note = '', on = false, hot = undefined, name = 0, rest = false } = $props();   // on：图上正在量的就是这一项，线粗一档；name：手机上名字那一格要多宽（px），各项取最长的才对得齐
  const nil = $derived(p === null || p === undefined), pct = $derived(rest ? leftPct(p ?? 0) : p > .995 && p < 1 ? 99 : Math.round(Math.min(1, Math.max(0, p ?? 0)) * 100) + ''), high = $derived(hot ?? (rest ? 1 - p : p) >= HOT);
</script>
<span class="lk-qb" class:nil class:hot={!nil && high} style:--lk-ul={name ? `${name}px` : null} role="img" aria-label={[label, nil ? note || t('无数据') : rest ? t('剩余 {n}%', { n: pct }) : t('已用 {n}%', { n: pct }), nil ? '' : note].filter(Boolean).join(t('，'))}>
  {#if nil}<i>{note || '—'}</i>{:else}<u>{label}</u><Meter {p} hot={high} {on} move /><b>{pct}%</b>{#if note}<em>{note}</em>{/if}{/if}</span>
