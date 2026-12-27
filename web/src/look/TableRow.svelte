<script>
  // 表里的一行：和 Row 同一套线与悬停，列宽由 cols（grid-template-columns）定。点开的动作排在行下，确认也在行下。
  // 三档：cols 宽版；slim 右栏窄于 700（平板竖屏、小窗口）；narrow 手机，或右栏窄于 520（usePage().tight）。少给一档就用更窄的那一档，再没有才用 cols。
  // 只在宽版出现的格子加 class="lk-wide"，它在另外两档自己收起，列数才对得上。
  // head 是表头那一行；没有 onclick 也没有 detail 的就是一行纯文字，整张表都这样时表头给 flat，不留箭头那一列
  import Ask from './Ask.svelte';
  import Fold from './Fold.svelte';
  import Ic from './Ic.svelte';
  import { useLook, usePage } from './context.svelte.js';
  import { hover } from './gesture.js';
  let { cols, slim = '', narrow = '', head = false, flat = false, two = false, open = false, off = false, hov = false, id = '', kind = '', disabled = false, onclick = undefined, onhover = undefined, detail = null, ask = null, onask = null, children } = $props();
  const lk = useLook(), pg = usePage(), arrow = $derived(!head && (onclick || detail)), grid = $derived((lk.phone ? narrow : pg.tight ? narrow || slim : pg.slim ? slim || narrow : '') || cols);
</script>
<svelte:element this={arrow ? 'button' : 'div'} type={arrow ? 'button' : null} class="lk-rw {kind}" class:th={head} class:two class:hov class:offl={off} data-row={id || null} disabled={arrow && disabled ? true : null} style:grid-template-columns={grid + (arrow || (head && !flat) ? ' 15px' : '')} aria-expanded={detail ? open : null}
  onclick={arrow ? onclick : null} use:hover={onhover} role={arrow ? null : 'group'}>{@render children?.()}{#if arrow}<span class="lk-cv" class:up={open && detail}><Ic n="chev" s={15} /></span>{:else if head && !flat}<span></span>{/if}</svelte:element>
{#if detail}<Fold {open}><div class="lk-acts">{@render detail()}</div>{#if onask}<Ask {ask} onclose={onask} />{/if}</Fold>{/if}
