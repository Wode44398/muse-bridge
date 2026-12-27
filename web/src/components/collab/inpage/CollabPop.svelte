<script>
  // 只展开当前会话所在的组，跨空间时也沿用这个组的归属。
  // 页面怎么挂（三条）：
  //   · 开合由页面管，卡直接放在页面自己的 {#if} 里：{#if open && space}<CollabPop … onclose={() => (open = false)} />{/if}
  //     开合的过渡在卡自己身上（局部过渡，隔着别的块就不演了）：从芯片上长出来，先快后稳；收回更短；中途再点可以折返。
  //   · 挂在输入区那一层——一个和输入区同宽、相对定位、不裁切的容器里；不能挂在会横向滚动或会裁切的芯片行、输入框本体里。
  //   · 锚点元素由页面给（CollabChip 的 bind:el）。卡自己量位置：左边对着芯片、左右不出那一层的内边距，底边落在芯片上沿之上，
  //     生长的原点对着芯片；上面放不下时卡里面自己滚。
  // 点卡外面、按 Esc、系统返回、点了任意一行，都会调 onclose。
  import { onMount } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import GroupBlock from './GroupBlock.svelte';
  import CtlButton from '../CtlButton.svelte';
  import { anchorBox, placePop } from './place.js';
  import { calm } from '../calm.js';
  import { t } from '../../../lib/i18n.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';

  // anchor：芯片的元素；agent：本页是哪一家；sessionId：输入框所在的这条会话；space：它所在的协作空间。
  // onopen(会话 id, { agent, el })：点了本页这一家的会话（接页面原有的打开函数；不给则本页的行不可点）；onclose()：该关了。
  let { anchor = null, agent = '', sessionId = '', space = null, dark = false, onopen = null, onclose = null, source = pageSource } = $props();

  const GAP = 8, MAX_W = 336, MAX_H = 440;
  const view = $derived(source.view());
  const G = $derived(space && source.on ? source.groupOf(agent, sessionId) : null);
  const home = $derived(G && source.homeOfGroup?.(G));
  const ctl = $derived(G && typeof source.ctlOf === 'function' ? source.ctlOf(G) : null);
  // 退组后同步清掉宿主页的开关和返回键监听，重新入组时保持关闭。
  $effect(() => { if (!G) onclose?.(); });
  // 点了一行就收起这张卡：本页的会话交给页面，别家的由数据来源跳过去（这里包一层，先关再跳）
  const openOwn = (id, info) => { onclose?.(); onopen?.(id, info); };
  const inner = $derived(Object.create(source, { open: { value: (o) => { onclose?.(); return source.open(o); } } }));

  // —— 摆位：相对挂载的那一层（offsetParent）算 ——
  let node = $state();
  let pos = $state({ left: 0, bottom: 0, width: MAX_W, ox: 24, maxH: MAX_H });
  // 量那一层与芯片，位置交给 place.js 算（芯片被按着、带着缩小的变换时怎么还原，也在那边）
  function place() {
    const host = node && (node.offsetParent || node.parentElement);
    if (!host || !anchor || !anchor.isConnected) return;
    const c = host.getBoundingClientRect(), cs = getComputedStyle(host);
    const px = (v) => parseFloat(v) || 0;
    pos = placePop(
      { left: c.left, right: c.right, bottom: c.bottom, borderL: px(cs.borderLeftWidth), borderR: px(cs.borderRightWidth), borderB: px(cs.borderBottomWidth),
        padL: px(cs.paddingLeft), padR: px(cs.paddingRight) },
      anchorBox(anchor.getBoundingClientRect(), anchor.offsetWidth, anchor.offsetHeight), { gap: GAP, maxW: MAX_W, maxH: MAX_H });
  }
  onMount(() => {
    const offUse = source.use?.();
    const offBack = source.backLayer?.(() => onclose?.());
    place();
    const down = (e) => { const at = e.target; if ((node && node.contains(at)) || (anchor && anchor.contains && anchor.contains(at))) return; onclose?.(); };
    const key = (e) => { if (e.key !== 'Escape') return; e.stopPropagation(); onclose?.(); anchor?.focus?.(); };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key, true);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);      // 芯片那一排能横向滚：锚点挪了跟着挪
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    const host = node && (node.offsetParent || node.parentElement);
    if (ro && host) ro.observe(host);
    if (ro && anchor) ro.observe(anchor);
    return () => {
      offUse?.(); offBack?.(); ro?.disconnect();
      removeEventListener('pointerdown', down, true); removeEventListener('keydown', key, true);
      removeEventListener('resize', place); removeEventListener('scroll', place, true);
    };
  });
  // 锚点换了（页面重画了芯片）：重新量
  $effect(() => { if (anchor && node) place(); });

  // 从芯片上长出来：先快后稳。长完之后再起的过渡就是收回，短一些；长到一半被收回时沿用同一段，原地折返。
  // 不演 = 系统开了「减少动态效果」或用户关了转场（../calm.js）：给 1ms（给 0 不出关键帧）
  let grown = false;
  const grow = () => ({
    duration: calm() ? 1 : grown ? 170 : 260, easing: cubicOut,
    css: (u) => `opacity:${Math.min(1, u * 1.6)};transform:translateY(${(1 - u) * 8}px) scale(${.94 + u * .06})`,
  });
</script>

{#if G}
<div class="pop co-page co-pop" class:dark role="dialog" aria-label={t('工作组')} bind:this={node}
  transition:grow|global onintroend={() => (grown = true)}
  style:left="{pos.left}px" style:bottom="{pos.bottom}px" style:width="{pos.width}px" style:max-height="{pos.maxH}px" style:transform-origin="{pos.ox}px 100%">
  <div class="ph"><span class="sn">{home?.name || space.name}</span>{#if ctl}<CtlButton {ctl} />{/if}</div>
  <div class="pl">
    <GroupBlock {view} {G} now={source.now} {dark} {agent} selected={sessionId} collapsible={false}
      open={true} inCard onopen={onopen ? openOwn : null} source={inner} />
  </div>
</div>
{/if}

<style>
  .pop { position: absolute; z-index: 30; box-sizing: border-box; display: flex; flex-direction: column; padding: 6px; border-radius: 16px; text-align: left;
         background: var(--co-pop, var(--co-card, Canvas)); color: var(--co-fg, inherit);
         box-shadow: 0 0 0 1px var(--co-line, rgba(128, 128, 128, .25)), 0 18px 44px -10px rgba(0, 0, 0, .45), 0 4px 12px rgba(0, 0, 0, .12);
         /* 卡的圆角 16、内边 6：里面的行用 10 的圆角才贴合，不跟所在分页侧栏的行圆角走 */
         --co-row-r: 10px; }
  .ph { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 8px 6px 10px; }
  .sn { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; line-height: 18px; font-weight: 600; color: var(--co-fg2, inherit); }
  .pl { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; display: flex; flex-direction: column; gap: 2px; }
  .pl::-webkit-scrollbar { display: none; }
</style>
