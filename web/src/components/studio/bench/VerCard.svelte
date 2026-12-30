<script>
  // 版本卡 = 续改链（方案 §13.3）：一排印样（白边小样 + 等宽格号 + 做它的那家的标），当前这一格抬起；
  // 在跑的那一轮是一格晕着墨的空样，没成的是一格打叉的空样（点开看原因、重试、移除）。
  // 宽屏：参数坞顶上的一张卡，下面写这一版——提示词（一行，点开全文）、怎么来的、模型、「← v{上一版}」、对照键（按住看上一版）、
  //   mono 元信息（宽×高 · 用时 · 时间）；有一轮在等结果时这一行换成那一轮（用时 + 取消）。
  // 手机：画面底下一行印样，说明写在裁切标那一行；对照键、失败标签在印样右边。
  import { onMount, tick, untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { studio, mediaSrc, modelLabelOf, jobElapsed, cancelJob } from '../../../modules/studio/media.svelte.js';
  import { isWaiting, queueText } from '../../../modules/studio/jobs.js';
  import { opOf, parentOf } from '../../../modules/studio/bench/versions.js';
  import { icon } from '../../../modules/studio/icons.js';
  import { assetDrag } from '../../../modules/studio/assetDrag.js';
  import { SPRING_POP, springEasing } from '../../../modules/studio/motion.js';
  import { quiet } from '../wall/fx.js';
  import { stamp, tookOf } from '../wall/when.js';
  import Img from '../ui/Img.svelte';
  import Layer from '../ui/Layer.svelte';
  import FailBody from './FailBody.svelte';
  import { fadeOverflow } from '../../../lib/fadeOverflow.js';
  import { fadeX } from './fade.js';
  import { opLabel, opIcon } from './words.js';

  let { slots = [], shown = null, live = null, failOpen = null, strip = false, logoOf = () => '', onpick, onfail, oncompare } = $props();

  const nn = (n) => String(n).padStart(2, '0');
  const jobOf = (turn) => (turn?.jobId ? studio.jobs.find((j) => j.id === turn.jobId) || null : null);
  const liveJob = $derived(jobOf(live?.turn));
  const shownJob = $derived(shown?.asset?.jobId ? studio.jobs.find((j) => j.id === shown.asset.jobId) || null : null);
  const op = $derived(opOf(shown, shownJob));
  const par = $derived(parentOf(slots, shown));
  const failSlot = $derived(failOpen ? slots.find((s) => s.kind === 'fail' && s.turn === failOpen) || null : null);
  // 版本条上那一格的状态：等并发名额时写排到哪了，不计时
  const queued = $derived(isWaiting(liveJob) ? queueText(liveJob, studio.jobs) : '');
  const liveModel = $derived(liveJob ? modelLabelOf({ model: liveJob.key?.split('/').slice(1).join('/'), provider: liveJob.key?.split('/')[0] }) : '');
  const canStop = $derived(!!liveJob && !liveJob.uncancelable && (liveJob.state === 'queued' || liveJob.state === 'running'));
  const meta = $derived(shown ? [
    shown.asset.w && shown.asset.h ? `${shown.asset.w}×${shown.asset.h}` : '',
    tookOf(shownJob),
    stamp(shown.asset.createdAt),
  ].filter(Boolean) : []);

  // 提示词先截一行，点一下展开全文；换一版收回去
  let promptOpen = $state(false);
  $effect(() => { shown?.key; untrack(() => { promptOpen = false; }); });

  // 当前这一格滚进视野
  let vs = $state();
  $effect(() => {
    shown?.key; live?.key; failOpen;
    tick().then(() => vs?.querySelector('.bw-ver.on, .bw-ver.live')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  });

  // 晕着墨的那一格原地变成小样：只弹一下大小（不从透明淡入，淡入会先空一下）
  let ready = false;
  onMount(() => { ready = true; });
  function popIn(node) {
    if (!ready || quiet(node)) return;
    // 关键帧里带一项合成线程管不了的属性（outlineOffset，没有外观）：这一下留在主线程，和「空样换成小样」那次重排同一只表，
    // 不然主线程一卡，弹的那一下和换格子错开一帧
    node.querySelector('.fr')?.animate([{ scale: '.84', outlineOffset: '1px' }, { scale: '1', outlineOffset: '0px' }], { duration: SPRING_POP.ms, easing: springEasing(SPRING_POP) });
  }

  // 对照：按住看上一版（松开、移出、取消都收）
  let holding = $state(false);
  function cmpDown(e) { e.preventDefault(); holding = true; oncompare?.(true); }
  function cmpUp() { if (!holding) return; holding = false; oncompare?.(false); }
  function cmpKey(e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (e.type === 'keydown' && !e.repeat) cmpDown(e); else if (e.type === 'keyup') cmpUp(); } }

  let failAnchor = $state(null);
</script>

{#snippet slotRow()}
  <div class="bw-vs" bind:this={vs} data-hscroll use:fadeX role="tablist" aria-label={t('版本')}>
    {#each slots as s (s.key)}
      {#if s.kind === 'ver'}
        {@const on = s === shown && !failOpen}
        <button class="bw-ver" class:on class:wide={s.asset.w > s.asset.h} role="tab" aria-selected={on} type="button"
          use:assetDrag={{ asset: s.asset, allow: (e) => e.pointerType === 'mouse' }}
          aria-label={t('第 {n} 版', { n: s.n })} title={'v' + s.n} onclick={() => onpick?.(s)} use:popIn>
          <span class="fr"><Img src={mediaSrc(s.asset, 'thumb')} alt="" passive draggable="false" />
            {#if logoOf(s.asset)}<span class="vm" aria-hidden="true">{@html logoOf(s.asset)}</span>{/if}</span>
          <b class="mono">{nn(s.n)}</b>
        </button>
      {:else if s.kind === 'live'}
        <span class="bw-ver live" role="tab" aria-selected="false" aria-label={isWaiting(jobOf(s.turn)) ? t('第 {n} 版 · 排队中', { n: s.n }) : t('第 {n} 版 · 生成中', { n: s.n })}>
          <span class="fr"><i class="inkdot"></i></span><b class="mono">{nn(s.n)}</b>
        </span>
      {:else}
        <button class="bw-ver bad" class:on={failOpen === s.turn} role="tab" aria-selected={failOpen === s.turn} type="button"
          aria-label={t('第 {n} 版 · 失败', { n: s.n })} onclick={(e) => { if (strip) failAnchor = e.currentTarget; onfail?.(failOpen === s.turn ? null : s.turn); }}>
          <span class="fr">{@html icon('failx')}</span><b class="mono">{nn(s.n)}</b>
        </button>
      {/if}
    {/each}
  </div>
{/snippet}

{#if strip}
  <div class="bw-vstrip">
    {@render slotRow()}
    {#if queued}<span class="bw-vq" role="status">{queued}</span>{/if}
    {#if par && !live}
      <button class="bw-ib sm" class:open={holding} type="button" aria-label={t('按住对照上一版')} title={t('按住对照上一版')}
        onpointerdown={cmpDown} onpointerup={cmpUp} onpointerleave={cmpUp} onpointercancel={cmpUp} onkeydown={cmpKey} onkeyup={cmpKey}>{@html icon('compare')}</button>
    {/if}
  </div>
  {#if failOpen && failAnchor && failSlot}
    <Layer title={t('失败')} sub={opLabel(opOf({ turn: failSlot.turn, asset: null, n: failSlot.n }))} anchor={failAnchor} width={280} onclose={() => { failAnchor = null; onfail?.(null); }}>
      <FailBody turn={failOpen} model={modelLabelOf({ model: jobOf(failOpen)?.key?.split('/').slice(1).join('/'), provider: jobOf(failOpen)?.key?.split('/')[0] })} onclose={() => { failAnchor = null; onfail?.(null); }} />
    </Layer>
  {/if}
{:else}
  <div class="bw-vcard">
    {@render slotRow()}
    {#if live}
      {@const lop = opOf({ turn: live.turn, asset: null, n: live.n })}
      <div class="bw-vline">
        <span class="op">{@html icon(opIcon(lop))}<span class="lb" use:fadeOverflow>{opLabel(lop)}</span></span>
        {#if liveModel}<span class="by" use:fadeOverflow>{liveModel}</span>{/if}
        {#if queued}<span class="par" role="status">{queued}</span>{:else}<span class="mono tm">{liveJob ? jobElapsed(liveJob) : '0:00'}</span>{/if}
        {#if canStop}<button class="bw-ib sm end" type="button" aria-label={t('取消')} title={t('取消')} onclick={() => cancelJob(liveJob.id)}>{@html icon('close')}</button>{/if}
      </div>
    {:else if failSlot}
      {@const fop = opOf({ turn: failSlot.turn, asset: null, n: failSlot.n })}
      <div class="bw-vline bad">
        <span class="op">{@html icon('failx')}<span class="lb" use:fadeOverflow>{t('失败')} · {opLabel(fop)}</span></span>
      </div>
      <FailBody turn={failSlot.turn} model={modelLabelOf({ model: jobOf(failSlot.turn)?.key?.split('/').slice(1).join('/'), provider: jobOf(failSlot.turn)?.key?.split('/')[0] })} onclose={() => onfail?.(null)} />
    {:else if shown}
      {#if shown.asset.prompt}
        <div class="bw-prompt sel-text" class:open={promptOpen} role="button" tabindex="0" aria-expanded={promptOpen}
          onclick={() => (promptOpen = !promptOpen)} onkeydown={(e) => { if (e.key === 'Enter') promptOpen = !promptOpen; }}>{shown.asset.prompt}</div>
      {/if}
      <div class="bw-vline">
        <span class="op">{@html icon(opIcon(op))}<span class="lb" use:fadeOverflow>{opLabel(op)}</span></span>
        <span class="by" use:fadeOverflow>{modelLabelOf(shown.asset)}</span>
        {#if par}<span class="mono par">← v{par.n}</span>{/if}
        {#if par}
          <button class="bw-ib sm end" class:open={holding} type="button" aria-label={t('按住对照上一版')} title={t('按住对照上一版')}
            onpointerdown={cmpDown} onpointerup={cmpUp} onpointerleave={cmpUp} onpointercancel={cmpUp} onkeydown={cmpKey} onkeyup={cmpKey}>{@html icon('compare')}</button>
        {/if}
      </div>
      {#if meta.length}<div class="bw-meta mono">{#each meta as m, i (i)}<span>{m}</span>{/each}</div>{/if}
    {/if}
  </div>
{/if}
