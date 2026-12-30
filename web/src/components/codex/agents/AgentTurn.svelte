<script>
  // 子智能体转录里的一轮：工作记录 + 回答，画法同主对话的 Turn。没有你的话（任务是主智能体派的），也没有重试、分叉这些操作。
  import { onMount } from 'svelte';
  import { t, tr } from '../../../lib/i18n.js';
  import { logRows } from '../../../lib/codex/thread/front.js';
  import { turnSegments } from '../../../lib/codex/thread/timeline.js';
  import WorkLog from '../WorkLog.svelte';
  import LogRow from '../LogRow.svelte';
  import InlineOuts from '../InlineOuts.svelte';
  import PlanCard from '../PlanCard.svelte';
  import Answer from '../Answer.svelte';
  import Front from '../Front.svelte';
  import Icon from '../Icon.svelte';
  import AgentsCard from './AgentsCard.svelte';

  // sid = 主线程（文件、图片按它的权限取）；path = 这个子智能体自己的路径
  let { turn, sid = '', path = '' } = $props();

  let mounted = $state(false);
  onMount(() => { mounted = true; });
  const stuck = $derived(!turn.live && (turn.status === 'stopped' || turn.status === 'error'));
  const segments = $derived(turnSegments(logRows(turn), { keepEmptyWork: stuck }));
  const works = $derived(segments.filter((s) => s.kind === 'work').length);
</script>

<div class="turn">
  {#each segments as seg (seg.key)}
    {#if seg.kind === 'work'}
      <WorkLog {turn} {sid} segRows={seg.rows} whole={works === 1} inlineOuts={turn.live} running={turn.live} late={mounted} />
      {#if !turn.live && seg.outs.length}<InlineOuts outs={seg.outs} {sid} live={false} />{/if}
    {:else}
      <!-- answered：快捷回复是回给主对话的，这里不出 -->
      <LogRow row={seg.row} {turn} {sid} answered fresh={mounted && turn.live} />
    {/if}
  {/each}
  <AgentsCard {turn} {sid} base={path || '/root'} />
  {#if turn.plan?.steps?.length}<PlanCard plan={turn.plan} live={turn.live} />{/if}
  <Answer {turn} {sid} />
  {#if turn.live}<Front {turn} />{/if}
  {#if turn.status === 'error'}
    <div class="note sq"><span class="n-ico"><Icon name="warn" /></span><div class="n-txt sel-text">{tr(turn.error?.message || '') || t('发生错误')}</div></div>
  {/if}
</div>
