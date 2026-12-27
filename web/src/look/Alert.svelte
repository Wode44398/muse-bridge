<script>
  // 读取失败：浮在返回钮（或标识）旁边，全站一句话、一个动作、一个位置，不推动下面的内容
  import { fade } from 'svelte/transition';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  import Key from './Key.svelte';
  import { DUR } from './motion.svelte.js';
  /** at：手上的数据是几点的；从没读到过就不给。没有 onretry 就不出重试（断线时重读没有用，连上以后自己会读） */
  let { at = '', busy = false, onretry = null } = $props();
</script>
<div class="lk-fpill alert" role="alert" transition:fade={{ duration: DUR.quick }}><Key k="err" /><span use:fadeOverflow>{at ? t('读取失败，显示 {at} 的数据', { at }) : t('读取失败')}</span>{#if onretry}<button type="button" aria-busy={busy || null} onclick={() => !busy && onretry?.()} class:busy><Ic n="refresh" s={16} />{busy ? t('正在读取') : t('重试')}</button>{/if}</div>
