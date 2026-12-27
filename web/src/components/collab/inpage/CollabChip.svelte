<script>
  // 仅为当前会话的工作组提供入口，空间总览留在侧栏。
  // 开合由页面管（open / ontoggle），卡也由页面挂——它不能放在会横向滚动、会裁切的芯片行里，见 CollabPop 的说明。
  // 这条会话所在的文件夹不是协作空间（space 为 null）、协作功能没开时不产生任何节点。
  // 尺寸与底色照各页自己那一排芯片给（--co-chip-*，见 pageTokens.css）；放在会裁切的一排里时它自己不缩（flex: none）。
  // 协作的小图形也可以由页面给（icon 片段，用那一排芯片自己的图标体系画，比如 Claude 页给 Anthropicons 的 U+E106）；不给就画 Glyph 的 team。
  import { onMount } from 'svelte';
  import Mark from '../Mark.svelte';
  import Glyph from './Glyph.svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';

  // agent：本页是哪一家；sessionId：输入框所在的这条会话（新对话还没有 id 就传 ''）；space：这条会话所在的协作空间（spaceOf 的结果）。
  // open：卡开着没有；ontoggle(要变成的状态)：点了芯片。el（可绑定）：芯片的按钮元素，交给 CollabPop 当锚点。
  // icon：可选的片段，画协作的小图形（只画、不带读屏文字）。
  let { agent = '', sessionId = '', space = null, open = false, dark = false, ontoggle = null, el = $bindable(null), source = pageSource, icon = null } = $props();

  onMount(() => source.use?.());
  const st = $derived(space && source.on ? source.chipOf(agent, sessionId) : null);
  // 组所在的工作空间不是这个协作空间时的名字（否则空）
  const far = $derived.by(() => {
    if (!st || typeof source.homeOfGroup !== 'function') return '';
    const G = source.view()?.groups?.[st.gid];
    const home = G ? source.homeOfGroup(G) : null;
    if (!home || !space) return '';
    return (home.key && space.key && home.key === space.key) || (home.path && space.path && home.path === space.path) ? '' : home.name;
  });
  const label = $derived(!st ? '' : st.total && st.paused
    ? t('工作组：{goal}，已暂停，已回报 {done} 项，共 {total} 项', { goal: st.goal, done: st.done, total: st.total })
    : st.total
    ? t('工作组：{goal}，已回报 {done} 项，共 {total} 项', { goal: st.goal, done: st.done, total: st.total })
    : st.goal || t('工作组'));
</script>

{#if st}
  <button type="button" class="chip co-page" class:dark class:on={open} bind:this={el} aria-haspopup="dialog" aria-expanded={open} aria-label={label}
    onclick={() => ontoggle?.(!open)}>
    {#if st.total}
      {#if st.paused}<Glyph k="pause" size={14} />{:else}<Mark ringOnly segs={st.segs} size={14} />{/if}{#if far}<span class="far">{far}</span>{/if}<span class="num">{st.done}/{st.total}</span>
    {:else}
      {#if icon}{@render icon()}{:else}<Glyph k="team" size={14} />{/if}<span>{tc('芯片', '协作')}</span>
    {/if}
  </button>
{/if}

<style>
  .chip { flex: none; display: inline-flex; align-items: center; gap: 6px; height: var(--co-chip-h, 28px); padding: 0 var(--co-chip-px, 9px);
          border: 0; border-radius: var(--co-chip-r, 8px); background: var(--co-chip-bg, transparent); color: var(--co-chip-fg, var(--co-fg2, inherit));
          box-shadow: var(--co-chip-ring, none);
          font: inherit; font-size: var(--co-chip-fs, 13px); line-height: 1; cursor: pointer; white-space: nowrap; -webkit-tap-highlight-color: transparent;
          touch-action: manipulation; transition: background-color .18s linear, color .18s linear, transform .45s cubic-bezier(.3, 1.4, .45, 1); }
  .chip:active { transform: scale(.94); transition-duration: .18s, .18s, .09s; }
  .chip.on { background: var(--co-chip-on, var(--co-hover, transparent)); color: var(--co-fg, inherit); }
  @media (hover: hover) and (pointer: fine) { .chip:hover { background: var(--co-chip-on, var(--co-hover, transparent)); color: var(--co-fg, inherit); } }
  .chip:focus-visible { outline: 2px solid var(--co-fg2, currentColor); outline-offset: 1px; }
  .num { font-variant-numeric: tabular-nums; }
  .far { max-width: 9em; overflow: hidden; text-overflow: ellipsis; color: var(--co-fg3, inherit); }
</style>
