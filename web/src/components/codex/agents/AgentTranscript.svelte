<script>
  // 一个子智能体的完整过程：最近几轮先到，往上翻更早的；在跑时逐条长出来，人在底部附近就跟着走。
  import { onMount, setContext, tick, untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { pushCodexAgent } from '../../../lib/dock.svelte.js';
  import { openTranscript } from '../../../lib/codex/agents/transcript.svelte.js';
  import { agentOf, loadRoster } from '../../../lib/codex/agents/roster.svelte.js';
  import { agentActive, agentPulse } from '../../../lib/codex/agents/view.js';
  import { OPEN_AGENT } from './context.js';
  import AgentTurn from './AgentTurn.svelte';

  let { sid, id } = $props();

  setContext(OPEN_AGENT, pushCodexAgent);
  // 面板按 {#key} 挂载，这一份从头到尾只看同一个子智能体
  const doc = untrack(() => openTranscript(sid, id));
  const st = doc.state;
  const agent = $derived(agentOf(sid, id));
  const pulse = $derived(agentPulse(st.turns));

  onMount(() => { doc.connect(); return () => doc.close(); });
  // 闲着时流已经结束；它又被叫起来了（名册里在进行），再接上
  $effect(() => { if (agentActive(agent)) untrack(() => doc.connect()); });
  // 做完、又派了下一层：名册跟着更新
  $effect(() => { void st.live; void pulse; untrack(() => loadRoster(sid)); });

  let box = $state(null);
  let col = $state(null);
  let follow = true;
  const near = () => box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  $effect(() => {
    if (!box || !col) return;
    const ro = new ResizeObserver(() => { if (follow) box.scrollTop = box.scrollHeight; });
    ro.observe(col);
    ro.observe(box);
    return () => ro.disconnect();
  });
  async function older() {
    const rest = box.scrollHeight - box.scrollTop;
    follow = false;
    await doc.loadOlder();
    await tick();
    if (box) box.scrollTop = box.scrollHeight - rest;     // 加载途中面板可能已经关了
  }
</script>

<div class="tr" bind:this={box} onscroll={() => { follow = near(); }} onwheel={(e) => { if (e.deltaY < 0) follow = false; }}>
  <div class="tr-col" bind:this={col}>
    {#if st.cursor}
      <button type="button" class="lnk tr-older" disabled={st.older === 'busy'} onclick={older}>{st.older === 'busy' ? t('正在加载更早的记录…') : st.older ? t('加载失败，请重试') : t('加载更早的记录')}</button>
    {/if}
    {#each st.turns as turn (turn.key)}<AgentTurn {turn} {sid} path={agent?.path || ''} />{/each}
    {#if st.error}<p class="tr-state">{st.error}</p>
    {:else if !st.ready}<p class="tr-state"><svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg>{t('正在读取…')}</p>
    {:else if !st.turns.length}<p class="tr-state">{t('暂无内容')}</p>{/if}
  </div>
</div>

<style>
  .tr { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--fill4) transparent; }
  .tr-col { padding: 14px 16px calc(20px + var(--sab, 0px)); }
  .tr-col > :global(.turn:last-child) { margin-bottom: 0; }
  .tr :global(.md) { font-size: 14px; }
  @media (pointer: coarse), (max-width: 640px) { .tr :global(.md) { font-size: 16px; } }
  .tr-older { display: block; margin: 0 auto 14px; min-height: 28px; }
  .tr-state { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 120px; margin: 0; color: var(--fg3); font-size: 13px; text-align: center; }
</style>
