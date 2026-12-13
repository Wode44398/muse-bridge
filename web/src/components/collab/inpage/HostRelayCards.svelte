<script>
  // dimensio 页的往来卡：宿主（components/HarnessPage.svelte）经 setCollabHost 把这一层交进 harness 前端，harness 只交原文——
  //   text   时间线里一条会话协作片段的信封原文（harness 的 feed/SessionCard.svelte 拿到的那一段）：这里用 relayItems 换成条目，
  //          一个信封一张 RelayCard（派出 / 转来 / 回报）；拆完剩下的文字（rest）交回 harness 用它自己的画法画
  //   item   现成的条目（harness 在宿主的 outItem / sentItem 换算好的派出卡、「已回报」那一行）：直接画，给了就不看 text
  // 任务说明里的组头由 relayItems（relayCore.splitBrief）摘掉，界面上不再原样显示。
  // agent 恒为 'dimensio'；sessionId = 这条对话所在的 dimensio 会话；md = harness 自己的 Markdown 渲染函数（lib/markdown.ts）；
  // onopen(会话 id) = harness 打开它自己的会话；别家的会话由数据来源跳过去（route.js）。
  // 只出往来卡、不碰页面别的东西：没有可画的条目、也没有剩下的文字时不产生任何节点。
  import RelayCard from './RelayCard.svelte';
  import { relayItems } from '../../../lib/collab/relayCore.js';
  import { pageSource } from './wiring.js';

  let { text = '', item = null, agent = 'dimensio', sessionId = '', dark = false, md = null, onopen = null, onmenu = null, rest = null,
        source = pageSource } = $props();

  const parsed = $derived(item ? { items: [item], rest: '' } : relayItems(text, { host: agent }));
</script>

{#if parsed.items.length || (parsed.rest && rest)}
  <div class="hrc">
    {#each parsed.items as it, i (i)}
      <RelayCard item={it} {agent} {sessionId} {dark} {md} {onopen} {onmenu} {source} />
    {/each}
    {#if parsed.rest && rest}{@render rest(parsed.rest)}{/if}
  </div>
{/if}

<style>
  .hrc { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
</style>
