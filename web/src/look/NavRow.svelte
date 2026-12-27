<script>
  // 通往某一页的一行。没有图标的也占着图标那一列，标签才在一条线上。side：宽版左栏的样子；sub：左栏里就地展开的子页；都不给是手机根页的入口。待处理的行尾放一块龙门石，不写数；tag 是一个很轻的小字
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import Ic from './Ic.svelte';
  import Key from './Key.svelte';
  import Mark from './Mark.svelte';
  let { label = '', icon = '', mark = '', value = '', tone = '', tag = '', on = false, parent = false, expanded = undefined, side = false, sub = false, id = '', flash = false, onclick } = $props();
</script>
<button type="button" class={sub ? 'lk-nk' : 'lk-nr'} class:side class:on class:par={parent} class:flash aria-current={on ? 'page' : null} aria-expanded={expanded} data-row={id || null} {onclick}>
  {#if !sub}<span class="lk-ni">{#if mark}<Mark id={mark} s={side ? 20 : 22} alt={false} />{:else if icon}<Ic n={icon} s={side ? 20 : 22} />{/if}</span>{/if}
  <span class="lk-nl" use:fadeOverflow>{label}</span>
  {#if tone || tag || (value && !side && !sub)}<span class="lk-nv">{#if tag}<i class="lk-tag">{tag}</i>{/if}{#if tone}<Key k={tone} s={sub ? 11 : 12} />{/if}{side || sub ? '' : value}</span>{/if}
  {#if !side && !sub}<span class="lk-cv"><Ic n="chev" s={15} /></span>{/if}</button>
