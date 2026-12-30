<script>
  // 工作区的「子智能体」卡：正在看的线程派出的全部子智能体（谁派的谁缩进一层），点开看它的转录。
  // 转录压在列表之上，里面再点一个子智能体就再压一层；系统返回一层层退（从对话里直接点开的那一层除外，那该回对话）。
  import { t } from '../../../lib/i18n.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { pushBackLayer } from '../../../lib/nav.js';
  import { codexDock, pushCodexAgent, popCodexAgent } from '../../../lib/dock.svelte.js';
  import { codex, findModel, effortLabel } from '../../../lib/codex/store.svelte.js';
  import { rosterOf } from '../../../lib/codex/agents/roster.svelte.js';
  import { agentActive, agentAlias, agentState, agentTree, stateText } from '../../../lib/codex/agents/view.js';
  import { agentName } from '../../../lib/codex/thread/words.js';
  import Icon from '../Icon.svelte';
  import AgentLine from './AgentLine.svelte';
  import AgentTranscript from './AgentTranscript.svelte';
  import StateMark from './StateMark.svelte';

  const sid = $derived(codex.sessionId);
  const roster = $derived(rosterOf(sid));
  const tree = $derived(agentTree(roster.list));
  const running = $derived(roster.list.filter(agentActive).length);

  const top = $derived(codexDock.agentStack.at(-1) || '');
  const agent = $derived(roster.list.find((a) => a.id === top) || null);
  const model = $derived(agent?.model ? [findModel(agent.model)?.name || agent.model, agent.effort ? effortLabel(agent.effort) : ''].filter(Boolean).join(' ') : '');
  const st = $derived(agent ? agentState(agent) : '');

  const drilled = $derived(codexDock.agentStack.length > codexDock.agentBase);
  $effect(() => { if (drilled) return pushBackLayer(popCodexAgent, { name: 'codex-agent' }); });
</script>

<!-- 手机上工作区挂在 .cx 外面：.cx-skin 把这一页的令牌带过来 -->
<div class="cx-skin ap" data-theme={ui.theme === 'light' ? 'light' : 'dark'}>
  {#if top}
    <header class="ap-hd">
      <button type="button" class="ap-back" title={t('返回')} aria-label={t('返回')} onclick={popCodexAgent}><Icon name="back" /></button>
      {#if st}<StateMark state={st} />{/if}
      <b>{agent ? agentName(agent) : t('子智能体')}</b>
      <span class="ap-meta">{[agent ? agentAlias(agent) : '', model, st ? stateText(st) : ''].filter(Boolean).join(' · ')}</span>
    </header>
    {#key sid + top}<AgentTranscript {sid} id={top} />{/key}
  {:else if tree.length}
    <div class="ap-sum">{running ? t('{n} 个运行中，共 {total} 个', { n: running, total: tree.length }) : t('共 {n} 个', { n: tree.length })}</div>
    <div class="ap-list">
      {#each tree as a (a.id)}<AgentLine agent={a} depth={a.depth} detail onopen={pushCodexAgent} />{/each}
    </div>
  {:else}
    <p class="ap-empty">{roster.error || (sid && !roster.loaded ? t('正在读取…') : t('此线程暂无子智能体'))}</p>
  {/if}
</div>

<style>
  .ap { flex: 1; min-height: 0; display: flex; flex-direction: column; font: 13px/1.5 var(--font); color: var(--fg); }
  .ap-hd { flex: none; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 4px 14px 8px 8px; border-bottom: 1px solid var(--line1); }
  .ap-back { width: 30px; height: 30px; flex: none; display: grid; place-items: center; border-radius: 9px; color: var(--fg2); }
  .ap-back:hover { background: var(--fill3); color: var(--fg); }
  .ap-back :global(svg) { width: 18px; height: 18px; }
  .ap-hd b { flex: 0 1 auto; min-width: 3em; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ap-meta { flex: 1 1 0; min-width: 0; color: var(--fg3); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ap-sum { flex: none; padding: 4px 14px 6px; color: var(--fg3); font-size: 12px; }
  .ap-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding-bottom: calc(12px + var(--sab, 0px)); scrollbar-width: thin; scrollbar-color: var(--fill4) transparent; }
  .ap-empty { flex: 1; margin: 0; padding: 0 24px; display: grid; place-content: center; color: var(--fg3); text-align: center; }
  @media (pointer: coarse), (max-width: 640px) {
    .ap-back { width: 40px; height: 40px; }
    .ap-hd b { font-size: 15px; }
    .ap :is(.ap-meta, .ap-sum) { font-size: 13px; }
  }
</style>
