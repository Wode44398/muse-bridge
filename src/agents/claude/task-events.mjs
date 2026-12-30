// SDK 的任务帧 → 前端任务卡的事件。

import { annotateWorkflowEfforts, resolveSubagentRuntime, clip, taskUsage, normTaskStatus, readWorkflowOutput } from '../../runtime/tool-summary.mjs';
import { saveRates } from '../../runtime/tok-rate.mjs';
import { hostTimer } from '../../runtime/host-timer.mjs';
import { cliAtLeast } from '../../runtime/claude-cli.mjs';

// 工作流里单停一个 agent：stop_task 认 workflow_progress 里的 agentId（CLI 2.1.333 起）。更早的 CLI 对认不出的 id
// 也回成功、却什么都不停，所以按版本决定给不给按钮（task_start 上带 agentStop）。
export const WF_AGENT_STOP_CLI = '2.1.333';
const RUN_ID_RE = /^[\w-]{1,80}$/;

// Workflow 工具的起飞结果（主线程 user 帧顶层 tool_use_result）：带 runId 与落盘脚本路径——「从断点继续」
// 要拿它们去调 Workflow(resumeFromRunId)。task_* 帧里只有任务自己的 run_id（每次运行都换），不是这个。
// 以 task_update 补到对应任务上（task_started 先于工具结果到，任务记录已在）。
export function emitWorkflowLaunch(send, msg) {
  const r = msg && msg.tool_use_result;
  if (!r || typeof r !== 'object' || r.status !== 'async_launched' || !r.taskId) return;
  if (r.taskType && r.taskType !== 'local_workflow') return;
  const runId = typeof r.runId === 'string' && RUN_ID_RE.test(r.runId) ? r.runId : '';
  if (!runId) return;
  const scriptPath = typeof r.scriptPath === 'string' ? clip(r.scriptPath, 1000) : '';
  send({ type: 'task_update', taskId: String(r.taskId), runId, ...(scriptPath ? { scriptPath } : {}), at: Date.now() });
}

// 工具行摘要 toolSummary / 露不露 toolShown：见 runtime/tool-summary.mjs（与历史重建共用，别在这里再抄一份）。

