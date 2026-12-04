<script>
  // 号池行里的「已冻结 · 18:30 解冻」状态标（只看不点；冻结 / 解冻的动作在行尾的按钮上）。
  // skin：'desk' 桌面设置的墨与象牙 / 'ios' 手机设置。刚冻上（几秒内）时雪花画出来，翻页回来的老冻结不重演。
  import Snowflake from './Snowflake.svelte';
  import { freezeClock, frozenShort } from '../lib/poolFreeze.svelte.js';
  let { acc, skin = 'desk' } = $props();
  const fresh = $derived(!!acc?.frozenAt && freezeClock.now - acc.frozenAt < 4000);
  const text = $derived(frozenShort(acc, freezeClock.now));
</script>

{#if text}
  <span class="frz {skin}" class:fresh title={text}>
    <Snowflake size={skin === 'ios' ? 12 : 11} stroke={skin === 'ios' ? 1.9 : 1.8} play={fresh} />
    <span class="tx">{text}</span>
  </span>
{/if}

<style>
  /* 中性色：三个号池共用，不带哪一家的品牌色；底色只比卡面深一层，靠线稿与排版认出来 */
  .frz { flex: none; display: inline-flex; align-items: center; gap: 4px; max-width: 100%; white-space: nowrap; font-weight: 600; letter-spacing: .2px; }
  .tx { overflow: hidden; text-overflow: ellipsis; }
  .frz.desk { padding: 0 7px 0 6px; border-radius: 5px; font-size: 10.5px; line-height: 17px; color: var(--dsk-ink);
    background: color-mix(in srgb, var(--dsk-ink) 7%, transparent); box-shadow: inset 0 0 0 1px var(--dsk-line-strong); }
  .frz.ios { padding: 0 7px 0 6px; border-radius: 6px; font-size: 11px; line-height: 18px; color: var(--i-label);
    background: var(--i-fill3); }
  .fresh { animation: frz-in 360ms cubic-bezier(.165, .84, .44, 1) both; }
  @keyframes frz-in { from { opacity: 0; transform: translateX(-4px); } }
  @media (prefers-reduced-motion: reduce) { .fresh { animation: none; } }
</style>
