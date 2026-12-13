<script>
  // 协作空间的文件夹行右侧：和谁共用（另外几家的标志，原样、不带环）；文件夹收起时再加上此刻的计数
  //（小环 + 数字：整圈琥珀 = 待处理，一段转着的弧 = 运行中）。展开时下面的工作组块自己说得清，不重复计数。
  // 这个文件夹不是协作空间（space 为 null）、协作功能没开时不产生任何节点。
  //
  // ontoggle（可选）：给了就整枚是一个按钮，点它 = 展开 / 收起这个文件夹（维护者 12-10：手机上协作空间的文件夹行不出箭头，
  // 点标志这一处就是展开）。expanded 是文件夹此刻展开着没有（读屏用）。点击不往上冒——文件夹行本身另有点击（新建对话 / 拖动）。
  // 根上固定带 .co-sb：各页按「这一行有标识」写规则（桌面上行尾的箭头 / 动作平时不占位、悬停才把标志往左挤）就认它。
  import { onMount } from 'svelte';
  import Mark from '../Mark.svelte';
  import { agentName } from '../../../lib/collab/agents.js';
  import { t } from '../../../lib/i18n.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';

  // agent：本页是哪一家；space：这个文件夹所在的协作空间（数据层 spaceOf / planPage 给的那一条，不是协作空间为 null）；
  // counts：出不出计数——文件夹收起时为真；文件夹行本来不能收起的那一页一直不给（只显示「和谁共用」）。
  let { agent = '', space = null, counts = false, dark = false, ontoggle = null, expanded = true, source = pageSource } = $props();

  onMount(() => source.use?.());
  const on = $derived(!!space && !!source.on);
  const others = $derived(on ? source.sharedWith(space, agent) : []);
  const st = $derived(on && counts ? source.statsOf(space) : { run: 0, need: 0 });
  // 读屏：一句说全（标志与小环都是装饰）
  const label = $derived([
    others.length ? t('与 {names} 共用', { names: others.map(agentName).join(t('、')) }) : '',
    st.need ? t('{n} 项待处理', { n: st.need }) : '',
    st.run ? t('{n} 项运行中', { n: st.run }) : '',
  ].filter(Boolean).join(t('，')));
  const tap = $derived(typeof ontoggle === 'function');
</script>

{#snippet inner()}
  {#if others.length}<span class="who">{#each others as a (a)}<Mark agent={a} size={13} {dark} bare />{/each}</span>{/if}
  {#if st.need}<span class="ct need"><svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.3" /></svg>{st.need}</span>{/if}
  {#if st.run}<span class="ct run"><svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.3" pathLength="100" stroke-dasharray="30 70" /></svg>{st.run}</span>{/if}
{/snippet}

{#if on && (others.length || st.need || st.run)}
  {#if tap}
    <button type="button" class="sb co-page co-sb tap" class:dark data-no-drag data-lp-ignore aria-expanded={!!expanded}
      aria-label={(expanded ? t('收起会话') : t('展开会话')) + (label ? t('，') + label : '')}
      onpointerdown={(e) => e.stopPropagation()} oncontextmenu={(e) => e.stopPropagation()}
      onclick={(e) => { e.stopPropagation(); e.preventDefault(); ontoggle(); }}>{@render inner()}</button>
  {:else}
    <span class="sb co-page co-sb" class:dark role="img" aria-label={label}>{@render inner()}</span>
  {/if}
{/if}

<style>
  .sb { flex: none; display: inline-flex; align-items: center; gap: 8px; color: var(--co-fg3, inherit); font-size: 11.5px; line-height: 16px; font-variant-numeric: tabular-nums; }
  /* 按钮形态：外观同上，只多一块按下的底（热区往四周放一点，手指好点中） */
  .tap { position: relative; margin: 0; padding: 0; border: 0; background: none; font: inherit; font-size: 11.5px; cursor: pointer; border-radius: 7px;
         -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
  .tap::before { content: ''; position: absolute; inset: -6px -6px; border-radius: inherit; transition: background-color .15s; }
  .tap:active::before { background: var(--co-hover, rgba(127, 127, 127, .14)); }
  .tap:focus-visible { outline: 2px solid var(--co-fg2, currentColor); outline-offset: 3px; }
  .who { display: inline-flex; align-items: center; gap: 5px; }
  .ct { display: inline-flex; align-items: center; gap: 3px; }
  .ct svg { width: 11px; height: 11px; fill: none; stroke-width: 1.7; stroke-linecap: round; }
  .ct.need svg { stroke: var(--c-need); }
  .ct.run svg { stroke: var(--c-run); animation: sb-spin 1.5s linear infinite; }
  @keyframes sb-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .ct.run svg { animation: none; } }
</style>
