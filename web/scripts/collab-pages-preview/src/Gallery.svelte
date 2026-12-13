<script>
  // 状态一览：不画分页的替身，只把共用组件的各种样子排出来——左边是工作组块（数据层状态映射表逐行各一例，回放台的 gallery），
  // 右边是往来卡的各种样子（条目都是从信封原文经 relayCore 换算出来的）。配色是所选那一家分页的令牌。
  // i18n-ignore-file（开发专用页）
  import { onMount } from 'svelte';
  import SideGroups from '../../../src/components/collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../../../src/components/collab/inpage/SpaceBadge.svelte';
  import RelayCard from '../../../src/components/collab/inpage/RelayCard.svelte';
  import CollabChip from '../../../src/components/collab/inpage/CollabChip.svelte';
  import { usePages, pageView, spaceOf } from '../../../src/lib/collab/pages.svelte.js';
  import { groupsOfSpace } from '../../../src/lib/collab/pagesCore.js';
  import { relayItems, outItem } from '../../../src/lib/collab/relayCore.js';
  import { renderMarkdown } from '../../../src/lib/md.js';
  import { sid } from '../../collab-qa/make.mjs';
  import { briefText, reportText, PLANNER, GOAL } from '../../collab-qa/pages.mjs';

  let { host = 'claude', dark = true, spaceKey = '', source } = $props();
  onMount(() => usePages());
  const HOST = { claude: 'cc-tone', agy: 'agy-root', codex: 'cx', dimensio: 'hxroot' };
  const space = $derived(spaceOf(host, { path: spaceKey }));
  const gids = $derived(space ? groupsOfSpace(pageView(), space) : []);

  // —— 往来卡的条目 ——
  const me = sid('zz');     // 这条对话所在的会话（哪一条无所谓：卡只认信封）
  const NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';
  const msg = (attrs, body) => `${NOTE}\n\n<session-message ${attrs} nonce="a1b2c3d4e5f6">\n${body}\n</session-message>`;
  const longBrief = msg(`from="${PLANNER}" name="planner" title="${GOAL}" relation="parent" agent="claude" call="call_0000beef" kind="brief"`,
    `【背景】\n【工作组】你是工作组 grp_000000a1「${GOAL}」的组员（规划者：Claude Code「${GOAL}」）。这一轮的结论写在最后一条回复开头，会自动交回派你的会话。看板（目标、计划、已定的事）用 bridge 操作 collab.board 看；对计划有意见用 collab.board_set 的 suggest 提，不要自己改计划。\n\n通览已经上线，这一批要把工作组带进四个分页。\n\n- 侧栏：工作组成块\n- 对话：三种往来卡\n\n【任务】\n## 要做的事\n\n1. 核对 \`/api/collab/overview\` 的返回形状与前端 hub 的用法是否一致，重点看 \`groups\` 与 \`runs\` 两段；\n2. 运行 \`src/collab\` 的单测，失败的逐条列出；\n3. 只审不改，问题列成清单，按严重程度排序。\n\n\`\`\`sh\nnode --test src/collab\n\`\`\`\n\n有拿不准的地方先记下来，最后一起问。`);
  // 条目里信封的 agent 为空时取所在的这一家，所以跟着所选的分页重算
  const CARDS = $derived.by(() => [
    ['派出 · 多项：状态是活的，卡头是进度', outItem([
      { agent: 'codex', sessionId: sid('g1'), title: '审查总览接口契约' }, { agent: 'agy', sessionId: sid('g2'), title: '录制演示并撰写文案' },
      { agent: 'agy', sessionId: sid('g3'), title: '核对文案的措辞' }, { agent: 'dimensio', sessionId: sid('g5'), title: '补全界面文案词条' },
      { agent: 'dimensio', sessionId: sid('g6'), title: '批量运行评测集' }]), null],
    ['派出 · 数据层里没有这几条：按页面给的提示画；还没拿到会话 id 的只有标志与标题', outItem([
      { agent: 'claude', sessionId: sid('h7'), title: '核对更新日志', hint: { busy: true } }, { agent: 'claude', sessionId: sid('h8'), title: '整理发版说明', hint: { busy: true, pending: true } },
      { agent: 'agy', sessionId: '', title: '同名任务' }, { agent: 'agy', sessionId: '', title: '同名任务' }]), null],
    ['派出 · 单项：卡头不写数量、不出进度', outItem([{ agent: 'codex', sessionId: sid('g1'), title: '审查总览接口契约' }]), null],
    ['转来 · 任务说明（纯文本）：正文被截断才出「展开」；工作组、规划者、背景、回报方式在「详情」里', relayItems(longBrief, { host }).items[0], null],
    ['转来 · 任务说明（正文走所在分页的 Markdown 渲染）', relayItems(longBrief, { host }).items[0], renderMarkdown],
    ['转来 · 短的任务说明：不出「展开」', relayItems(briefText('dimensio'), { host }).items[0], null],
    ['转来 · 别的会话发来的消息（不是任务说明）：没有标题、没有详情', relayItems(msg(`from="${sid('g1')}" name="review" title="审查总览接口契约" relation="sibling" agent="codex" call="call_0000cafe"`, '契约里 runs[].need.kind 少了 plan，你那边的词条要不要一起补？'), { host }).items[0], null],
    ['转来 · 官方 Claude Desktop 里的会话发来的：来源点不开', relayItems('<cross-session-message from="x" from-name="vault-notes" from-session="local_1" source="desktop">\n帮我看一下这份笔记的目录结构是否合理。\n</cross-session-message>', { host }).items[0], null],
    ['回报 · 一张卡里几条：已完成 / 失败 / 已停止；用户直接聊的那一轮标「用户发起」', (() => {
      const it = relayItems(reportText(['dimensio', 'agy', 'codex']), { host }).items[0];
      return { ...it, notes: [it.notes[0], { ...it.notes[1], status: 'failed', text: '录屏工具没有权限访问屏幕，演示没有录成。' }, { ...it.notes[2], status: 'stopped', user: true }] };
    })(), null],
    ['回报 · 回执（发出的消息对方处理完了）', relayItems(reportText(['codex']).replace('status="done"', 'status="done" receipt="1"'), { host }).items[0], renderMarkdown],
    ['已回报（成员这一侧，一轮回答之后的一行）', { k: 'sent', to: { agent: 'claude', sessionId: PLANNER, title: GOAL }, at: 0 }, null],
  ]);
