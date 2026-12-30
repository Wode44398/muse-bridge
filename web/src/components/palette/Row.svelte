<script>
  // 列表里一行的内容（外面那层可选中的壳在 Groups.svelte）。排法照协作通知块：
  //   左  一枚 32 的标志（会话是 agent 标志 + 状态环，别的是线稿图形）
  //   中  第一行标题（15 / 20）；第二行是这一条眼下的事（13 / 18）：［状态词］［活动图形］对象，或所在的位置
  //   右  只放一样东西：时间，或这一项自己的控件（开关、当前值、批准键）
  // 状态只用环和一个中性词说；颜色只出现在环和状态词上。
  import Who from './Who.svelte';
  import Pi from './Pi.svelte';
  import Toggle from '../ios27/Toggle.svelte';
  import { fileIcon } from '../../lib/fileIcons.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { relTime } from '../../lib/format.js';
  import { agentName } from '../../lib/collab/agents.js';
  import { t } from '../../lib/i18n.js';
  import { KIND_ICON, ICONS } from './icons.js';
  import { canApprove } from '../../lib/palette/approve.js';

  let { it, m, dark = false, phone = false, wide = false, sel = false, mutate } = $props();

  const s = $derived(it.kind === 'session' ? it.ref : null);
  const d = $derived(it.kind === 'setting' ? it.ref : null);
  const nl = $derived(it.kind === 'nl' ? m.nl : null);
  const tag = $derived(!s ? null
    : s.st === 'need' ? [s.need?.kind === 'approve' ? t('待批准') : s.need?.kind === 'question' ? t('待回复') : t('待处理'), 'need']
    : s.st === 'done' ? [t('已完成'), 'done'] : s.st === 'err' ? [t('失败'), 'err'] : null);
  // 待批准的那一行：选中时（手机上一直）右边换成两枚键，原地处理
  const quick = $derived(canApprove(s) && (sel || phone));
  const actIcon = (k) => (ICONS[k] ? k : 'think');
  const go = (e, act) => { e.stopPropagation(); mutate(() => m.run(it, act)); };
</script>

