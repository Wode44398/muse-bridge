<script>
  // 「属于别处的工作组」的标记（维护者 12-10）：工作组的成员住在组的协作空间外面时（派活时指定了别的文件夹），它在自己住的文件夹里
  // 是一条普通行——摆法只在组自己的协作空间里收块。这一行的行尾放这枚标记：组的分段环（同输入框的协作芯片）+ 组所在的工作空间名。
  //   点标记 = 看这个组：锚在标记上的一张卡（AwayPop），整组列出来，这一条垫选中色；点卡里的行跳到那条会话（规划者那一行跳过去后
  //   侧栏落在它的组块上）。点行本身照旧打开会话——「看」和「做」分开。
  //   有悬停的设备上悬停这枚标记，组块里它那一行描一圈（reveal.js 的 peer）。
  // 这条会话不在任何成块的工作组里、协作功能没开时不产生任何节点。
  //
  // 页面怎么挂：放在这条会话那一行的容器里、行的主按钮外面（不能套在按钮里），一般在标题之后、行尾的「更多」之前。
  // 行尾的「更多」是悬停才浮出来、绝对定位压在行尾的那种时，悬停时给这枚标记让出位置（页面自己的样式，认 .co-aw）。
  import { onMount } from 'svelte';
  import Mark from '../Mark.svelte';
  import AwayPop from './AwayPop.svelte';
  import { t } from '../../../lib/i18n.js';
  import { farSel, peer } from './reveal.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';
  import './fx.css';

  // agent：本页是哪一家；sessionId：这一行的会话 id。onopen(会话 id, { agent, el })：卡里点了本页这一家的会话（接页面原有的打开函数）。
  let { agent = '', sessionId = '', dark = false, onopen = null, source = pageSource } = $props();

  onMount(() => source.use?.());
  const a = $derived(source.on && sessionId && typeof source.awayRow === 'function' ? source.awayRow(agent, sessionId) : null);
  let open = $state(false);
  let el = $state(null);
  const name = $derived(a ? (a.home ? a.home.name : t('工作组')) : '');
  const label = $derived(a ? t('属于 {space} 的工作组：{goal}，已回报 {done} 项，共 {total} 项', { space: name, goal: a.G.goal || '', done: a.done, total: a.total }) : '');
  const key = $derived(`${agent}:${sessionId}`);
  const hover = (on) => (e) => { if (e.pointerType === 'mouse') peer(farSel(agent, sessionId), on); };
  // 卸载（会话离组、行被重画）时把对面的描边收掉
  $effect(() => () => peer(farSel(agent, sessionId), false));
</script>

{#if a}
  <button type="button" class="aw co-aw co-page" class:dark class:on={open} bind:this={el} data-co-away={key} data-no-drag data-lp-ignore
    aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label}
    onpointerdown={(e) => e.stopPropagation()} oncontextmenu={(e) => e.stopPropagation()}
    onpointerenter={hover(true)} onpointerleave={hover(false)}
    onclick={(e) => { e.stopPropagation(); e.preventDefault(); open = !open; }}>
    {#if a.segs && a.segs.length}<Mark ringOnly segs={a.segs} size={12} />{/if}
    <span class="nm">{name}</span>
  </button>
  {#if open && el}
    <AwayPop anchor={el} {agent} {sessionId} G={a.G} home={a.home} {dark} {onopen} {source} onclose={() => (open = false)} />
  {/if}
{/if}

<style>
  .aw { flex: 0 1 auto; min-width: 0; max-width: 118px; display: inline-flex; align-items: center; gap: 5px; height: 22px; margin: 0; padding: 0 7px 0 5px;
        border: 0; border-radius: 7px; background: none; color: var(--co-fg3, inherit); font: inherit; font-size: 12px; line-height: 1; white-space: nowrap; cursor: pointer;
        -webkit-tap-highlight-color: transparent; touch-action: manipulation; transition: background-color .15s, color .15s, box-shadow .15s; }
  .aw.on { background: var(--co-sel, var(--co-hover, transparent)); color: var(--co-fg, inherit); }
  @media (hover: hover) and (pointer: fine) { .aw:hover { background: var(--co-sel, var(--co-hover, transparent)); color: var(--co-fg, inherit); } }
  .aw:active { background: var(--co-sel, var(--co-hover, transparent)); }
  .aw:focus-visible { outline: 2px solid var(--co-fg2, currentColor); outline-offset: 1px; }
  .nm { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
</style>
