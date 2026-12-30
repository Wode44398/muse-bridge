<script>
  // 侧栏里一处位置上的工作组块（四个分页的侧栏用）。页面先问数据层这个文件夹怎么摆
  //（lib/collab/pages.svelte.js 的 planPage / planOf → { anchors, hidden, top }），再照着挂：
  //   · top 里的组（本页没有会话参与、但正在活动的）：在文件夹最前挂一个 <SideGroups gids={plan.top} />；
  //   · 锚点那条会话（anchors 里有它）：这一行不画，原位换成 <SideGroups gids={[plan.anchors.get(会话 id)]} />；
  //   · hidden 里的会话：不画（它们在块里）；其余的行照原样。
  // 协作功能没开、给的组都画不出来（已归档、规划者空缺且不活动）时不产生任何节点。
  // 组成块的那一下：锚点那一行原地换成头行（不滑入），成员随后一行一行从它下面长出来。
  import { onMount } from 'svelte';
  import GroupBlock from './GroupBlock.svelte';
  import { canBlock } from '../../../lib/collab/pagesCore.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';

  // agent：本页是哪一家；gids：这一处要画的组（组 id 的数组，照给的先后）；selected：本页打开着的会话 id。
  // onopen(会话 id, { agent, el })：点了本页这一家的会话——接页面原有的打开函数；
  // onmenu({ agent, sessionId, mine, st, title }, { x, y, el, via })：长按 / 右键本页这一家的会话——在那一点打开页面现有的会话菜单。
  // 别家的行：点了由数据来源跳去那一家的分页；onmenu 不管它们，页面要给菜单就经 dnd 挂。
  // selected 同时决定默认展开：不活动的组平时收成头行一行，本页当前打开的会话在它里面时展开（用户手动收起 / 展开过就以用户的为准）。
  // dnd({ agent, sessionId, title, st })：本页这一家的行怎么拖去引用（原样交给 GroupBlock，接口见那里）。
  let { agent = '', gids = [], selected = '', dark = false, onopen = null, onmenu = null, dnd = null, source = pageSource } = $props();

  onMount(() => source.use?.());
  const view = $derived(source.view());
  const blocks = $derived(source.on && Array.isArray(gids) ? gids.map((id) => view.groups[id]).filter((G) => canBlock(view, G)) : []);
</script>

{#if blocks.length}
  <div class="sgs co-page" class:dark>
    {#each blocks as G (G.id)}
      <GroupBlock {view} {G} now={source.now} {dark} {agent} {selected} {onopen} {onmenu} {dnd} {source} />
    {/each}
  </div>
{/if}

<style>
  .sgs { min-width: 0; display: flex; flex-direction: column; }
</style>