<span class="lead">
  {#if s}<Who agent={s.agent} st={s.st} size={30} {dark} />
  {:else if it.kind === 'file'}<span class="fi">{@html fileIcon(it.title, { size: 24 })}</span>
  {:else if it.kind === 'page'}
    {#if it.ref.agent}<Who agent={it.ref.agent} st="idle" size={30} {dark} />
    {:else if it.ref.img}<img class="pimg" src={it.ref.img} alt="" draggable="false" />
    {:else}<Pi name={it.ref.icon} size={20} />{/if}
  {:else if it.kind === 'ask'}<Who agent={m.askAgent} st="idle" size={30} {dark} />
  {:else if it.kind === 'opt'}
    {#if it.ref.agent}<Who agent={it.ref.agent} st="idle" size={30} {dark} />
    {:else if it.ref.danger}<Pi name="warn" size={20} />
    {:else if it.ref.free}<Pi name="pencil" size={20} />
    {:else}<Pi name={it.ref.on ? 'dot' : 'ring'} size={20} />{/if}
  {:else if it.kind === 'cmd'}<Pi name={it.ref.icon || 'cmd'} size={20} />
  {:else if it.kind === 'ctx'}<Pi name={it.icon} size={20} />
  {:else}<Pi name={KIND_ICON[it.kind] || 'ring'} size={20} />{/if}
</span>

<span class="main">
  {#if it.kind === 'ask'}
    <span class="tt">{t('发送给 {agent}', { agent: agentName(m.askAgent) })}</span>
    <span class="l2" use:fadeOverflow>{it.title}</span>
  {:else if it.kind === 'nl'}
    {#if nl?.phase === 'plan'}
      <span class="tt" use:fadeOverflow>{nl.plan.steps.map((x) => x.name).join(' → ')}</span>
      {#if wide}
        <span class="l2" use:fadeOverflow>{nl.plan.steps[0].result || nl.plan.steps[0].args.map((a) => a[1]).join(' · ')}</span>
      {:else}
        {#each nl.plan.steps as st, i}
          <span class="step"><span class="sn">{i + 1}</span><span class="sv">{st.result || st.args.map((a) => a[1]).join(' · ')}</span></span>
        {/each}
      {/if}
    {:else if nl?.phase === 'fail'}
      <span class="tt dim">{t('未解析为操作')}</span>
      {#if m.canAsk}<span class="l2">{t('按 Enter 发送给 {agent}', { agent: agentName(m.askAgent) })}</span>{/if}
    {:else}
      <span class="tt dim">{t('正在解析…')}</span>
      <span class="l2" use:fadeOverflow>{it.title}</span>
    {/if}
  {:else}
    <span class="tt" class:danger={it.ref?.danger} use:fadeOverflow>{#each it.seg || [{ t: it.title, on: false }] as g}{#if g.on}<b>{g.t}</b>{:else}{g.t}{/if}{/each}</span>
    {#if s}
      <span class="l2">
        {#if tag}<b class="tag" data-tone={tag[1]}>{tag[0]}</b>{/if}
        {#if s.st === 'need'}<span class="obj" class:mono={s.need.mono} use:fadeOverflow>{s.need.what || s.project}</span>
        {:else if s.st === 'run' && s.act}<Pi name={actIcon(s.act.kind)} size={14} sw={1.3} /><span class="obj" class:mono={s.act.mono} use:fadeOverflow>{s.act.obj || s.project}</span>
        {:else if it.snip}<span class="obj" use:fadeOverflow>{it.snip}</span>
        {:else}<span class="obj" use:fadeOverflow>{s.project || agentName(s.agent)}</span>{/if}
      </span>
    {:else if it.sub && it.kind !== 'more'}
      <span class="l2" use:fadeOverflow>{it.sub}</span>
    {/if}
  {/if}
</span>

<span class="tail">
  {#if s}
    {#if quick}
      <button type="button" class="nb" tabindex="-1" onclick={(e) => go(e, 'reject')}>{t('拒绝')}</button>
      <button type="button" class="nb solid" tabindex="-1" onclick={(e) => go(e, 'approve')}>{t('批准')}</button>
    {:else if s.mtime}<span class="tm">{relTime(s.mtime)}</span>{/if}
  {:else if d}
    {#if d.ctl === 'toggle'}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <span class="tg" onclick={(e) => e.stopPropagation()}><Toggle checked={!!d.get()} ink {dark} label={d.label} onchange={() => mutate(() => m.run(it, 'toggle'))} /></span>
    {:else if d.ctl === 'go'}<Pi name="open" size={16} />
    {:else}<span class="val">{d.text()}</span>{#if d.ctl === 'pick'}<Pi name="right" size={14} />{/if}{/if}
  {:else if it.kind === 'cmd' && it.ref.params?.length}<Pi name="right" size={14} />
  {:else if it.kind === 'opt' && it.ref.on}<Pi name="check" size={16} />
  {/if}
</span>

<style>
  .lead { flex: none; width: 32px; height: 32px; display: grid; place-items: center; color: var(--i-label2); }
  .fi { display: grid; } .fi :global(svg) { display: block; }
  .pimg { width: 24px; height: 24px; display: block; border-radius: 6px; }

  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .tt { min-width: 0; overflow: hidden; white-space: nowrap; font-size: 15px; line-height: 20px; font-weight: 500; letter-spacing: -.2px; color: var(--i-label); }
  .tt b { font-weight: 700; }
  .tt.dim { color: var(--i-label2); }
  .tt.danger { color: var(--c-err-ink); }
  .l2 { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; font-size: 13px; line-height: 18px; color: var(--i-label2); }
  .l2 :global(.pi) { opacity: .8; }
  .tag { flex: none; font-weight: 600; letter-spacing: .01em; }
  .tag[data-tone='need'] { color: var(--c-need-ink); }
  .tag[data-tone='done'] { color: var(--c-done-ink); }
  .tag[data-tone='err'] { color: var(--c-err-ink); }
  .obj { min-width: 0; overflow: hidden; white-space: nowrap; }
  .mono { font-family: var(--cv-mono); font-size: 12.5px; letter-spacing: 0; font-feature-settings: "calt" 0; }

  /* 右边只有一样东西，都贴右缘 */
  .tail { flex: none; display: flex; align-items: center; gap: 6px; color: var(--i-label3); }
  .tm { font-size: 13px; line-height: 18px; color: var(--i-label3); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .val { max-width: 150px; overflow: hidden; text-overflow: ellipsis; font-size: 13px; line-height: 18px; color: var(--i-label2); white-space: nowrap; }
  .tg { display: grid; }
  .nb { flex: none; height: 30px; padding: 0 14px; border: 0; border-radius: 15px; font: inherit; font-size: 13px; line-height: 30px; font-weight: 600; cursor: pointer;
        background: var(--i-fill1); color: var(--i-label); -webkit-tap-highlight-color: transparent; }
  .nb.solid { background: var(--i-accent); color: var(--i-on-accent); }
  @media (hover: hover) { .nb:hover { filter: brightness(1.14); } }

  /* 没有「细看」那一块时（手机），解析结果一步一行 */
  .step { display: flex; align-items: center; gap: 8px; min-width: 0; margin-top: 4px; font-size: 13px; line-height: 18px; color: var(--i-label2); }
  .sn { flex: none; width: 16px; height: 16px; border-radius: 50%; display: grid; place-items: center; font-family: var(--cv-mono); font-size: 10px; box-shadow: inset 0 0 0 1px var(--i-label4); }
  .sv { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
</style>
