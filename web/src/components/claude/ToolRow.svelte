<script>
  // 官方 /code 页「单条工具行」（c360a9e1c OF 的非 Agent 分支 + 展开体 nM/iM，规格
  // agent-tool-card.md §2.3 / §2.5）：动词 + meta（文件名 / 命令描述 / pattern / url…）+
  // 尾巴（Failed / Stopped / Denied），点开看 input 参数表。
  //
  // 状态语义（§2.4）：
  //   · running（650ms 防抖）→ runningVerb / runningLabel + 流光；
  //   · error → failedVerb（"Failed to read"）或 failedLabel（"Failed to fix login bug"），红；
  //     没有可用的失败文案（"Used X" 类）才退成 verb 红 + 尾巴 "Failed"（bridge 小偏离：官方对
  //     非 Agent 工具不挂 Failed 尾巴，但那样一句红字 "Used foo" 看不出是失败）；
  //   · 轮中断（interrupted）→ verb + 尾巴 "Stopped"，不算失败；后台 shell 的任务 stopped 同理；
  //   · 后台化的 Bash（run_in_background）在任务确认 completed 前不用 doneLabel。
  // run：ToolGroup 按官方 hF 并进来的「同一文件连续读写」——一行代表整个 run，Read 带行号
  // 范围 "(1–200, 201–400)"，展开体逐个列参数。
  import { untrack } from 'svelte';
  import { toolVerb, morphText } from '../../lib/toolVerbs.js';
  import { taskRunning } from '../../lib/taskModel.js';
  import { glyph } from '../../lib/claudeIcons.js';
  import { sessionTarget, sessionTitle } from '../../lib/sessionFamily.svelte.js';
  import { openSession, chat, send } from '../../lib/chat.svelte.js';
  import { api } from '../../lib/api.js';
  import { me } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { deniedRuleable, deniedRetryText } from '../../lib/deniedAllow.js';
  import { openAgentSession } from '../../lib/collab/open.js';
  import { hub } from '../../lib/collab/hub.svelte.js';
  import { agentName } from '../../lib/collab/agents.js';
  import AgentTile from './workspace/AgentTile.svelte';
  import { session } from '../../lib/state.svelte.js';
  import { IS_CSNAP } from '../../lib/csnap.js';
  import ToolCard from './ToolCard.svelte';   // 插件工具的结果卡片（render:'card'，lib/toolCard）
  import { foldable, armToggle } from '../../lib/transitions.js';

  let { tool, run = undefined, inGroup = false, live = false } = $props();

  const tools = $derived(Array.isArray(run) && run.length ? run : [tool]);
  const d = $derived(toolVerb(tool));
  const task = $derived(tool.task || null);

  const anyRunning = $derived(tools.some((x) => x.status === 'running'));
  const anyError = $derived(tools.some((x) => x.status === 'error'));
  const allError = $derived(tools.length > 0 && tools.every((x) => x.status === 'error'));
  const interrupted = $derived(tools.some((x) => !!x.interrupted));
  const rejected = $derived(tools.some((x) => !!(x.rejected || x.denied)));
  // 自动模式分类器拦下的（perm_denied 帧 / 历史里 CLI 的分类器拒绝句）：官方尾巴「Blocked by auto mode」
  const autoBlocked = $derived(tools.some((x) => x.denied === 'classifier' || x.denied === 'auto'));
  // 被自动模式拦下、Claude 因此停下之后：行下给「允许一次 / 始终允许」（CLI 2.1.347 终端 ctrl+x o / y 的 bridge 版，
  // 服务端 routes/claude-denied.mjs）。只给最新一条回答里的单行工具、这一轮已结束、手上有完整入参的；
  // 「始终允许」只给主机管理员（成员的规则只在本会话有效），且这个调用能写成精确规则。
  const inLatest = $derived(!!(chat.messages.at(-1)?.segments || []).some((s) => s && s.kind === 'tools' && (s.tools || []).includes(tool)));
  const canAllow = $derived(!IS_CSNAP && autoBlocked && tools.length === 1 && !!session.id && !session.busy && !!tool.input && inLatest);
  const canAlways = $derived(canAllow && me.kind === 'admin' && deniedRuleable(tool.name, tool.input));
  let allowing = $state('');   // '' | 'once' | 'always'
  let allowed = $state('');    // 成功后的范围
  let allowErr = $state('');
  async function allowDenied(scope, e) {
    e.stopPropagation();
    if (allowing || allowed) return;
    allowing = scope; allowErr = '';
    try {
      await api.allowDenied(session.id, tool.name, tool.input, scope);
      allowed = scope;
      send(deniedRetryText(tool.name, tool.input, t), []);
    } catch (err) {
      allowErr = err?.status === 422 ? t('此操作无法保存为规则') : t('操作失败，请重试');
    } finally { allowing = ''; }
  }
  // 工具结果已回但后台任务（后台 Bash）仍在跑 → 用任务状态（官方 U）
  const U = $derived(!anyRunning && task ? task.status : undefined);
  const H = $derived((!!live && anyRunning) || taskRunning(U));   // 后台任务态不受本轮结束影响（同 WorkflowCard）
  // 官方 Wh(…, 650)：运行态切换稳定 650ms 后才落到显示（快工具不闪）；首帧取当前值
  let V = $state(untrack(() => H));
  $effect(() => {
    const v = H;
    if (v === V) return;
    const timer = setTimeout(() => { V = v; }, 650);
    return () => clearTimeout(timer);
  });

  const stopped = $derived(U === 'stopped');
  const B = $derived(anyError || U === 'failed' || stopped);
  const le = $derived((allError || U === 'failed') && !interrupted && !rejected);
  const de = $derived(!d.doneLabelNeedsBackgroundConfirmation || U === 'completed');
  // 整句标签优先（官方 ce）：running → runningLabel；失败 → failedLabel；完成 → doneLabel
  const ce = $derived(stopped ? undefined : V ? d.runningLabel : B ? (le ? d.failedLabel : undefined) : de ? d.doneLabel : undefined);
  const ue = $derived(B && !stopped && le ? d.failedVerb : undefined);
  const verbText = $derived(ce ?? (V ? d.runningVerb : (ue ?? d.verb)));
  const showMeta = $derived(!!d.meta && !ce);
  // 会话协作工具：meta 指向的会话（派生出的子会话按标题找；发消息 / 读会话按 to 找），找得到就能点过去。
  // 跨 agent（12-06）：别家的会话（'agy:<id>'、自动开的、按 name 找到的）点了进那一家分页的那条会话，meta 前带那一家的标志；
  // 'grp_…' 显示那个工作组的目标、'call_…' 只显示——两种都不可点。Claude 自己的会话照旧在本页打开。
  // start_session 开出来的别家会话按这一行的调用号（tool.id）精确对上；按标题回退只在同一家里找。
  const target = $derived(d.sessionRef && !IS_CSNAP ? sessionTarget(session.id, d.sessionRef, tool.id || '') : null);
  const refId = $derived(target && target.id ? target.id : '');
  const refAgent = $derived(target && target.agent && target.agent !== 'claude' ? target.agent : '');
  const groupGoal = $derived(target && target.group ? (hub.groups.find((g) => g && g.id === target.group)?.goal || '') : '');
  const refLabel = $derived(groupGoal || (d.sessionRef && d.sessionRef.to && refId ? (sessionTitle(refId, '') || d.meta) : d.meta));
  function openRef(e) {
    e.stopPropagation();
    if (refAgent) openAgentSession({ agent: refAgent, sessionId: refId }); else openSession(refId);
  }
  const metaPrimary = $derived(!!(d.metaIsPath || d.metaIsCode));
  const danger = $derived(!V && B && !stopped && !interrupted && !rejected);
  const tail = $derived(V || (!stopped && !interrupted)
    ? (!V && rejected ? (autoBlocked ? 'Blocked by auto mode' : 'Denied') : (!V && B && !ce && !ue ? 'Failed' : ''))
    : 'Stopped');

  // 合并 Read 的行号范围（官方 Z）：每条 offset/limit → "a–b"，全部有值才显示
  const ranges = $derived.by(() => {
    const rs = tools.map((x) => {
      const inp = x.input || {};
      if (inp.offset === undefined && inp.limit === undefined) return null;
      const s = Number(inp.offset) || 1;
      const l = Number(inp.limit);
      return l > 0 ? `${s}–${s + l - 1}` : `${s}–`;
    });
    return rs.length && rs.every(Boolean) ? `(${rs.join(', ')})` : '';
  });

  // —— 展开体：input 参数表（官方 iM）——路径用等宽 chip、命令/pattern 等宽块（Bash 前缀 "$ "）
  const ORDER = ['file_path', 'notebook_path', 'path', 'command', 'pattern', 'glob', 'url', 'query', 'description',
    'prompt', 'subagent_type', 'run_in_background', 'skill', 'subject', 'name', 'offset', 'limit', 'todosCount'];
  const CHIP = new Set(['file_path', 'notebook_path', 'path']);
  const CODE = new Set(['command', 'cmd', 'script', 'shell', 'code', 'pattern', 'regex', 'glob']);
  function paramsOf(x) {
    const inp = x.input && typeof x.input === 'object' ? x.input : {};
    // findings（代码审查结论）不进参数表，下面单独逐条列
    const keys = Object.keys(inp).filter((k) => k !== 'findings' && inp[k] !== undefined && inp[k] !== null && inp[k] !== '');
    keys.sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return ((ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)) || a.localeCompare(b);
    });
    return keys.map((k) => {
      const v = inp[k];
      let key = k, value = typeof v === 'string' ? v : JSON.stringify(v);
      if (k === 'todosCount') { key = 'todos'; value = `${v} ${Number(v) === 1 ? 'item' : 'items'}`; }
      return { key, value, chip: CHIP.has(k), code: CODE.has(k), prefix: k === 'command' ? (x.name === 'PowerShell' ? '> ' : '$ ') : '' };
    });
  }
  const findingsOf = (x) => (x.input && Array.isArray(x.input.findings) ? x.input.findings : []);
  // 审查结论分级（ReportFindings 的 severity）：important = 这次改动引入或加重的问题；pre_existing = 改动前就有；nit = 次要
  const SEV = { important: () => t('重要'), pre_existing: () => t('既有问题'), nit: () => t('次要') };
  const bodies = $derived(tools.map((x) => ({ tool: x, params: paramsOf(x), findings: findingsOf(x) })));
  const hasParams = $derived(bodies.some((b) => b.params.length > 0 || b.findings.length > 0));
  // 没有参数子集可列时退回服务端摘要（summary）——与 meta 相同就不重复
  const summaryLine = $derived.by(() => {
    const s = String(tool.summary || '').trim();
    return !hasParams && s && s !== d.meta ? s : '';
  });
  const expandable = $derived(hasParams || !!summaryLine);

  // 展开态记在「哪一条工具」上，而不是一个裸布尔：消息列表按下标复用组件（Thread 的 each 按下标 key、
  // 单行工具不经分组的 keyed each），切会话 / 重建后这个组件可能接着渲染另一条工具——裸布尔会让
  // 上一个会话里点开的那一行在新会话同一位置照样开着。工具 id 换了就自然算收起。
  const openKey = $derived(tool.id || tool);
  let openFor = $state(null);
  const open = $derived(openFor !== null && openFor === openKey);
  let mounted = $state(false);   // 首次展开后保持挂载（官方 Ny）；收起 / 显隐交给 foldable（带高度过渡）
  function toggle() { if (!expandable) return; armToggle(); openFor = open ? null : openKey; if (openFor !== null) mounted = true; }
  function onKey(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }
</script>

<div class="wrap" data-stage="card.tool" data-stage-key={tool.id} class:ingroup={inGroup}>
  <div class="row" class:expandable={expandable} role="button" tabindex="0" aria-expanded={expandable ? open : undefined} onclick={toggle} onkeydown={onKey}>
    <span class="verb" class:cl-shine={V} class:danger={danger} class:trunc={!!ce} class:nowrap={!ce} use:morphText={verbText}>{verbText}</span>
    {#if showMeta}
      {#if refAgent}<span class="ag" title={agentName(refAgent)}><AgentTile agent={refAgent} size={16} clawd /><span class="sr-only">{agentName(refAgent)}</span></span>{/if}
      {#if refId}
        <button class="meta pri trunc sref" title={refLabel} onclick={openRef}>{refLabel}</button>
      {:else if groupGoal}
        <span class="meta pri trunc" title={d.meta}>{groupGoal}</span>
      {:else if d.metaHref}
        <a class="meta pri trunc" href={d.metaHref} target="_blank" rel="noreferrer" onclick={(e) => e.stopPropagation()}>{d.meta}</a>
      {:else}
        <span class="meta trunc" class:pri={metaPrimary} class:code={d.metaIsCode}>{d.meta}</span>
      {/if}
    {/if}
    {#if tail}<span class="tail" class:danger={tail === 'Failed'}>{tail}</span>{/if}
    {#if ranges}<span class="rng trunc">{ranges}</span>{/if}
    {#if H}<span class="sr-only">running</span>{/if}
    {#if expandable}<span class="ic caret" class:open aria-hidden="true">{glyph('CaretRight')}</span>{/if}
  </div>
  {#if canAllow || allowed}
    <div class="deny-act">
      {#if allowed}
        <span class="deny-done">{allowed === 'always' ? t('已始终允许此操作') : t('已允许此操作一次')}</span>
      {:else}
        <button type="button" class="deny-btn" disabled={!!allowing} onclick={(e) => allowDenied('once', e)}>{t('允许一次')}</button>
        {#if canAlways}<button type="button" class="deny-btn" disabled={!!allowing} onclick={(e) => allowDenied('always', e)}>{t('始终允许')}</button>{/if}
        {#if allowErr}<span class="deny-err">{allowErr}</span>{/if}
      {/if}
    </div>
  {/if}
  {#if mounted}
    <div class="body sel-text" class:card={!inGroup} use:foldable={open}>
      {#each bodies as b, i (b.tool.id || i)}
        <div class="params" class:sep={i > 0}>
          {#each b.params as p (p.key)}
            <div class="param">
              <span class="key">{p.key}:</span>
              {#if p.chip}<code class="chip">{p.value}</code>
              {:else if p.code}<span class="code">{#if p.prefix}<span class="pfx">{p.prefix}</span>{/if}{p.value}</span>
              {:else}<span class="val">{p.value}</span>{/if}
            </div>
          {/each}
          <!-- 代码审查结论：一条一行（分级标签 · 文件:行 · 结论）；没有 severity 的（旧 CLI / 审查没要求分级）不画标签 -->
          {#each b.findings as f, fi (fi)}
            <div class="finding">
              {#if SEV[f.severity]}<span class="sev {f.severity}">{SEV[f.severity]()}</span>{/if}
              {#if f.file}<code class="chip">{f.file}{f.line ? ':' + f.line : ''}</code>{/if}
              <span class="val">{f.summary}</span>
            </div>
          {/each}
        </div>
      {/each}
      {#if summaryLine}<div class="params"><div class="param"><span class="val">{summaryLine}</span></div></div>{/if}
    </div>
  {/if}
  <!-- 插件工具回的结果卡片：不收在展开体里，直接摆在行下面（分组卡里由 ToolGroup 统一摆在组外） -->
  {#if !inGroup}
    {#each tools as tt, i (tt.id || i)}{#if tt.card}<ToolCard card={tt.card} />{/if}{/each}
  {/if}
</div>

<style>
  .wrap { display: flex; flex-direction: column; width: 100%; min-width: 0; margin: 4px 0; }
  .wrap.ingroup { margin: 0; }   /* 分组卡里由容器给 8px 10px */
  /* 文本行（官方 OF 形态 B）：gap 3px、r4、secondary 字色，hover 整体转 primary */
  .row {
    position: relative; display: flex; align-self: flex-start; max-width: 100%; min-width: 0; align-items: center; gap: 3px;
    padding: 0; text-align: left; border-radius: 4px; color: var(--serif); font-size: 14px; line-height: 20px;
    -webkit-tap-highlight-color: transparent; transition: color var(--mo-micro, 140ms);
  }
  .row.expandable { cursor: pointer; }
  @media (hover: hover) { .row.expandable:hover { color: var(--text); } }
  .trunc { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .nowrap { flex: none; white-space: nowrap; }
  .danger { color: var(--crit); }
  /* meta：文件路径 / 代码类恒 primary；其它跟随行色（secondary → hover primary） */
  .meta { color: inherit; }
  .meta.pri { color: var(--text); }
  .meta.code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }
  a.meta { text-decoration: none; }
  a.meta:hover { text-decoration: underline; text-underline-offset: 3px; }
  /* 会话引用：按钮去掉默认外观，和链接同一种悬停下划线 */
  .sref { font: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; text-align: left; min-width: 0; }
  @media (hover: hover) { .sref:hover { text-decoration: underline; text-underline-offset: 3px; } }
  .tail { flex: none; }
  /* 被自动模式拦下之后的两个文字按钮：跟在行下、与行同一缩进，字号小一档、次要字色，悬停转主色（不做成色块按钮） */
  .deny-act { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 14px; margin-top: 2px; font-size: 13px; line-height: 18px; }
  .deny-btn { font: inherit; padding: 2px 0; margin: 0; border: 0; background: none; color: var(--muted); cursor: pointer; text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 3px; transition: color var(--mo-micro, 140ms), text-decoration-color var(--mo-micro, 140ms); }
  @media (hover: hover) { .deny-btn:hover:not(:disabled) { color: var(--text); text-decoration-color: currentColor; } }
  .deny-btn:disabled { opacity: .5; cursor: default; }
  /* 触屏：点按区上下各撑开 8px，用负外边距抵掉，行距不变 */
  @media (pointer: coarse) { .deny-btn { padding: 10px 0; margin: -8px 0; } }
  .deny-done { color: var(--muted); }
  .deny-err { color: var(--crit); }
  /* 别家的会话：meta 前一枚连接器方块（同会话消息卡），和动词之间多空一点 */
  .ag { flex: none; display: inline-flex; line-height: 0; margin: 0 1px 0 2px; }
  .rng { color: inherit; }
  /* 展开箭头（官方 My customSize 14）：字体图标，可变字重 570 ≈ 14px 下的描边粗细 */
  .caret {
    flex: none; width: 1em; height: 1em; font-size: 14px; font-weight: 570;
    display: flex; align-items: center; justify-content: center; font-feature-settings: "liga" 0;
    transition: transform 200ms cubic-bezier(.165,.84,.44,1);
  }
  /* 同一枚 CaretRight，展开转 90° 朝下（不换字形——换字形是一帧跳） */
  .caret.open { transform: rotate(90deg); }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

  /* 展开体（官方 Xk 壳）：分组卡里只加 4px 上距；单独一行时自带描边小卡 */
  /* hidden 由 foldable 动作在运行时设，编译器看不见，得写 :global 免得被剪掉 */
  .body:global([hidden]) { display: none; }
  .body.card { margin-top: 6px; padding: 8px 10px; border-radius: 8px; box-shadow: 0 0 0 1px var(--divider); overflow: hidden; }
  .body:not(.card) { padding-top: 4px; }
  .params { display: flex; flex-direction: column; gap: 3px; min-width: 0; color: var(--serif); font-size: 13px; line-height: 18px; }
  .params.sep { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--divider); }
  .param { min-width: 0; overflow-wrap: anywhere; }
  /* 审查结论：标签 · 位置 · 结论 一行排开，放不下就折到下一行；条与条之间留一点空，读起来是一张清单 */
  .finding { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; min-width: 0; overflow-wrap: anywhere; padding: 2px 0; }
  .finding .val { flex: 1 1 12em; min-width: 0; color: var(--text); }
  /* 分级标签：中性描边小标（不用彩色）；important 墨色最重，nit 退到次要字色 */
  .sev { flex: none; padding: 0 5px; border-radius: 4px; font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: .2px; box-shadow: inset 0 0 0 1px var(--divider); color: var(--serif); }
  .sev.important { color: var(--text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 45%, transparent); }
  .sev.nit { color: var(--muted); font-weight: 500; }
  .key { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12.5px; opacity: .7; margin-right: 4px; }
  .chip { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12.5px; padding: 1px 5px; border-radius: 4px; background: var(--hover); color: var(--text); word-break: break-all; }
  .code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12.5px; line-height: 17px; white-space: pre-wrap; word-break: break-all; color: var(--text); }
  .pfx { user-select: none; color: var(--serif); }
  .val { white-space: pre-wrap; }
</style>