// SDK 任务生命周期帧 → 前端 Agent 卡 / 工作流卡的 SSE 事件（按 tool_use id 挂到对应工具行上，taskId 二级键）。
// 保证到的一对是 task_started + task_notification；task_progress（agentProgressSummaries 开着才有
// summary，~30s 一次）与 task_updated 是中途补充。
// 过滤：ambient / skip_transcript 的杂务任务（dream / 自动扫描之类）与 spawned_session 不进时间线。
// local_bash（后台 shell）/ mcp_task 照发——前端按 taskType 决定形态（shell 走轻量行）。
// task_progress 的 workflow_progress（d.ts 未声明、探针实测存在的完整快照）整数组原样透传：它是工作流卡
// 点阵 / Phases 面板的唯一数据源。task_notification 对 local_workflow 顺手读 .output（JSON，best-effort，
// ≤2MB）补最终 progress / result——完成通知本身没有逐 agent 数据。
// taskTypes：本轮 taskId → task_type（task_notification 帧不带类型，读 .output 前要知道是不是工作流）。
// guard（2026-09-05）：只放行【主线程自己发起】的任务。CLI 2.1.257 给每条前台 shell 都注册 local_bash 任务，
// 子 agent / 工作流里的 agent 跑的 shell 也往主流发 task_started（带 d.ts 没写的 owned_by_subagent:true、
// tool_use_id 是子 agent 自己的 tool_use）；以前照转，前端找不到工具行就合成一条永远 running 的幽灵
// 「Running a command」——一个 16 agent 的工作流能塞进几百条。判据两道：owned_by_subagent 明示的直接丢；
// task_started 的 tool_use_id 不是本轮主线程露出过的工具行也丢（记进 foreignTasks，后续同 taskId 的
// progress / updated / notification 一并丢）。没有 tool_use_id 的（resume 回来的后台 agent）同样不进时间线。
const AGENT_TASK_TYPES = new Set(['local_agent', 'remote_agent', 'in_process_teammate']);
// autoServed(name) → { model, effort }：auto:<档> 的 agent 补上 bridge 改写请求时的真实落点（工作流面板显示真实模型与档位）。
// wf = { dir(): <会话>/subagents | '', cache: Map, thirdParty: 本轮走自定义服务 }：点名模型的 agent（不是 auto:<档>）档位只在它自己的转录里，
// 运行中也读出来（按 agent 缓存，见 annotateWorkflowEfforts），不用等收轮后历史重建才显示。
export function emitTaskEvent(send, msg, taskTypes, guard, autoServed, wf, ctx = null) {
  const subDir = () => {
    try { return wf ? wf.dir() || '' : ''; } catch { return ''; /* 拿不到会话目录就只补 auto agent */ }
  };
  const final = msg.subtype === 'task_notification';   // 最后一帧：型号 / 档位还没读到的不等重读间隔
  const wfp = (p) => {
    const dir = subDir();
    return autoServed || dir ? annotateWorkflowEfforts(p, dir, autoServed, wf && wf.cache, { final }) : p;
  };
  const agentSpec = (id, tt) => {
    if (tt ? !AGENT_TASK_TYPES.has(tt) : (Array.isArray(msg.workflow_progress) || /^Dynamic workflow\b/.test(msg.summary || ''))) return null;
    const dir = subDir();
    if (!dir && !autoServed) return null;
    const info = resolveSubagentRuntime(dir, id, { autoServed, cache: wf && wf.cache, thirdParty: !!(wf && wf.thirdParty), final });
    if (!info.model && !info.effort && !info.servedModel) return null;
    return { ...(info.model ? { model: info.model } : {}), ...(info.effort ? { effort: info.effort } : {}), ...(info.servedModel ? { servedModel: info.servedModel } : {}) };
  };
  // 输出速度（runtime/tok-rate.mjs）：wf.rates 由 lifecycle 挂上；没挂（测试 / 旧调用方）就不算
  const rates = wf && wf.rates ? wf.rates : null;
  const wfRate = (id, p, at, done) => {
    if (!rates) return { progress: p, rate: null };
    try { return rates.workflow(id, p, at, { startedAt: wf.started ? wf.started.get(id) || 0 : 0, done }); } catch { return { progress: p, rate: null }; }
  };
  const agentRate = (id, at, final) => {
    if (!rates) return null;
    try { return rates.agent(id, at, final ? { force: true, final: true } : {}); } catch { return null; }
  };
  // 按 taskId 记一份；给了工具行 id 再按它记一份（历史重建里子 agent 的 taskId 可能回填不上，见 history-parse 收尾）
  const save = (sid, id, v, toolUseId) => {
    saveRates(sid, id, v);
    if (toolUseId && toolUseId !== id) saveRates(sid, toolUseId, v);
  };
  const persist = (id, at, toolUseId) => {
    if (!rates) return;
    try { const sid = wf.sid ? wf.sid() : ''; const v = rates.snapshot(id, at); if (sid && v) save(sid, id, v, toolUseId); } catch { /* 落不了盘就只在直播里有 */ }
  };
  // 完成后 2 秒再读一遍转录、封账、再落一次盘：最后几行转录常比完成通知晚到。读到了就补发一条 task_rate
  //（这一轮还在跑时前端就地更新；轮已结束前端会丢掉，刷新后从盘上读回）。走宿主计时器：演出实例里按演出时间到点
  const settleLater = (id, toolUseId) => {
    if (!rates) return;
    hostTimer.set(() => {
      try {
        const now = Date.now();
        const v = rates.close(id, now);
        if (!v) return;
        const sid = wf.sid ? wf.sid() : '';
        if (sid) save(sid, id, v, toolUseId);
        const rate = v.rate !== undefined && v.agents ? v.rate : { tps: v.tps, avg: v.avg, out: v.out, live: false };
        if (rate) send({ type: 'task_rate', taskId: id, toolUseId: toolUseId || null, rate, ...(v.agents ? { agents: v.agents } : {}), at: now });
      } catch { /* 读不到就算了 */ }
    }, 2000);
  };
  const taskId = msg.task_id;
  if (!taskId) return;
  if (msg.ambient || msg.skip_transcript) return;
  if (msg.task_type === 'spawned_session') return;
  if (guard) {
    if (msg.owned_by_subagent === true) { guard.foreignTasks.add(taskId); return; }
    if (msg.subtype === 'task_started') {
      const tuid = msg.tool_use_id || '';
      if (!tuid || !guard.mainTools.has(tuid)) { guard.foreignTasks.add(taskId); return; }
    } else if (guard.foreignTasks.has(taskId)) return;
  }
  const at = Date.now();
  if (msg.subtype === 'task_started') {
    if (taskTypes && msg.task_type) taskTypes.set(taskId, msg.task_type);
    if (wf && wf.started) wf.started.set(taskId, at);
    // 子 agent 的 assistant 帧只带 parent_tool_use_id（有时不带 agent_id）：记下工具行 → taskId，计速时按它找转录
    if (wf && wf.agentTasks && msg.tool_use_id && AGENT_TASK_TYPES.has(msg.task_type || '')) wf.agentTasks.set(msg.tool_use_id, taskId);
    send({
      type: 'task_start', taskId, toolUseId: msg.tool_use_id || null,
      taskType: msg.task_type || '', description: msg.description || '', subagentType: msg.subagent_type || '',
      workflowName: msg.workflow_name || '',
      prompt: clip(msg.prompt, 300),   // local_workflow 的 prompt 是整段脚本，只留前 300
      backgrounded: !!msg.is_backgrounded || msg.task_type === 'local_workflow',
      depth: Number(msg.spawn_depth) || 0,
      ...(msg.task_type === 'local_workflow' && cliAtLeast(WF_AGENT_STOP_CLI) ? { agentStop: true } : {}),
      ...agentSpec(taskId, msg.task_type || ''),
      at,
    });
  } else if (msg.subtype === 'task_progress') {
    const tt = msg.task_type || (taskTypes ? taskTypes.get(taskId) : '') || '';
    const wr = Array.isArray(msg.workflow_progress) ? wfRate(taskId, wfp(msg.workflow_progress), at, false) : null;
    const ar = !wr && AGENT_TASK_TYPES.has(tt) ? agentRate(taskId, at, false) : null;
    send({
      type: 'task_progress', taskId, toolUseId: msg.tool_use_id || null,
      description: msg.description || '', lastTool: msg.last_tool_name || '', summary: msg.summary || '',
      usage: taskUsage(msg.usage),
      ...(wr ? { progress: wr.progress } : {}),
      ...(wr && wr.rate ? { rate: wr.rate } : ar ? { rate: ar } : {}),
      ...agentSpec(taskId, tt),
      at,
    });
  } else if (msg.subtype === 'task_updated') {
    const p = msg.patch || {};
    send({
      type: 'task_update', taskId,
      ...(p.status ? { status: String(p.status) } : {}),
      ...(p.description ? { description: String(p.description) } : {}),
      ...(p.error ? { error: String(p.error) } : {}),
      at,
    });
  } else if (msg.subtype === 'task_notification') {
    // 恢复会话时替上一个进程收掉的遗留任务（reason:'unfinished_at_resume'）：本进程没发过它的 task_started，
    // 类型只在这一帧的 task_type 上（agent / 工作流才有，shell 与 Monitor 没有）
    const tt = (taskTypes ? taskTypes.get(taskId) : '') || (typeof msg.task_type === 'string' ? msg.task_type : '');
    // 后台 shell 的运行时长（duration_ms，0.3.334 起）：shell 没有 usage，折进同一个字段，任务行照常显示时长
    const shellMs = !msg.usage && typeof msg.duration_ms === 'number' && isFinite(msg.duration_ms) && msg.duration_ms > 0 ? msg.duration_ms : 0;
    const ev = {
      type: 'task_done', taskId, toolUseId: msg.tool_use_id || null,
      status: normTaskStatus(msg.status), summary: msg.summary || '',
      usage: shellMs ? { tokens: 0, toolUses: 0, ms: shellMs } : taskUsage(msg.usage), outputFile: msg.output_file || '',
      ...(msg.reason === 'unfinished_at_resume' || msg.reason === 'worker_restart' ? { reason: msg.reason } : {}),
      ...agentSpec(taskId, tt || ''),
      at,
    };
    if (tt === 'local_workflow' || (!tt && /^Dynamic workflow\b/.test(ev.summary))) {
      const o = readWorkflowOutput(msg.output_file, ctx);
      if (o) {
        if (o.progress) ev.progress = wfp(o.progress);
        if (o.result != null) ev.result = o.result;
      }
      // 收尾：每个 agent 的转录读到底、封账，聚合值按结束时刻定格；落盘给历史重建
      const wr = wfRate(taskId, ev.progress || [], at, true);
      if (ev.progress) ev.progress = wr.progress;
      if (wr.rate) ev.rate = wr.rate;
      persist(taskId, at, msg.tool_use_id);
      settleLater(taskId, msg.tool_use_id);
    } else if (AGENT_TASK_TYPES.has(tt)) {
      const ar = agentRate(taskId, at, false);
      if (ar) { ev.rate = { ...ar, live: false }; persist(taskId, at, msg.tool_use_id); }
      settleLater(taskId, msg.tool_use_id);
    }
    if (AGENT_TASK_TYPES.has(tt) && ev.summary && !ev.reason) {   // 遗留任务的 summary 是 CLI 的模板句，不是 agent 的回复
      // 子 agent：SDK 帧的 summary 就是它的最终回复（probe 实测 summary:"ok"）；历史重建从 <task-notification>
      // 拿到的是 summary='Agent "…" finished' + result='ok'——两边都把结论落在 result，刷新前后同一张卡不换文案。
      ev.result = clip(ev.summary, 600);
    }
    send(ev);
  }
}
