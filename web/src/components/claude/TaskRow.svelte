<script>
  // 官方 /code 页 Tasks 侧栏的通用任务行 hH（agent-tool-card.md §7，c360a9e1c 27191-27363）——Agent /
  // 后台 shell / 其它任务在「任务」视图里的形态：标题（running 流光，可点展开）+ 元信息两行
  //（种类 · 状态 · 时长 / 模型 · tokens · tool uses · 最近工具 · View transcript）+ 展开区
  //（prompt / 输出摘要 / 错误）。工作流走 WorkflowDetail（详细卡），不走这条。
  import { toolTaskStatus, toolTaskTitle, toolTaskKind, taskNoun } from '../../lib/taskModel.js';
  import { fmtCompact, fmtDurPanel } from '../../lib/toolVerbs.js';
  import { stageTimeScale, stageTickMs } from '../../lib/stage.js';
  import { cp, isCustomModel, ensureCustomModels, agentModelParts, agentModelTip, agentEffortName } from '../../lib/claudeProviders.svelte.js';
  import { glyph } from '../../lib/claudeIcons.js';
  import { t, tr } from '../../lib/i18n.js';
  import { prefs } from '../../lib/state.svelte.js';
  import { agentTps } from '../../lib/tokRate.js';
  import TokRate from './TokRate.svelte';
  import ModelName from './ModelName.svelte';
  import { tick } from 'svelte';
  import { api } from '../../lib/api.js';
  import { hasTaskOutput, isLeftover, outputPollMode } from '../../lib/taskActions.js';

  // sessionId：给了才读后台 shell / Monitor 的输出末尾（展开时）；只读场景不给
  let { tool, focused = false, statusOverride = undefined, onTranscript = undefined, onStop = undefined, sessionId = '' } = $props();
  // 时长显示倍数：演出台把拟真的自然时长压进片子时会给（lib/stage.js），平时是 1
  const ts = $derived(stageTimeScale(tool && tool.id));

  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const STATUS_WORD = { running: 'Running', completed: 'Completed', failed: 'Failed', stopped: 'Stopped' };
  const task = $derived(tool.task || null);
  const kind = $derived(toolTaskKind(tool));
  const status = $derived(statusOverride || toolTaskStatus(tool));
  const running = $derived(status === 'running');
  const title = $derived(toolTaskTitle(tool));
  // 种类词（官方 Agent / Remote agent / Bash / Monitor / Task）
  const noun = $derived.by(() => {
    const tt = task ? task.taskType : '';
    if (kind === 'agent') return tt === 'remote_agent' ? 'Remote agent' : 'Agent';
    const n = taskNoun(tt);
    return n === 'shell' ? 'Bash' : cap(n);
  });

  let now = $state(Date.now());
  $effect(() => {
    if (!running) return;
    now = Date.now();
    const id = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) now = Date.now(); }, stageTickMs(1000, ts));
    return () => clearInterval(id);
  });
  // 恢复会话时替上一个进程收掉的遗留任务：起止时刻跨了进程停机的那段，时长没有意义，不显示
  const leftover = $derived(isLeftover(task));
  const timeText = $derived.by(() => {
    if (leftover) return '';
    if (running) return task && task.startedAt ? fmtDurPanel(Math.max(0, now - task.startedAt) * ts) : '';
    const ms = (task && task.usage && task.usage.ms) || (task && task.endedAt && task.startedAt ? task.endedAt - task.startedAt : 0) || tool.ms || 0;
    return ms > 0 ? fmtDurPanel(ms * ts) : '';
  });
  $effect(() => { if (!cp.modelsReady && task && (isCustomModel(task.model) || isCustomModel(task.servedModel))) ensureCustomModels(); });
  const rawModel = $derived(task && task.model && !/^(?:default|inherit)$/i.test(String(task.model).trim()) ? String(task.model).trim() : '');
  const served = $derived((task && task.servedModel) || '');
  const model = $derived(agentModelParts(rawModel, served));
  // 失败、又没有任何回答：名字只表示点名的是它
  const unserved = $derived(status === 'failed' && !served && !(task && task.usage && task.usage.tokens));
  const effortText = $derived(task && task.effort ? agentEffortName(task.effort) : '');
  const modelTitle = $derived([agentModelTip(rawModel, served, { failed: unserved }), effortText].filter(Boolean).join(' · '));
  const tokens = $derived(task && task.usage ? task.usage.tokens : 0);
  const toolUses = $derived(task ? (task.usage ? task.usage.toolUses : task.toolCount) : 0);
  // 运行速度（设置里开）：子 agent 的平均输出速度，排在 tokens 后面（同一行的「量」与「快慢」挨着）
  const rateV = $derived(prefs.tokRate && kind === 'agent' && task ? agentTps(task.rate) : 0);
  const lastTool = $derived(running && task ? (task.lastTool || task.latestToolName || '') : '');
  const prompt = $derived(task ? String(task.prompt || '') : '');
  // 后台 shell 的命令行（服务端 Stop hook 的 background_tasks[].command 合并进来的）——
  // description 常常只是一句概括，真正要看的是「到底在后台跑什么」。与描述重复时不再重复摆。
  const command = $derived.by(() => {
    const c = String((task && task.command) || (tool.input && tool.input.command) || '');
    return c && c !== title ? c : '';
  });
  const output = $derived.by(() => {
    if (!task) return '';
    if (status === 'failed' && task.error) return tr(task.error);
    return String(task.result || task.summary || '');
  });
  // —— 输出末尾（后台 shell / Monitor）——
  // 展开时才读：运行中每 2 秒拉一次（页面隐藏时跳过），结束后再拉一次（CLI 在末尾补退出码），收起即停。
  // 服务端先走这一轮的控制通道，不在就读任务的输出文件；两样都拿不到（404）就不显示输出区。
  let open = $state(false);
  const outputOn = $derived(!!sessionId && hasTaskOutput(task));
  let tail = $state(null);          // { output, totalBytes, truncated }
  let tailGone = $state(false);
  let fetchedAfterEnd = false;
  let tailEl = $state();
  async function pullTail() {
    if (!outputOn || tailGone) return;
    try {
      const r = await api.taskOutput(sessionId, task.taskId);
      if (r && typeof r.output === 'string') {
        // 停在底部（第一次展开、或用户本来就在底部）；用户往上翻了就不拽回去
        const stick = !tailEl || tailEl.scrollHeight - tailEl.scrollTop - tailEl.clientHeight < 24;
        tail = r;
        if (stick) tick().then(() => { if (tailEl) tailEl.scrollTop = tailEl.scrollHeight; });
      }
    } catch (e) {
      // 拿不到（404）或无权读（401）：不再显示输出区；网络抖动等其它失败保留上一次的内容，下一拍再试
      if (e && (e.status === 404 || e.status === 401 || e.status === 403 || e.status === 400)) tailGone = true;
    }
  }
  // 输出框每次出现（首次拿到内容、收起后再展开）都从底部看起
  function toBottom(node) { node.scrollTop = node.scrollHeight; }
  $effect(() => {
    const mode = outputPollMode({ open, running, fetchedAfterEnd });
    if (!outputOn || tailGone || mode === 'idle') return;
    if (mode === 'once') { fetchedAfterEnd = true; pullTail(); return; }
    fetchedAfterEnd = false;
    pullTail();
    const id = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) pullTail(); }, 2000);
    return () => clearInterval(id);
  });
  const tailKb = $derived(tail ? Math.max(1, Math.round(tail.totalBytes / 1024)) : 0);
  // 有输出末尾可看时，CLI 的模板摘要（「Background command … completed」）不再重复摆
  const showTail = $derived(outputOn && !tailGone && !!tail);
  const expandable = $derived(!!(prompt || output || command || (outputOn && !tailGone)));
  function toggle() { if (expandable) open = !open; }
