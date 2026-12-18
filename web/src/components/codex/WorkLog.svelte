<script>
  // 一轮的工作记录。简略模式下连续步骤共用一行，前沿 Front 始终排在这一轮最下面。
  // 跑完整段收成一行「工作了 1 分 12 秒 · 4 条命令 · 改了 3 个文件 +24 −6」：这一行在收尾那一刻从顶上长出来、
  // ✓ 一笔画出来，下面的记录同时折进去（两边同一条曲线，正文平平地往上接）。点开看完整记录。
  // 停了 / 出错的轮不收：你要看它停在哪一条（行首画 ■ / ×）。
  // 还在写的最后一条思考摘要由前沿替它写（lib/codex/thread/front.js），写完才长进记录里。
  // 开成了的 start_session 不在这里（hide）：它们合成一张派出卡，排在记录之后（Turn.svelte）。
  import { onMount, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import LogRow from './LogRow.svelte';
  import ActivityGroup from './ActivityGroup.svelte';
  import { codexPrefs } from '../../lib/codex/prefs.svelte.js';
  import { activityGroups, failureCount } from '../../lib/codex/thread/activity.js';
  import { t } from '../../lib/i18n.js';
  import InlineOuts from './InlineOuts.svelte';
  import { turnSummary, rowsSummary } from '../../lib/codex/turns.js';
  import { anim, EASE, reduced } from '../../lib/codex/motion.js';
  import { summaryLine } from '../../lib/codex/thread/words.js';
  import { logRows } from '../../lib/codex/thread/front.js';
  import { outsOfRow } from '../../lib/codex/thread/timeline.js';

  // late = 这一段是在这一轮挂上以后才出现的（跑着时第一条步骤来了）：里面已有的行也要长出来
  // hide = 不在记录里画的行（行 id 的集合）
  // segRows = 指定这一工作段的行（多段轮由 Turn 切分传入）；不传则走整轮 logRows(turn)
  // whole = 是否为整轮唯一的工作段（单段汇总带整轮总时长与 diff；多段各自汇总本段步骤）
  // inlineOuts = 跑着时把本段内生成的媒体 / 图表 / 生图紧跟在对应工具行下方原地渲染
  let { turn, sid = '', late = false, hide = null, segRows = null, whole = true, inlineOuts = false, running = false } = $props();

  // 历史轮默认收着；停了、出错的默认摊开
  let open = $state(untrack(() => turn.status === 'stopped' || turn.status === 'error'));
  let everOpen = $state(untrack(() => turn.live || turn.status === 'stopped' || turn.status === 'error'));
  let ready = $state(untrack(() => late && turn.live));   // 挂上之后才长出来的行才播「长出来」
  let headEl = $state(null);
  let drew = $state(false);      // 在你眼前收尾：行首的勾画一遍（历史轮直接画好）

  onMount(() => {
    ready = true;
    // 跑着时一直没有要画的行（只有一条思考，由前沿替它写），收尾那一刻这一段才挂上：照样长出来、画勾
    if (late && !turn.live && turn.endedAt && Date.now() - turn.endedAt < 1500) { drew = true; queueMicrotask(enterHead); }
  });

  const done = $derived(!turn.live);
  const rows = $derived(segRows ?? (hide && hide.size ? logRows(turn).filter((r) => !hide.has(r.id)) : logRows(turn)));
  const focus = $derived(turn.focusItem && rows.some(r => r.id === turn.focusItem || r.itemId === turn.focusItem || r.ids?.includes(turn.focusItem)));
  $effect(() => { if (focus) open = true; });
  const groups = $derived(activityGroups(rows, codexPrefs.brief && !focus));
  const failures = $derived(codexPrefs.brief ? failureCount(rows) : 0);
  $effect(() => { if (open || turn.live) everOpen = true; });

  // 跑完那一刻：顶上那一行长出来、勾画出来；正常完成的记录折进去，停了 / 出错的留着
  let wasLive = untrack(() => turn.live);
  $effect(() => {
    const live = turn.live;
    if (wasLive && !live) {
      open = turn.status === 'stopped' || turn.status === 'error';
      drew = true;
      queueMicrotask(enterHead);
    }
    wasLive = live;
  });

  function enterHead() {
    const el = headEl;
    if (!el || reduced()) return;
    const h = el.offsetHeight;
    if (!h) return;
    el.style.overflow = 'hidden';
    // 高度和下面记录的折叠同一条曲线、同一个时长：正文平平地往上接；字比高度早到（记录一淡，这一行就接上）
    const a = anim(el, [{ height: '0px' }, { height: h + 'px' }], { dur: 420, ease: 'cubic-bezier(.32,.72,0,1)' });
    anim(el, [{ opacity: 0 }, { opacity: 1 }], { dur: 220, delay: 40, ease: EASE.out });
    const sum = el.querySelector('.log-sum');
    if (sum) anim(sum, [{ transform: 'translateY(5px)' }, { transform: 'none' }], { dur: 380, ease: EASE.soft });
    const clear = () => { el.style.overflow = ''; };
    a ? a.finished.then(clear, clear) : clear();
  }

  const mark = $derived(turn.status === 'error' ? 'err' : turn.status === 'stopped' ? 'stop' : 'ok');
  const sum = $derived(done ? summaryLine(turn.status, whole ? turnSummary(turn) : rowsSummary(rows)) : null);

  function toggle() {
    if (!done) return;
    open = !open;
  }
  function onKey(e) {
    if (done && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); }
  }
</script>

<div class="log" class:done class:open>
  {#if done}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="log-head" bind:this={headEl} onclick={toggle} onkeydown={onKey} role="button" tabindex="0" aria-expanded={open}>
      <span class="mark" class:draw={drew} data-s={mark} aria-hidden="true">
        {#if mark === 'ok'}<svg viewBox="0 0 14 14"><path d="M3 7.4l2.6 2.5L11 4.4" /></svg>
        {:else if mark === 'err'}<svg viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" /></svg>
        {:else}<svg viewBox="0 0 14 14"><path d="M4.6 4.6h4.8v4.8H4.6z" /></svg>{/if}
      </span>
      <span class="log-sum">{#if sum}{sum.text}{#if sum.a != null}{' '}<span class="a">+{sum.a}</span> <span class="d">−{sum.d}</span>{/if}{/if}</span>
      {#if failures}<span class="failed">{t('{n} 次失败', { n: failures })}</span>{/if}
      <Icon name="chev" class="chev" />
    </div>
  {/if}
  <div class="log-body" inert={done && !open}><div><div class="log-items" class:brief={codexPrefs.brief}>
    {#if everOpen}
      {#each groups as group (group.row)}
        {#if group.steps}
          <ActivityGroup rows={group.steps} {turn} {sid} fresh={ready && turn.live} />
        {:else}
          {@const row = group.row}
          <LogRow {row} {turn} {sid} fresh={ready && turn.live} />
          {#if inlineOuts && turn.live}
            {@const ro = outsOfRow(row)}
            {#if ro.length}
              <div class="log-outs"><InlineOuts outs={ro} {sid} live={turn.live} {running} /></div>
            {/if}
          {/if}
        {/if}
      {/each}
    {/if}
  </div></div></div>
</div>

<style>
  .failed { flex: none; color: var(--del); }
  .brief :global(.note-p) { color: var(--fg); font-size: 14px; }
  .brief :global(.row-txt .o) { color: var(--fg2); }
  .log-sum .a { color: var(--add); }
  .log-sum .d { color: var(--del); }
  .log-sum { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .log-head { min-width: 0; }
  .log-head:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  .log-outs { padding: 6px 0 8px; }
</style>
