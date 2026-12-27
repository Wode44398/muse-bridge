<script>
  // 「细看」那一块的内容：上半是「看」（选中的这一条是什么、现在什么状态），下半是「做」（能对它做的事，Tab 进来选）。
  // 没有自己的底：它直接落在玻璃块上——上半在墨里，下半落在透出背景的那一截玻璃上，材质本身把两半分开，不画分隔线。
  // 手机上没有这一块：动作从长按出来（Palette.svelte 的动作卡），那张卡也用这个组件，compact = true 时只画头和动作。
  import Who from './Who.svelte';
  import Pi from './Pi.svelte';
  import Mark from '../collab/Mark.svelte';
  import Segmented from '../ios27/Segmented.svelte';
  import { fileIcon } from '../../lib/fileIcons.js';
  import { relTime } from '../../lib/format.js';
  import { agentName } from '../../lib/collab/agents.js';
  import { schedText, whenText } from '../../lib/routineText.js';
  import { renderMarkdown } from '../../lib/md.js';
  import { runOp } from '../../lib/palette/api.js';
  import { t, tc } from '../../lib/i18n.js';
  import { KIND_ICON, ICONS } from './icons.js';

  let { m, it, dark = false, compact = false, mutate, apadEl = $bindable(), actsEl = $bindable(), bodyEl = $bindable() } = $props();

  const s = $derived(it?.kind === 'session' ? it.ref : null);
  const f = $derived(it?.kind === 'file' ? it.ref : null);
  const d = $derived(it?.kind === 'setting' ? it.ref : null);
  const c = $derived(it?.kind === 'cmd' ? it.ref : null);
  const flow = $derived(m.flow);
  const res = $derived(compact ? null : m.result);
  const actIcon = (k) => (ICONS[k] ? k : 'think');
  const tagOf = (x) => (x.st === 'need' ? [x.need?.kind === 'approve' ? t('待批准') : x.need?.kind === 'question' ? t('待回复') : t('待处理'), 'need']
    : x.st === 'run' ? [t('运行中'), ''] : x.st === 'done' ? [t('已完成'), 'done'] : x.st === 'err' ? [t('失败'), 'err'] : null);
  const pageStats = (agent) => {
    const all = m.sessions.filter((x) => x.agent === agent && !x.archived);
    return { run: all.filter((x) => x.st === 'run').length, need: all.filter((x) => x.st === 'need').length, recent: [...all].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 4) };
  };
  const WIN = { '5h': () => t('5 小时窗口'), week: () => t('本周'), quota: () => t('额度') };
  const C = 2 * Math.PI * 15;

  // 选中一条会话：停一下再取它最近两条消息（方向键连按时不逐条去问）
  let turns = $state({ key: '', rows: [] });
  $effect(() => {
    const x = s, key = it?.key || '';
    if (compact || !x) return;
    if (turns.key === key) return;
    const timer = setTimeout(async () => {
      let rows = [];
      try {
        const r = await runOp('sessions.read', { ...(x.agent === 'claude' ? {} : { agent: x.agent }), sessionId: x.id, limit: 4, tools: false });
        rows = (r?.messages || []).filter((q) => q && q.text).slice(-2).map((q) => ({ u: q.role === 'user', text: String(q.text).slice(0, 400) }));
      } catch { rows = []; }
      turns = { key, rows };
    }, 240);
    return () => clearTimeout(timer);
  });
  const md = $derived(it?.kind === 'manual' ? renderMarkdown(String(it.ref.markdown || it.ref.summary || '').slice(0, 3000)) : '');
</script>

