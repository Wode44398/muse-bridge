<script>
  // 右侧工作台「任务」视图 = 官方 /code 页 Tasks 侧栏（bH/kH，规格 workflow-panel.md §3.3）在 bridge
  // 里的形态：本会话的后台任务分 Running / Finished 两节（Finished 可折叠、可 Clear），每个任务按种类
  // 渲染——动态工作流 → 详细卡 WorkflowDetail（RD：Phases 树 → agent 表），Agent / 后台 shell → 通用
  // 任务行 TaskRow（hH）。点对话里的 Workflow 卡 / Agent 行进来时定位到那条（官方
  // openTasksPaneAtTask：scrollIntoView center），Agent 行还会直接压上它的子转录视图
  //（官方 pushPaneView('tasks', {kind:'subagent'}) 的对应物）；工作流详细卡里点某个 agent 同样压上
  // 那个 agent 的转录（磁盘 jsonl 轮询）。
  //
  // 数据源就是 chat.messages 里带 task 的工具行（单写者规则：只读，不改）——没有第二份任务表。
  // 快照页（/c/<token>）同样能用：只读数据 + 历史转录接口对访客 401 时面板显示 No activity。
  import { tick } from 'svelte';
  import { chat, bgHoldNow, releaseBgHold, send, queueSend } from '../../lib/chat.svelte.js';
  import { session, prefs } from '../../lib/state.svelte.js';
  import { supersededRuns } from '../../lib/taskActions.js';
  import { api } from '../../lib/api.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { dock, backToTaskList } from '../../lib/dock.svelte.js';
  import { toolTaskKind, toolTaskStatus, toolTaskTitle, taskNoun } from '../../lib/taskModel.js';
  import { iconSvg, glyph } from '../../lib/claudeIcons.js';
  import WorkflowDetail from '../claude/WorkflowDetail.svelte';
  import TaskRow from '../claude/TaskRow.svelte';
  import AgentTranscript from '../claude/AgentTranscript.svelte';
  import ClaudeLogo from '../ClaudeLogo.svelte';
  import ClaudeWorkingMark from '../ClaudeWorkingMark.svelte';
  import ClaudeSpriteMark from '../ClaudeSpriteMark.svelte';
  import { t } from '../../lib/i18n.js';
  import { pushBackLayer } from '../../lib/nav.js';

  let { wide = false } = $props();

  // 本会话全部任务型工具行（按出现顺序编号，排序稳定）
  const items = $derived.by(() => {
    const out = [];
    let i = 0;
    // 挂起清单里点名的任务就是还在跑：挂起接力后它们挂在前几轮的工具行上，刷新后历史重建会把
    //「上一轮留下的 running」收成 stopped（normSeg），以服务端这份电平为准纠回来。
    const holdIds = new Set((bgHoldNow()?.tasks || []).map((x) => x.taskId).filter(Boolean));
    // 同一个 tool_use id 只留一条，取后出现的那条（直播重建的，任务状态比历史那份全），排在原来的位置。
    // 正常不会重复；但这一轮中途插进过别的会话发来的消息时，重挂直播剪不掉历史尾部已有的这一轮，
    // 同一行就在历史气泡和直播气泡里各有一份。下面两个列表按 key 渲染，key 重复会让整个工作台渲染失败
    //（卡片出不来、工具开关也跟着没了）。
    const at = new Map();
    for (const m of chat.messages) {
      if (!m || m.role !== 'assistant') continue;
      for (const s of (m.segments || [])) {
        if (s.kind !== 'tools') continue;
        for (const tl of s.tools) {
          const kind = toolTaskKind(tl);
          if (!kind) continue;
          const task = tl.task;
          const status = toolTaskStatus(tl);
          const rec = { tool: tl, kind, status, running: status === 'running', holdActive: false, startedAt: (task && task.startedAt) || 0, endedAt: (task && task.endedAt) || 0, key: tl.id || ('i' + i), index: i };
          const dup = tl.id ? at.get(tl.id) : undefined;
          if (dup !== undefined) { rec.index = out[dup].index; out[dup] = rec; continue; }
          if (tl.id) at.set(tl.id, out.length);
          out.push(rec);
          i++;
        }
      }
    }
    // 同一 taskId 可能因 SendMessage 恢复出现多条历史/本轮工具行：只把最新那条按 bg_hold 电平标成 running，
    // 避免把之前已 Completed / Failed / Stopped 的旧调用一起拖进 Running 分组。
    if (holdIds.size) {
      const latestByTask = new Map();
      for (let k = 0; k < out.length; k++) {
        const tid = out[k].tool?.task?.taskId;
        if (tid && holdIds.has(tid)) latestByTask.set(tid, k);
      }
      for (const k of latestByTask.values()) {
        out[k].status = 'running';
        out[k].running = true;
        out[k].holdActive = true;
      }
    }
    return out;
  });
  // —— 本轮「挂起等后台任务」（服务端 bg_hold）——
  // 主模型已停笔，但后台任务还在跑，bridge 把输入流挂着不收轮（收轮=CLI 收尾=后台任务被杀）。
  // 横幅是这件事在 UI 上的唯一解释处：等几个、等多久、到点会怎样、怎么提前收。
  const hold = $derived(bgHoldNow());
  // 横幅标题按种类整句一键（英文要跟着数量变单复数，名词不能单拎出来拼）
  const HOLD_TITLE = {
    shell: (n) => t('等待 {n} 个后台命令完成', { n }),
    agent: (n) => t('等待 {n} 个子 agent 完成', { n }),
    workflow: (n) => t('等待 {n} 个工作流完成', { n }),
    monitor: (n) => t('等待 {n} 个监视任务结束', { n }),
    task: (n) => t('等待 {n} 个后台任务完成', { n }),
  };
  const holdKind = $derived.by(() => {
    const kinds = new Set((hold?.tasks || []).map((x) => taskNoun(x.taskType)));
    return kinds.size === 1 && HOLD_TITLE[[...kinds][0]] ? [...kinds][0] : 'task';
  });
  let nowTick = $state(Date.now());
  $effect(() => {
    if (!hold || !hold.deadline) return;
    const id = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) nowTick = Date.now(); }, 30_000);
    return () => clearInterval(id);
  });
  const holdLeft = $derived(hold && hold.deadline ? Math.max(0, Math.round((hold.deadline - nowTick) / 60_000)) : 0);
  let releasing = $state(false);
  function doRelease() { releasing = true; releaseBgHold(); }
  // 挂起退场就复位：否则同一个面板里下一次挂起，按钮一出来就是灰的「正在完成…」
  $effect(() => { if (!hold) releasing = false; });

  // —— 单条停止（官方任务卡右上角的 ⏹）——
  // 走这一轮活着的控制通道（服务端 query.stopTask）。通道只在【本轮还在作答，或正挂着等后台任务】时在，
  // 两样都不是就不给按钮——历史里的任务早随进程死了，给个按不动的钮是撒谎。
  // 停下来之后 CLI 会发 task_notification(stopped)，卡片自己收敛；任务清零本轮按正常路径定局。
  let stopping = $state([]);
  const canStop = $derived((!!hold || session.busy) && !!session.id);
  async function stopTask(taskId) {
    if (!taskId || stopping.includes(taskId)) return;
    stopping = [...stopping, taskId];
    try { await api.stopTask(session.id, taskId); }
    catch (e) {
      stopping = stopping.filter((k) => k !== taskId);
      showToast(e?.status === 409 ? t('本轮已结束，后台任务已随之停止') : t('停止失败，请重试'), 'err');
    }
  }
  // 单停工作流里的一个 agent（同一条控制通道，id 是 agentId）。停下后它在下一帧进度里变成「已停止」，其余 agent 照跑。
  let stoppingAgents = $state([]);
  async function stopAgent(agentId) {
    if (!agentId || stoppingAgents.includes(agentId)) return;
    stoppingAgents = [...stoppingAgents, agentId];
    try { await api.stopWorkflowAgent(session.id, agentId); }
    catch (e) {
      stoppingAgents = stoppingAgents.filter((k) => k !== agentId);
      const unsupported = e?.status === 409 && e?.body?.error === 'unsupported';
      showToast(unsupported ? t('当前版本的 Claude Code 不支持单独停止 agent') : e?.status === 409 ? t('本轮已结束，后台任务已随之停止') : t('停止失败，请重试'), 'err');
    }
  }

  // —— 从断点继续（Workflow 的 resumeFromRunId）——
  // SDK 没有续跑工作流的控制请求：以用户消息请 Claude 带上 runId 与原脚本重新调用 Workflow，已完成的 agent 取缓存。
  // 同一 runId 后来又跑过一次的（已经续跑过）不再给键；发出后到新运行出现之前键置灰。
  const superseded = $derived(supersededRuns(items.filter((x) => x.kind === 'workflow').map((x) => ({ key: x.key, runId: x.tool?.task?.runId || '' }))));
  let resumeSent = $state([]);
  function resumePrompt(task) {
    const name = task.name || task.workflowName || 'workflow';
    return task.scriptPath
      ? t('请从断点继续工作流「{name}」：调用 Workflow 工具，scriptPath 设为 {path}，resumeFromRunId 设为 {runId}。', { name, path: task.scriptPath, runId: task.runId })
      : t('请从断点继续工作流「{name}」：调用 Workflow 工具，沿用上次的脚本，resumeFromRunId 设为 {runId}。', { name, runId: task.runId });
  }
  async function resumeWorkflow(it) {
    const task = it.tool?.task;
    if (!task || !task.runId || resumeSent.includes(it.key)) return;
    const text = resumePrompt(task);
    // Claude 还在作答：排进「稍后发送」；挂起等后台任务或空闲：直接发（挂起时服务端接力进同一个进程）
    if (session.busy && !hold) {
      if (!(await queueSend(text, []))) { showToast(t('发送失败，请重试'), 'err'); return; }
    } else send(text, []);
    resumeSent = [...resumeSent, it.key];
  }
  const resumeFor = (it) => (session.id && !superseded.has(it.key) ? () => resumeWorkflow(it) : undefined);
  // 挂起清单里【没有对应工具行】的任务（上一条命遗留、resume 回来的孤儿后台任务）：
  // 也得摆出来，否则横幅说「等 2 个」而列表只有 1 条。工具行有的照旧走真实记录。
  const holdOrphans = $derived.by(() => {
    if (!hold || !hold.tasks) return [];
    const known = new Set(items.map((x) => x.tool?.task?.taskId).filter(Boolean));
    return hold.tasks.filter((x) => x.taskId && !known.has(x.taskId)).map((x) => ({
      key: 'hold:' + x.taskId,
      tool: {
        name: x.taskType === 'local_bash' ? 'Bash' : 'Task',
        status: 'running',
        input: null,
        task: { taskId: x.taskId, taskType: x.taskType, description: x.description || x.command || '', command: x.command || '', model: x.model || '', effort: x.effort || '', status: 'running', startedAt: 0, progress: [] },
      },
    }));
  });

  let clearedKeys = $state([]);
  const running = $derived(items.filter((x) => x.running).sort((a, b) => (a.startedAt - b.startedAt) || (a.index - b.index)));
  const finished = $derived(items.filter((x) => !x.running && !clearedKeys.includes(x.key)).sort((a, b) => (b.endedAt - a.endedAt) || (b.index - a.index)));
  let finishedOpen = $state(true);
  function clearFinished() { clearedKeys = [...clearedKeys, ...finished.map((x) => x.key)]; }

  // —— 定位（官方 openTasksPaneAtTask）：点了对话里的卡 → 那张卡滚到可见 + 描边一闪 ——
  let listEl = $state();
  const focusTool = $derived(dock.tasksFocus ? dock.tasksFocus.tool : null);
  // 点的那一行可能是被上面去重掉的那一份（同 id 的另一条留在列表里）：按对象找不到就按 id 找
  const focusKey = $derived.by(() => {
    if (!focusTool) return '';
    const it = items.find((x) => x.tool === focusTool) || (focusTool.id ? items.find((x) => x.tool.id === focusTool.id) : null);
    return it ? it.key : '';
  });
  let flashKey = $state('');
  // 同一次定位只滚一次：从转录视图返回时这个 effect 会因 tasksAgent 变化重跑，不能每次返回都再滚去那张卡
  let focusDoneSeq = 0;
  $effect(() => {
    const f = dock.tasksFocus;
    if (!f) return;
    const key = focusKey;
    if (!key) return;
    // 被 Clear 掉的任务又被点开 → 放回列表
    if (clearedKeys.includes(key)) clearedKeys = clearedKeys.filter((k) => k !== key);
    if (dock.tasksAgent) return;   // 压着转录视图时列表没挂，等回到列表再滚
    if (f.seq === focusDoneSeq) return;
    focusDoneSeq = f.seq;
    // 从列表里点进去再返回的：回到原来的位置（下面的恢复 effect 负责）；在转录里又从对话点了别的任务的，以新定位为准
    if (savedScroll && savedScroll.seq === f.seq) return;
    savedScroll = null;
    flashKey = key;
    tick().then(() => {
      if (!listEl) return;
      const el = listEl.querySelector(`[data-task-key="${CSS.escape(key)}"]`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const tid = setTimeout(() => { flashKey = ''; }, 1700);
    return () => clearTimeout(tid);
  });

  // —— 压上的子 agent 转录视图 ——
  const av = $derived(dock.tasksAgent);
  // 工作流 agent：点开时存下的是那一刻的 workflow_agent 记录，而 workflow_progress 每帧都整份换新对象——
  // 按 index 从工具行的最新快照里现取，转录视图的状态 / tokens / 当前工具 / 结果才会跟着走
  const avWf = $derived.by(() => {
    if (!av || !av.wf) return null;
    const list = (av.tool && av.tool.task && av.tool.task.progress) || [];
    return list.find((e) => e && e.type === 'workflow_agent' && e.index === av.wf.index) || av.wf;
  });
  const avTitle = $derived(av ? (avWf ? String(avWf.label || 'Agent') : toolTaskTitle(av.tool)) : '');
  // 压上转录视图时任务列表整块卸载，返回时重新挂载会从顶部开始：点进去之前记下滚动位置，回来原样放回
  let savedScroll = null;
  function openAgent(tool, wf) {
    savedScroll = listEl ? { y: listEl.scrollTop, seq: dock.tasksFocus ? dock.tasksFocus.seq : 0 } : null;
    dock.tasksAgent = { tool, wf, from: 'list' };
  }
  // 系统返回：从任务列表点进来的转录，退回列表。从对话里直接点开的那种（lib/dock/claude 的 openTaskDetail）不占这一层——
  // 人是从对话过来的，返回该回对话（收起工作区），不是先去一趟他没看过的列表
  $effect(() => { if (av?.from === 'list') return pushBackLayer(backToTaskList, { name: 'task-transcript' }); });
  $effect(() => {
    if (av || !listEl || !savedScroll) return;
    const el = listEl;
    const y = savedScroll.y;
    tick().then(() => {
      savedScroll = null;
      if (el.isConnected) el.scrollTop = y;
    });
  });
</script>

<div class="tp" data-stage="tasks.panel">
  {#if av}
    <div class="tp-subhead">
      <button type="button" class="tp-back" aria-label={t('返回任务列表')} onclick={backToTaskList}>
        <span class="ic" aria-hidden="true">{glyph('CaretRight')}</span>
      </button>
      <span class="tp-subtitle trunc" title={avTitle}>{avTitle}</span>
      <span class="tp-subkind">Agent</span>
    </div>
    {#key (av.wf ? av.tool.id + ':' + av.wf.index : av.tool)}
      <div class="tp-scroll tp-tr"><AgentTranscript tool={av.tool} agent={avWf} /></div>
    {/key}
  {:else}
    <div class="tp-scroll" bind:this={listEl}>
      {#if hold}
        <!-- 挂起横幅（bridge 特有，官方 Tasks 侧栏没有对应物）：官方那边一轮结束后 CLI 进程还在，
             后台任务自然活着；bridge 一轮=一次 query，收轮就等于杀进程，所以「等后台任务」是一个
             用户看得见的状态，必须解释清楚并给一个提前收尾的出口。 -->
        <div class="tp-hold" role="status" aria-live="polite">
          <!-- 状态记号用 Claude 自己的运行标记（跟设置「思考动画」走，同 AgentTranscript）：等任务时是待命态，
               任务清零、Claude 接着写汇报时是写作态 -->
          <span class="tp-hold-mark">{#if prefs.claudeMark === 'classic'}<ClaudeLogo anim={hold.count ? 'waiting' : 'thinking'} size={18} />{:else if prefs.claudeMark === 'sprite'}<ClaudeSpriteMark phase={hold.count ? 'pending' : 'working'} box={18} />{:else}<ClaudeWorkingMark standalone size={18} activity={hold.count ? 'default' : 'compose'} />{/if}</span>
          <div class="tp-hold-main">
            <span class="tp-hold-title">{hold.count ? HOLD_TITLE[holdKind](hold.count) : t('后台任务已完成')}</span>
            <p class="tp-hold-p">
              {hold.count
                ? t('回复已完成，后台任务完成后 Claude 将继续汇报。提前结束等待将同时停止这些任务。')
                : t('Claude 正在继续汇报…')}
            </p>
            <!-- 任务清零后也留出口（12-15）：任务被逐条 ⏹ 停空时 CLI 未必续轮，服务端虽会快速定局，
                 但这一段不能是一个没有任何操作的「正在继续汇报」 -->
            <div class="tp-hold-foot">
              <button type="button" class="tp-hold-btn" disabled={releasing} onclick={doRelease}>{releasing ? t('正在完成…') : hold.count ? t('结束等待') : t('结束本轮')}</button>
              {#if hold.count && holdLeft > 0}<span class="tp-hold-sub">{t('{n} 分钟后自动结束', { n: holdLeft })}</span>{/if}
            </div>
          </div>
        </div>
      {/if}
      {#if !items.length && !holdOrphans.length}
        <!-- 官方空态 aH：AgentsSimple 图标 + "Background work appears here" -->
        <div class="tp-empty">
          <span class="tp-empty-ic" aria-hidden="true">{@html iconSvg('AgentsSimple', 28)}</span>
          <p>Background work appears here</p>
        </div>
      {:else}
        {#if running.length || holdOrphans.length}
          <section class="tp-sec">
            <div class="tp-sech"><h3>Running</h3><span class="tp-n num">{running.length + holdOrphans.length}</span></div>
            <div class="tp-list">
              {#each holdOrphans as it (it.key)}
                <div class="tp-item" data-task-key={it.key}>
                  <TaskRow tool={it.tool} sessionId={session.id || ''} onStop={canStop ? () => stopTask(it.tool.task.taskId) : undefined} />
                </div>
              {/each}
              {#each running as it (it.key)}
                <div class="tp-item" data-task-key={it.key}>
                  {#if it.kind === 'workflow'}
                    <WorkflowDetail tool={it.tool} focused={flashKey === it.key} onAgent={(a) => openAgent(it.tool, a)}
                      onStop={canStop && it.tool.task?.taskId ? () => stopTask(it.tool.task.taskId) : undefined}
                      onStopAgent={canStop ? (a) => stopAgent(a.agentId) : undefined} {stoppingAgents} />
                  {:else}
                    <TaskRow tool={it.tool} focused={flashKey === it.key} sessionId={session.id || ''}
                      statusOverride={it.holdActive ? 'running' : undefined}
                      onTranscript={it.kind === 'agent' ? () => openAgent(it.tool, null) : undefined}
                      onStop={canStop && it.tool.task?.taskId ? () => stopTask(it.tool.task.taskId) : undefined} />
                  {/if}
                </div>
              {/each}
            </div>
          </section>
        {/if}
        {#if finished.length}
          <section class="tp-sec">
            <div class="tp-sech">
              <button type="button" class="tp-fold" aria-expanded={finishedOpen} onclick={() => (finishedOpen = !finishedOpen)}>
                <h3>Finished</h3><span class="tp-n num">{finished.length}</span>
                <span class="ic" aria-hidden="true">{glyph(finishedOpen ? 'CaretDown' : 'CaretRight')}</span>
              </button>
              <button type="button" class="tp-clear" onclick={clearFinished}>Clear</button>
            </div>
            {#if finishedOpen}
              <div class="tp-list">
                {#each finished as it (it.key)}
                  <div class="tp-item" data-task-key={it.key}>
                    {#if it.kind === 'workflow'}
                      <WorkflowDetail tool={it.tool} focused={flashKey === it.key} onAgent={(a) => openAgent(it.tool, a)}
                        onResume={resumeFor(it)} resumeSent={resumeSent.includes(it.key)} />
                    {:else}
                      <TaskRow tool={it.tool} focused={flashKey === it.key} sessionId={session.id || ''} onTranscript={it.kind === 'agent' ? () => openAgent(it.tool, null) : undefined} />
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </section>
        {:else if !running.length}
          <div class="tp-empty">
            <span class="tp-empty-ic" aria-hidden="true">{@html iconSvg('AgentsSimple', 28)}</span>
            <p>Background work appears here</p>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .tp { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .tp-scroll { flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; scrollbar-gutter: stable; padding: 6px 12px 24px; display: flex; flex-direction: column; gap: 16px; }
  .tp-tr { padding-top: 10px; }

  .tp-sec { display: flex; flex-direction: column; gap: 8px; }
  .tp-sech { display: flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 2px; }
  .tp-sech h3 { margin: 0; font-size: 12.5px; line-height: 16px; font-weight: 400; color: var(--muted); }
  .tp-n { font-size: 12.5px; line-height: 16px; color: var(--muted); }
  .tp-fold { display: flex; align-items: center; gap: 6px; border-radius: 4px; padding: 2px 4px; margin-left: -4px; color: var(--muted); }
  @media (hover: hover) { .tp-fold:hover h3, .tp-fold:hover .tp-n { color: var(--serif); } }
  .tp-clear { margin-left: auto; font-size: 12.5px; line-height: 16px; color: var(--muted); padding: 3px 8px; border-radius: 7px; }
  .tp-clear:active { background: var(--hover); }
  @media (hover: hover) { .tp-clear:hover { background: var(--hover); color: var(--text); } }
  .tp-list { display: flex; flex-direction: column; gap: 8px; }
  .tp-item { display: contents; }

  /* 挂起横幅：用官方 composer aux band 的语言（底 --hover、无描边无阴影、大圆角）——平铺的一块浅底，
     跟浮起来的任务卡（--card + 阴影描边）一眼区分开，不靠彩色边条。左列放运行标记、右列文字悬挂对齐。 */
  .tp-hold { display: grid; grid-template-columns: 20px minmax(0, 1fr); column-gap: 10px; align-items: start;
    padding: 12px 14px 12px 12px; border-radius: 12px; background: var(--hover); }
  .tp-hold-mark { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; }
  .tp-hold-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .tp-hold-title { font-size: 14px; line-height: 20px; color: var(--text); overflow-wrap: anywhere; }
  .tp-hold-p { margin: 0; font-size: 13px; line-height: 18px; color: var(--muted); overflow-wrap: anywhere; text-wrap: pretty; }
  .tp-hold-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin-top: 10px; }
  .tp-hold-sub { font-size: 12.5px; line-height: 16px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .tp-hold-btn { min-height: 28px; padding: 4px 12px; border-radius: 8px; font-size: 13px; line-height: 18px; color: var(--text); white-space: nowrap;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 16%, transparent); transition: background-color 60ms ease-out; }
  .tp-hold-btn:disabled { opacity: .5; cursor: default; }
  .tp-hold-btn:not(:disabled):active { background: var(--hover-strong); }
  @media (hover: hover) { .tp-hold-btn:not(:disabled):hover { background: var(--hover-strong); } }

  .ic { font-family: var(--icons); font-style: normal; font-feature-settings: "liga" 0; font-variation-settings: "opsz" 12, "wght" 620;
    font-size: 12px; line-height: 1; width: 12px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex: none; }

  /* 压上的转录视图头：返回 + 标题 + 种类词 */
  .tp-subhead { flex: none; display: flex; align-items: center; gap: 8px; padding: 4px 10px 6px 6px; border-bottom: 1px solid var(--divider); }
  .tp-back { width: 32px; height: 32px; border-radius: 8px; display: flex; align-items: center; justify-content: center; color: var(--serif); flex: none; }
  .tp-back .ic { transform: scaleX(-1); font-size: 16px; width: 16px; height: 16px; font-variation-settings: "opsz" 16, "wght" 533; }
  .tp-back:active { background: var(--hover); }
  @media (hover: hover) { .tp-back:hover { background: var(--hover); color: var(--text); } }
  .tp-subtitle { flex: 1; min-width: 0; font-size: 14px; color: var(--text); }
  .tp-subkind { flex: none; font-size: 12px; color: var(--muted); background: var(--hover); border-radius: 7px; padding: 2px 8px; }
  .trunc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .tp-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 40px 24px; text-align: center; color: var(--text); }
  .tp-empty p { margin: 0; font-size: 14px; line-height: 20px; max-width: 36ch; overflow-wrap: anywhere; }
  .tp-empty-ic { color: color-mix(in srgb, var(--text) 35%, transparent); display: flex; }
  .tp-empty-ic :global(svg) { width: 28px; height: 28px; }
  .num { font-variant-numeric: tabular-nums; }
</style>