</script>

<div class="tk" class:focused class:open>
  <div class="tk-top">
    <button type="button" class="tk-title-btn" aria-expanded={expandable ? open : undefined} aria-label={`Background task: ${title}`} onclick={toggle}>
      <span class="tk-title" class:shine={running} class:dim={!running}>{title}</span>
      {#if expandable}<span class="ic caret" aria-hidden="true">{glyph(open ? 'CaretDown' : 'CaretRight')}</span>{/if}
    </button>
    <!-- 单条停止（官方 Background tasks 卡右上角的 ⏹）：只有还在跑、且这一轮的控制通道还活着
         （父组件给了 onStop）才摆。停不成功由父组件出提示，不在这里吞。 -->
    {#if running && onStop}
      <button type="button" class="tk-stop" aria-label={t('停止：{title}', { title })} title={t('停止此任务')} onclick={onStop}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="7.5" y="7.5" width="9" height="9" rx="1.6"/></svg>
      </button>
    {/if}
  </div>
  <div class="tk-meta">
    <span class="tk-row">
      <span class:t7={running}>{noun}</span>
      {#if !running}<span class:crit={status === 'failed'}>{STATUS_WORD[status] || cap(status)}</span>{/if}
      {#if leftover}<span title={t('恢复会话时，上次运行未完成的任务已结束')}>{t('上次运行遗留')}</span>{/if}
      {#if timeText}<span class="num">{timeText}</span>{/if}
    </span>
    {#if model.name || effortText || tokens || rateV || toolUses || lastTool || (kind === 'agent' && onTranscript)}
      <span class="tk-row">
        {#if model.name || effortText}<span class="tk-model" title={modelTitle}>{#if model.name}<span class="t7"><ModelName {...model} dim={unserved} wrap /></span>{/if}{#if model.name && effortText}<span class="tk-sep" aria-hidden="true">&nbsp;·&nbsp;</span>{/if}{#if effortText}<span class="tk-eff">{effortText}</span>{/if}</span>{/if}
        {#if tokens}<span><b class:t7={running}>{fmtCompact(tokens)}</b> tokens</span>{/if}
        {#if rateV}<span class="tk-rate" title={t('平均输出速度（含首个 token 等待时间）')}><TokRate value={rateV} tone={running ? 'live' : 'plain'} /></span>{/if}
        {#if toolUses}<span><b class:t7={running}>{toolUses}</b> {toolUses === 1 ? 'tool use' : 'tool uses'}</span>{/if}
        {#if lastTool}<span class="trunc">{lastTool}</span>{/if}
        {#if kind === 'agent' && onTranscript}<button type="button" class="tk-link" aria-label={`View transcript for ${title}`} onclick={onTranscript}>View transcript</button>{/if}
      </span>
    {/if}
  </div>
  {#if open}
    <div class="tk-body">
      {#if command}<pre class="tk-pre sel-text">{command}</pre>{/if}
      {#if prompt}<pre class="tk-pre sel-text">{prompt}</pre>{/if}
      {#if showTail}
        <div class="tk-tail">
          <div class="tk-tail-h">
            <span>{t('输出')}</span>
            {#if tail.truncated}<span class="num">{t('末尾 8 KB · 共 {n} KB', { n: tailKb })}</span>{/if}
          </div>
          {#if tail.output}<pre class="tk-pre tk-tail-pre sel-text" bind:this={tailEl} use:toBottom>{tail.output}</pre>
          {:else}<div class="tk-note">{t('暂无输出')}</div>{/if}
        </div>
      {/if}
      {#if output && !(showTail && !task.error)}<div class="tk-out sel-text" class:crit={status === 'failed' && !!task.error}>{output}</div>
      {:else if running && !showTail && !(outputOn && !tailGone)}<div class="tk-note">No output yet</div>{/if}
    </div>
  {/if}
</div>

<style>
  .tk { display: flex; flex-direction: column; gap: 6px; border-radius: 10px; background: var(--card); padding: 10px 10px 8px; box-shadow: var(--card-shadow);
    --sh-edge: var(--serif); --sh-mid: var(--text); }
  :global(html[data-theme="light"]) .tk { --sh-edge: var(--text); --sh-mid: color-mix(in srgb, var(--text) 30%, white); }
  .tk.focused { animation: tkFocus 1.6s ease-out; }
  @keyframes tkFocus { 0%, 40% { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--text) 45%, transparent); } 100% { box-shadow: var(--card-shadow); } }
  @media (hover: hover) { .tk:hover { background: var(--hover-strong); } }

  .tk-top { display: flex; align-items: flex-start; gap: 8px; }
  /* 卡右端的图标钮统一 24×24 / 圆角 6（同横条的关闭钮）；外边距跟着收 1px，图标中心不挪 */
  .tk-stop { flex: none; width: 24px; height: 24px; margin: -2px -1px 0 0; border-radius: 6px; display: flex; align-items: center; justify-content: center;
    color: var(--muted); border: 1px solid var(--divider); transition: background-color .12s ease, color .12s ease; }
  .tk-stop svg { width: 16px; height: 16px; }
  .tk-stop:active { background: var(--hover-strong); color: var(--text); }
  @media (hover: hover) { .tk-stop:hover { background: var(--hover-strong); color: var(--text); } }
  .tk-title-btn { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 4px; text-align: left; }
  .tk-title { flex: 1; min-width: 0; font-size: 14px; line-height: 20px; color: var(--text); overflow-wrap: anywhere; }
  .tk-title.dim { color: var(--serif); }
  .ic { font-family: var(--icons); font-style: normal; font-feature-settings: "liga" 0; font-variation-settings: "opsz" 12, "wght" 620;
    font-size: 12px; line-height: 1; width: 12px; height: 20px; display: inline-flex; align-items: center; justify-content: center; flex: none; color: var(--muted); }
  .tk-meta { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 16px; color: var(--muted); overflow-wrap: anywhere; padding-bottom: 2px; }
  .tk-row { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; row-gap: 3px; min-width: 0; }
  .tk-row b { font-weight: 400; }
  .tk-rate { display: inline-flex; --tkr-hi: var(--serif); }
  .tk-model { max-width: 100%; overflow-wrap: anywhere; }
  .tk-sep, .tk-eff { color: var(--muted); }
  .tk-eff { white-space: nowrap; }
  .trunc { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tk-link { color: var(--coral); font-size: 12.5px; line-height: 16px; padding: 0; border-radius: 3px; }
  @media (hover: hover) { .tk-link:hover { text-decoration: underline; text-underline-offset: 1px; } }
  .tk-body { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 6px; user-select: text; }
  .tk-pre { background: var(--userbubble); border: 1px solid var(--divider); border-radius: 8px; padding: 8px 10px; margin: 0;
    font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow: auto; color: var(--text); }
  .tk-out { font-size: 13px; line-height: 18px; color: var(--serif); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; }
  .tk-note { font-size: 13px; line-height: 18px; color: var(--muted); }
  .tk-tail { display: flex; flex-direction: column; gap: 4px; }
  .tk-tail-h { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 12px; line-height: 16px; color: var(--muted); }
  /* 命令输出：等宽、保留空白；比命令框高一些，新内容到时停在底部（用户往上翻了就不拽回去） */
  .tk-tail-pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12px; line-height: 1.45; max-height: 240px; overflow-wrap: anywhere; }

  .shine { color: var(--text); background-image: linear-gradient(120deg, var(--sh-edge) 25%, var(--sh-mid) 50%, var(--sh-edge) 75%);
    background-size: 200% 100%; background-position: 150% 0; -webkit-background-clip: text; background-clip: text;
    -webkit-text-fill-color: transparent; animation: tkShine 3s infinite; }
  /* 同 ToolGroup .cl-shine：background-position 动画进不了合成线程，单独成层后每帧只重画这几个字、不拖整条对话的滚动层。
     只在触屏上开（安卓本来就是灰度抗锯齿，成层不改字形；桌面成层可能把 LCD 抗锯齿换成灰度，字会细一点）。标题是 flex 项，已块级化 */
  @media (pointer: coarse) { .shine { will-change: transform; } }
  @keyframes tkShine { 0%, 22% { background-position: 150% 0; animation-timing-function: cubic-bezier(.5,.05,.45,.95); } 76%, 100% { background-position: -50% 0; } }
  @media (prefers-reduced-motion: reduce) { .shine { animation: none; background-position: 50% 0; } .tk.focused { animation: none; } }
  .t7 { color: var(--serif); }
  .crit { color: var(--crit); }
  .num { font-variant-numeric: tabular-nums; }
</style>