{#if it}
  <div class="pv" class:compact>
    <header class="ph">
      <span class="pl">
        {#if res}<Pi name="check" size={24} />
        {:else if s}<Who agent={s.agent} st={s.st} size={38} {dark} />
        {:else if f}<span class="fi">{@html fileIcon(it.title, { size: 32 })}</span>
        {:else if it.kind === 'page' && it.ref.agent}<Who agent={it.ref.agent} st="idle" size={38} {dark} />
        {:else if it.kind === 'page' && it.ref.img}<img class="pimg" src={it.ref.img} alt="" />
        {:else if it.kind === 'page'}<Pi name={it.ref.icon} size={24} />
        {:else if it.kind === 'ask' || (it.kind === 'nl' && m.nl?.phase !== 'plan')}<Who agent={m.askAgent} st="idle" size={38} {dark} />
        {:else if it.kind === 'opt' && flow}<Pi name={flow.cmd.icon || 'cmd'} size={24} />
        {:else if c}<Pi name={c.icon || 'cmd'} size={24} />
        {:else if it.kind === 'ctx'}<Pi name={it.icon} size={24} />
        {:else}<Pi name={KIND_ICON[it.kind] || 'ring'} size={24} />{/if}
      </span>
      <span class="pt">
        <span class="t1">
          {#if res}{res.title}
          {:else if it.kind === 'ask'}{t('发送给 {agent}', { agent: agentName(m.askAgent) })}
          {:else if it.kind === 'nl'}{m.nl?.phase === 'plan' ? t('解析为操作') : m.nl?.phase === 'fail' ? t('未解析为操作') : t('正在解析…')}
          {:else if it.kind === 'opt' && flow}{flow.cmd.label}
          {:else}{it.title}{/if}
        </span>
        <span class="t2">
          {#if res}{t('返回结果')}
          {:else if s}{[agentName(s.agent), s.project, s.archived ? t('已归档') : ''].filter(Boolean).join(' · ')}
          {:else if f}{it.sub || t('工作空间')}
          {:else if d}{t('设置')} · {d.sec}
          {:else if c}{t('命令')} · {c.group}
          {:else if it.kind === 'routine'}{t('定时任务')} · {agentName(it.ref.agent || 'claude')}
          {:else if it.kind === 'page'}{t('分页')}
          {:else if it.kind === 'manual'}{t('手册')}
          {:else if it.kind === 'ask'}{t('新对话')}
          {:else if it.kind === 'nl'}{t('执行前需确认')}
          {:else if it.kind === 'opt' && flow}{#if flow.cmd.params.length > 1}{t('第 {i} / {n} 步', { i: flow.step + 1, n: flow.cmd.params.length })}{:else if flow.cmd.setting}{t('设置')} · {flow.cmd.setting.sec}{:else}{flow.cmd.params[0].label}{/if}
          {:else if it.kind === 'ctx'}{t('带入内容')}{/if}
        </span>
      </span>
    </header>

    {#if !compact}
      <div class="pb" class:scroll={!!res || it.kind === 'manual'} bind:this={bodyEl}>
        {#if res}
          <pre class="out sel-text">{res.text}</pre>
        {:else if s}
          {@const tg = tagOf(s)}
          <p class="st">
            {#if tg}<b class="tag" data-tone={tg[1]}>{tg[0]}</b>{/if}
            {#if s.st === 'need' && s.need.what}<span class:mono={s.need.mono}>{s.need.what}</span>
            {:else if s.st === 'run' && s.act}<Pi name={actIcon(s.act.kind)} size={14} sw={1.3} /><span class:mono={s.act.mono}>{s.act.obj}</span>
            {:else if s.mtime}<span>{relTime(s.mtime)}</span>{/if}
          </p>
          {#if it.snip}<p class="turn q">{it.snip}</p>{/if}
          {#if turns.key === it.key}
            {#each turns.rows as r}<p class="turn" class:u={r.u}>{r.text}</p>{/each}
          {/if}
        {:else if f}
          <p class="path mono">{f.rel}</p>
        {:else if d}
          {#if d.ctl === 'seg'}
            <div class="segw"><Segmented size="small" label={d.label} value={d.get()} options={d.options.map(([value, label]) => ({ value, label }))} onchange={(v) => mutate(() => m.run(it, 'set:' + v))} /></div>
          {:else if d.ctl !== 'go'}
            <div class="kv"><span>{t('当前')}</span><b>{d.text()}</b></div>
          {/if}
          {#if d.note}<p class="st"><span>{d.note}</span></p>{/if}
        {:else if c}
          {#if c.preview === 'usage'}
            <div class="usage">
              {#each m.usage.rows as u}
                <div class="ug">
                  <span class="ugr">
                    <svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" class="rb" /><circle cx="18" cy="18" r="15" class="rf" stroke-dasharray="{C * u.pct / 100} {C}" transform="rotate(-90 18 18)" /></svg>
                    <b>{u.pct}</b>
                  </span>
                  <span class="ul"><span class="ua"><Mark agent={u.agent} bare size={16} {dark} />{WIN[u.win]?.() || ''}</span>{#if u.resetAt}<span class="ur">{t('{when} 重置', { when: whenText(u.resetAt) })}</span>{/if}</span>
                </div>
              {/each}
            </div>
          {:else if c.params?.length}
            <ol class="steps">
              {#each c.params as p, i}<li><span class="sn">{i + 1}</span>{p.label}</li>{/each}
            </ol>
          {/if}
          {#if c.op}<p class="st"><code class="mono">{c.op}</code></p>{/if}
          {#if c.danger}<p class="st"><b class="tag" data-tone="err">{t('需要确认')}</b></p>{/if}
        {:else if it.kind === 'page' && it.ref.agent}
          {@const st = pageStats(it.ref.agent)}
          <div class="counts">
            <span class="cnt" title={t('运行中')}><Mark agent="" st="run" size={18} {dark} /><b>{st.run}</b></span>
            <span class="cnt" title={t('待处理')}><Mark agent="" st="need" size={18} {dark} /><b>{st.need}</b></span>
          </div>
          <ul class="mini">{#each st.recent as x}<li><span>{x.title}</span><em>{relTime(x.mtime)}</em></li>{/each}</ul>
        {:else if it.kind === 'routine'}
          <div class="kv"><span>{t('周期')}</span><b>{schedText(it.ref.schedule)}</b></div>
          {#if it.ref.nextRun}<div class="kv"><span>{t('下次运行')}</span><b>{whenText(it.ref.nextRun)}</b></div>{/if}
          <div class="kv"><span>{t('状态')}</span><b>{it.ref.enabled ? t('启用') : t('已暂停')}</b></div>
        {:else if it.kind === 'manual'}
          <div class="man sel-text">{@html md}</div>
        {:else if it.kind === 'ask' || (it.kind === 'nl' && m.nl?.phase !== 'plan')}
          <p class="turn u">{it.title}</p>
          {#if m.askAgents.length > 1}
            <div class="agents" role="radiogroup" aria-label={t('执行 agent')}>
              {#each m.askAgents as a}
                <button type="button" class="ag" class:on={m.askAgent === a} role="radio" aria-checked={m.askAgent === a} aria-label={agentName(a)} title={agentName(a)} tabindex="-1" onclick={() => (m.askAgent = a)}>
                  <Mark agent={a} bare size={22} {dark} />
                </button>
              {/each}
            </div>
          {/if}
        {:else if it.kind === 'nl'}
          <ol class="plan">
            {#each m.nl.plan.steps as st, i}
              <li>
                <span class="sn">{i + 1}</span>
                <span class="pn"><b>{st.name}</b></span>
                {#each st.args as [k, v]}<span class="pa"><i>{k}</i>{v}</span>{/each}
                {#if st.result}<span class="pr">{#if st.agent}<Mark agent={st.agent} bare size={16} {dark} />{/if}{st.result}</span>{/if}
              </li>
            {/each}
          </ol>
        {:else if it.kind === 'ctx' && m.ctx}
          <p class="turn q" class:mono={m.ctx.kind !== 'text'}>{m.ctx.kind === 'text' ? m.ctx.text : m.ctx.url}</p>
        {:else if it.kind === 'opt' && flow}
          {#if flow.cmd.target}<div class="kv"><span>{t('对象')}</span><b>{flow.cmd.target}</b></div>{/if}
          {#if flow.cmd.setting}<div class="kv"><span>{t('当前')}</span><b>{flow.cmd.setting.text()}</b></div>{/if}
          {#if m.param?.hint}<p class="st"><span>{m.param.hint}</span></p>{/if}
          {#if flow.cmd.params.length > 1}
            <ol class="steps live">
              {#each flow.cmd.params as p, i}
                <li class:done={i < flow.step} class:now={i === flow.step}>
                  <span class="sn">{#if i < flow.step}<Pi name="check" size={11} sw={2} />{:else}{i + 1}{/if}</span>{p.label}
                  {#if flow.shown[p.id]}<b>{flow.shown[p.id].label}</b>{/if}
                </li>
              {/each}
            </ol>
          {/if}
        {/if}
      </div>
    {/if}

    {#if m.actions.length && it.kind !== 'more' && it.kind !== 'opt' && !res}
      <div class="acts" bind:this={actsEl} role="listbox" aria-label={tc('palette', '操作')}>
        <span class="apad" bind:this={apadEl}></span>
        {#each m.actions as a, i (a.id)}
          <button type="button" class="act" class:danger={a.danger} data-a={i} role="option" aria-selected={m.col === 'act' && m.actHi === i} tabindex="-1"
            onpointermove={() => { if (m.col === 'act') m.actHi = i; }} onclick={() => mutate(() => m.run(it, a.id))}>
            {#if a.agent}<Mark agent={a.agent} bare size={18} {dark} />{:else}<Pi name={a.icon} size={compact ? 20 : 16} />{/if}
            <span class="al">{a.label}</span>
            {#if a.keys}<kbd>{a.keys}</kbd>{/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .pv { height: 100%; display: flex; flex-direction: column; min-height: 0; }
  .ph { flex: none; display: flex; align-items: flex-start; gap: 12px; padding: 20px 20px 0; }
  .pl { flex: none; width: 38px; height: 38px; display: grid; place-items: center; color: var(--i-label2); }
  .fi { display: grid; } .fi :global(svg) { display: block; }
  .pimg { width: 28px; height: 28px; border-radius: 7px; }
  .pt { min-width: 0; display: flex; flex-direction: column; }
  .t1 { font-size: 17px; line-height: 22px; font-weight: 650; letter-spacing: -.3px; color: var(--i-label); overflow-wrap: anywhere;
        display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .t2 { font-size: 13px; line-height: 18px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .pb { flex: 1; min-height: 0; overflow: hidden; padding: 16px 20px 8px; display: flex; flex-direction: column; gap: 12px;
        -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent); }
  .pb.scroll { overflow-y: auto; scrollbar-width: none; padding-bottom: 28px; }
  .pb.scroll::-webkit-scrollbar { display: none; }
  .mono, code { font-family: var(--cv-mono); font-size: 12.5px; letter-spacing: 0; font-feature-settings: "calt" 0; }
  p { margin: 0; }
  /* 状态那一行：同列表里的第二行，［状态词］［活动图形］对象 */
  .st { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 13px; line-height: 18px; color: var(--i-label2); white-space: nowrap; overflow: hidden; }
  .st span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .st code { color: var(--i-label3); }
  .tag { flex: none; font-weight: 600; letter-spacing: .01em; color: var(--i-label); }
  .tag[data-tone='need'] { color: var(--c-need-ink); }
  .tag[data-tone='done'] { color: var(--c-done-ink); }
  .tag[data-tone='err'] { color: var(--c-err-ink); }
  .turn { font-size: 13px; line-height: 20px; color: var(--i-label); text-wrap: pretty; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 6; line-clamp: 6; -webkit-box-orient: vertical; overflow: hidden; }
  .turn.u { align-self: flex-end; max-width: 88%; padding: 6px 12px; border-radius: 16px; background: var(--sel); -webkit-line-clamp: 3; line-clamp: 3; }
  .turn.q { padding: 8px 12px; border-radius: 14px; background: var(--sel); -webkit-line-clamp: 5; line-clamp: 5; }
  .path { font-size: 12.5px; line-height: 20px; color: var(--i-label2); overflow-wrap: anywhere; }
  .out { margin: 0; font-family: var(--cv-mono); font-size: 12px; line-height: 18px; color: var(--i-label); white-space: pre-wrap; overflow-wrap: anywhere; }
  .kv { display: flex; align-items: baseline; gap: 12px; font-size: 13px; line-height: 20px; }
  .kv span { flex: none; width: 48px; color: var(--i-label3); }
  .kv b { font-weight: 500; color: var(--i-label); min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .segw { width: 100%; }

  .steps, .plan { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }
  .steps li { display: flex; align-items: center; gap: 10px; font-size: 13px; line-height: 20px; color: var(--i-label2); }
  .steps li b { font-weight: 500; color: var(--i-label); margin-left: auto; max-width: 56%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .steps.live li.now { color: var(--i-label); font-weight: 600; }
  .sn { flex: none; width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font-family: var(--cv-mono); font-size: 10.5px; font-weight: 400; color: var(--i-label2); box-shadow: inset 0 0 0 1px var(--i-label4); }
  .steps.live li.done .sn { background: var(--i-accent); color: var(--i-on-accent); box-shadow: none; }
  .steps.live li.now .sn { box-shadow: inset 0 0 0 1.5px var(--i-label); color: var(--i-label); }
  .plan { gap: 16px; }
  .plan li { display: grid; grid-template-columns: 18px 1fr; gap: 2px 10px; align-items: baseline; }
  .plan .sn { align-self: center; }
  .pn { min-width: 0; font-size: 13px; line-height: 20px; color: var(--i-label); }
  .pn b { font-weight: 600; }
  .pa, .pr { grid-column: 2; display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; line-height: 18px; color: var(--i-label2); overflow-wrap: anywhere; }
  .pa i { flex: none; font-style: normal; color: var(--i-label3); }
  .pr { color: var(--i-label); font-weight: 500; }

  .agents { display: flex; gap: 8px; }
  .ag { width: 48px; height: 48px; display: grid; place-items: center; border: 0; padding: 0; border-radius: 16px; background: none; cursor: pointer; opacity: .5; }
  .ag:hover { background: var(--sel); opacity: .8; }
  .ag.on { background: var(--sel); opacity: 1; box-shadow: inset 0 0 0 1.5px var(--i-label3); }
  .counts { display: flex; gap: 20px; }
  .cnt { display: flex; align-items: center; gap: 6px; }
  .cnt b { font-size: 15px; line-height: 20px; font-weight: 600; color: var(--i-label); font-variant-numeric: tabular-nums; }
  .mini { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }
  .mini li { display: flex; gap: 12px; font-size: 13px; line-height: 20px; color: var(--i-label); }
  .mini li span { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .mini li em { flex: none; font-style: normal; color: var(--i-label3); font-variant-numeric: tabular-nums; }
  /* 手册：正文是 md.js 渲染出来的 HTML，选择器要 :global 才不会被编译器剪掉 */
  .man { font-size: 13px; line-height: 20px; color: var(--i-label); overflow-wrap: anywhere; }
  .man :global(h1), .man :global(h2), .man :global(h3), .man :global(h4) { margin: 0 0 6px; font-size: 13px; line-height: 20px; font-weight: 650; }
  .man :global(p), .man :global(ul), .man :global(ol), .man :global(pre), .man :global(table) { margin: 0 0 8px; }
  .man :global(ul), .man :global(ol) { padding-left: 18px; }
  .man :global(code) { font-family: var(--cv-mono); font-size: 12px; }
  .man :global(pre) { white-space: pre-wrap; padding: 8px 10px; border-radius: 10px; background: var(--sel); }
  .man :global(table) { border-collapse: collapse; font-size: 12px; }
  .man :global(td), .man :global(th) { padding: 2px 6px; border: .5px solid var(--i-label4); text-align: left; }
  .usage { display: flex; flex-direction: column; gap: 12px; }
  .ug { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .ugr { position: relative; flex: none; width: 40px; height: 40px; display: grid; place-items: center; }
  .ugr svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .ugr b { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--i-label); }
  .rb { fill: none; stroke: var(--i-label4); stroke-width: 2.5; }
  .rf { fill: none; stroke: var(--i-label); stroke-width: 2.5; stroke-linecap: round; }
  .ul { min-width: 0; display: flex; flex-direction: column; }
  .ua { display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 20px; color: var(--i-label); white-space: nowrap; }
  .ur { font-size: 12px; line-height: 16px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* 动作：一列，贴着块底；最多露五条，多的在里面滚。选中底由面板的驱动逐帧推（.apad） */
  .acts { position: relative; flex: none; padding: 0 8px 16px; display: flex; flex-direction: column; max-height: 196px; overflow-y: auto; scrollbar-width: none;
          -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 16px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 16px), transparent); }
  .acts::-webkit-scrollbar { display: none; }
  .apad { position: absolute; left: 8px; right: 8px; top: 0; height: 36px; border-radius: 12px; background: var(--sel); opacity: 0; pointer-events: none; will-change: transform, opacity; }
  .act { position: relative; flex: none; display: flex; align-items: center; gap: 12px; height: 36px; padding: 0 12px; border: 0; border-radius: 12px; background: none; font: inherit; font-size: 13px; color: var(--i-label); text-align: left; cursor: pointer; }
  .act :global(.pi) { color: var(--i-label2); }
  .act.danger, .act.danger :global(.pi) { color: var(--c-err-ink); }
  .al { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  kbd { flex: none; font-family: var(--cv-mono); font-size: 11.5px; color: var(--i-label3); }
  @media (hover: hover) { .act:hover { background: var(--sel); } }

  /* 手机的动作卡：只有头和动作 */
  .compact .ph { padding: 12px 20px 8px; }
  .compact .acts { max-height: none; padding: 0 8px; -webkit-mask-image: none; mask-image: none; }
  /* 图标排在卡头那枚标志的正下方，字和标题对齐 */
  .compact .act { height: 48px; font-size: 15px; border-radius: 18px; }
  .compact .act > :global(:is(.pi, .mk)) { margin: 0 9px; }
  .compact .apad, .compact kbd { display: none; }
</style>
