<script lang="ts">
  // 侧栏一个项目里的会话列表，按会话协作的父子关系排：子会话紧跟在父会话下面、缩进一档（最多三档），
  // dimensio 会话开出去的 bridge 那边的子会话（Claude / Antigravity / Codex）补一行：右侧是那一家的标志 + 名称（在跑时是月桥的「正在发生」），
  // 点了交给 bridge 换到那一家的分页打开。行本身仍由 Sidebar 的 sessionRow 片段画。
  import type { Snippet } from "svelte";
  import type { SessionMeta } from "../../lib/state.svelte.ts";
  import { rise } from "../../lib/motion.ts";
  import { agentName, nestSessions } from "../../lib/session-family.ts";
  import { family, openFamilySession } from "../../lib/session-family.svelte.ts";
  import { familyBlockRows, type RowBlocks } from "../../lib/collab-inpage.ts";
  import { collabHost } from "../../lib/collab-host.svelte.ts";
  import { fadeOverflow } from "../../lib/fade-overflow.ts"; // 标题放不下：右缘渐隐，不出省略号
  import Icon from "../ui/Icon.svelte";
  import Mark from "../brand/Mark.svelte";
  import AgentMark from "../brand/AgentMark.svelte";
  import { t } from "../../lib/i18n.ts";

  // 分页里的工作组（嵌在 bridge 里、这个项目是协作空间、没在搜索时 Sidebar 才给）：blocks = 宿主摆好的块（锚点、收进块的会话、
  // 排在最前的组；收进块的会话 Sidebar 已经摘掉）与 gidOf（这条会话在这一页画出来了的哪个块里），group = 画一个块的片段
  //（宿主的 SideGroups）。锚点那一行原位换成块；块里那几条名下不在组里的子会话平铺、不挂在块下面；已进块的 bridge 子会话不再补行。
  let {
    rows,
    row,
    empty,
    blocks = null,
    group = null,
  }: { rows: SessionMeta[]; row: Snippet<[SessionMeta]>; empty?: Snippet; blocks?: (RowBlocks & { gidOf: (agent: string, id: string) => string | null; grouped?: (agent: string, id: string) => boolean }) | null; group?: Snippet<[string]> | null } = $props();

  const nested = $derived(
    blocks && group && collabHost.h
      ? familyBlockRows(rows, family, blocks, blocks.gidOf, blocks.grouped)
      : nestSessions(rows, family),
  );
</script>

{#each nested as n (n.key)}
  {#if "gid" in n}
    <div class="fam blk" in:rise={{ y: 4 }}>{@render group?.(n.gid)}</div>
  {:else}
  <div class="fam" class:child={n.depth > 0} style:--fam-depth={n.depth} in:rise={{ y: 4 }}>
    {#if n.s}
      {@render row(n.s)}
    {:else}
      {@const name = agentName(n.foreign.agent)}
      <button class="foreign" title={t("在 Bridge 的 {agent} 分页中打开", { agent: name })} onclick={() => void openFamilySession(n.foreign.id, n.foreign.agent)}>
        <span class="fv"><Icon name="branch" size={12} /></span>
        <span class="ft" use:fadeOverflow>{n.foreign.title || t("{agent} 会话", { agent: name })}</span>
        <span class="fm">{#if n.foreign.working}<Mark size={14} live />{:else}<AgentMark agent={n.foreign.agent} size={11} />{name}{/if}</span>
      </button>
    {/if}
  </div>
  {/if}
{:else}
  {@render empty?.()}
{/each}

<style>
  /* 子会话：整行往里收一档，左边一根细线连回父会话（尺寸线母题） */
  .fam.child {
    position: relative;
    padding-left: calc(var(--fam-depth) * 14px);
  }
  .fam.child::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 50%;
    left: calc(var(--fam-depth) * 14px - 6px);
    width: 6px;
    border-left: 1px solid var(--border2);
    border-bottom: 1px solid var(--border2);
    border-bottom-left-radius: 4px;
    pointer-events: none;
  }
  /* 工作组块：不跟会话一起缩进，往回收到项目行那一列（Sidebar 的 .sessions 给缩进量） */
  .fam.blk {
    margin: 1px 0 3px calc(-1 * var(--hx-sess-indent, 0px));
  }
  .foreign {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 36px;
    padding: 0 8px 0 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: none;
    font: inherit;
    font-size: var(--fs-base);
    color: var(--text2);
    text-align: left;
    cursor: pointer;
  }
  @media (hover: hover) {
    .foreign:hover {
      background: var(--surface2);
    }
  }
  .fv {
    display: inline-flex;
    flex: none;
    color: var(--text3);
  }
  /* 标题放不下时右缘渐隐（lib/fade-overflow.ts），停在右边那一家的标志前 4px；右边那一栏右缘离行尾 8（同会话行的时间） */
  .ft {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
  }
  .fm {
    margin-left: -4px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    font-size: var(--fs-xs);
    color: var(--text3);
  }
</style>