</script>

<div class="gal {HOST[host]}" class:light={!dark} class:dark data-theme={dark ? 'dark' : 'light'}>
  <section class="side">
    <h2>工作组块 · 行的各种状态</h2>
    <div class="fd-row"><span class="fd-nm">bridge build</span><span class="fd-badge"><SpaceBadge agent={host} {space} counts {dark} {source} /></span></div>
    <SideGroups agent={host} {gids} selected="" {dark} {source} onopen={() => {}} />
    <h2>协作芯片</h2>
    <div class="chips">
      <CollabChip agent="claude" sessionId={sid('p1')} {space} {dark} {source} />
      <CollabChip agent="codex" sessionId={sid('p4')} {space} {dark} {source} />
      <CollabChip agent={host} sessionId="" {space} {dark} {source} />
      <CollabChip agent={host} sessionId="" {space} open {dark} {source} />
    </div>
  </section>
  <section class="cards">
    {#each CARDS as [cap, item, md] (cap)}
      <figure>
        <figcaption>{cap}</figcaption>
        <RelayCard {item} agent={host} sessionId={me} {dark} {md} {source} onopen={() => {}} />
      </figure>
    {/each}
  </section>
</div>

<style>
  .gal { width: min(1180px, 100%); display: grid; grid-template-columns: minmax(280px, 340px) minmax(0, 1fr); gap: 18px; padding: 18px; border-radius: 18px;
         background: var(--pv-bg); color: var(--co-fg); font-family: var(--pv-font); font-size: 14px; line-height: 20px; text-align: left; -webkit-font-smoothing: antialiased; }
  .side { min-width: 0; padding: 10px 8px; border-radius: 14px; background: var(--pv-side); align-self: start; }
  .cards { min-width: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 16px 18px; align-content: start; }
  h2 { margin: 6px 8px 8px; font-size: 12px; line-height: 16px; font-weight: 500; color: var(--co-fg3); }
  h2:not(:first-child) { margin-top: 18px; }
  .fd-row { display: flex; align-items: center; gap: 9px; min-height: 34px; padding: 0 8px; }
  .fd-nm { font-size: 14px; font-weight: 500; }
  .fd-badge { margin-left: auto; display: grid; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 8px 6px; }
  figure { margin: 0; min-width: 0; }
  figcaption { margin: 0 2px 6px; font-size: 12px; line-height: 17px; color: var(--co-fg3); text-wrap: pretty; }
  @media (max-width: 760px) { .gal { grid-template-columns: minmax(0, 1fr); padding: 10px; } }
</style>
