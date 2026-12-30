// 后台任务悬停与收轮：悬停清单、看门狗（悬停期的三道兜底 + 中间轮的出口）、用户主动结束等待。

import { beginGroupWait, checkGroupWait, groupWaitFrame, groupWaitTasks } from './group-wait.mjs';
import { emitDone } from './turn-ledger.mjs';
import { noteNetOutcome } from './net-interrupt.mjs';
import { familySegmentEnded } from '../../runtime/session-family.mjs';
import { pokeCollab } from '../../collab/step.mjs';   // 协作在跑表：后台任务数 / 悬停态变了（没有总线事件）说一声
import { resolveSubagentRuntime } from '../../runtime/tool-summary.mjs';
import { autoServed } from '../../runtime/model-ratings.mjs';

// ---- 后台任务悬停收轮（08-27 agent/workflow；09-15 起后台 shell 同治）--------
// SDK 'background_tasks_changed' 是存活后台任务的全量电平信号（replace 语义）。
// 出 result 时若还有【非 ambient】的后台任务在跑，本轮【悬停】：不发 done、不 break，
// 等 CLI 在任务完成时注入 task-notification 自动续轮（实验验证：输入流挂住时 CLI 会
// 续轮且 canUseTool 通道存活）；最终后台清零的那个 result 才定局。
// 09-15：local_bash 不再豁免。旧策略怕「常驻 dev server 把轮次钉死」而放后台 shell 走，
// 代价是模型「起个后台批处理 → end_turn → 等通知」必被腰斩（08-27 第三变种、09-15 维护者
// 报的批量中断都是它）。裸 SDK 探针实测（scratchpad/bg-probe.mjs）：release+break 后 ~8s
// CLI 就把后台 shell 杀掉（12 个 tick 只跑出 2 个）；悬停则跑满 12 个，并自动注入
// task-notification 唤醒模型汇报结果。常驻服务的代价改用【封顶】兜住，见 bgWatch。
const AGENTISH = new Set(['local_agent', 'remote_agent', 'in_process_teammate', 'local_workflow']);

const BG_EMPTY_GRACE_MS = 2 * 60_000;   // 任务表清零却没等来续轮：静默这么久就定局
// 12-15：任务表是被用户在任务面板逐条 ⏹ 停空的（不是自己跑完的）——CLI 多半不会为「被停掉」开续轮，
// 旧逻辑照样干等 2 分钟（每来一帧还重新计时），期间界面停在「Claude 正在继续汇报…」且没有任何出口，
// 用户看到的就是卡死。改成：停空后这么久内没有任何续轮迹象（init / 正文 / 工具帧）就直接定局。
const BG_USER_STOP_GRACE_MS = 10_000;

// 存活的非 ambient 后台任务（ambient = CLI 自己的杂务 watcher，SDK 明说不该进活动指示）。
export function liveBgTasks(run) {
  return run.bgTasks.filter((t) => t && t.task_id && !t.ambient && !run.cutShells.has(t.task_id));
}

// 悬停提示的载荷：电平信号只有 id/type/description，shell 的命令行只有 Stop hook 给得出；
// 子 agent 顺手补模型与 effort（复用 wfLive 缓存），让孤儿行（holdOrphans）与刷新接回的行也能立刻显示。
export function bgPayload(run, list) {
  let dir = '';
  try { dir = run.wfLive ? run.wfLive.dir() || '' : ''; } catch {}
  const cpOwner = run.plan && run.plan.cpOwner;
  const custom = run.plan && run.plan.custom;
  const resolveAuto = cpOwner ? (name) => autoServed(name, cpOwner, { official: !custom }) : null;
  return list.map((t) => {
    const info = run.bgInfo.get(t.task_id) || {};
    const isAgent = t.task_type === 'local_agent' || t.task_type === 'remote_agent' || t.task_type === 'in_process_teammate';
    let spec = null;
    if (isAgent && (dir || resolveAuto)) {
      try { spec = resolveSubagentRuntime(dir, t.task_id, { autoServed: resolveAuto, cache: run.wfLive && run.wfLive.cache, thirdParty: !!custom }); } catch {}
    }
    return {
      taskId: t.task_id,
      taskType: t.task_type || '',
      kind: info.type || '',                                   // shell / subagent / workflow / monitor
      description: t.description || info.description || '',
      command: info.command || '',
      status: info.status || 'running',
      ...(spec && spec.model ? { model: spec.model } : {}),
      ...(spec && spec.effort ? { effort: spec.effort } : {}),
      ...(spec && spec.servedModel ? { servedModel: spec.servedModel } : {}),
    };
  });
}

// 封顶时刻（前端提示「到点自动收尾」用）：只有【纯后台 shell】的悬停才会到点整轮收尾；
// 有 agent/workflow 的悬停到点只掐 shell、本轮继续（见 bgWatch），没有整轮硬期限 → 0。
export function bgDeadline(run, list) {
  return (run.holdStartedAt && list.length && !list.some((t) => AGENTISH.has(t.task_type)) ? run.holdStartedAt + run.BG_SHELL_HOLD_MS : 0);
}

// 悬停期的三道兜底（都以暂存 result 定局 + abort 收残局，reason 只进日志与 bg_release 事件）：
//  ① silence —— 悬停集合【全是 agent/workflow】却整整 15 分钟一条消息都没有：跑着的子 agent
//     开着 agentProgressSummaries，每 ~30s 该有 task_progress，全静音=CLI 侧已死/卡死。
//     后台 shell 没有这种心跳（一个跑 40 分钟的批处理本来就一声不吭），所以这条只对 agent 集合用。
//  ② drained —— 任务表已清零却没等来续轮（正常是几秒内 task_notification + 新 init）。
//  ③ timeout —— 后台 shell 逐条封顶：常驻 dev server 不许把这一轮钉死。
//     09-23 前是「含 shell 的悬停整体到点 → abort 整轮」：GARGANTUA 那轮一个卡死的 chrome 探测
//     满 60 分钟，把正在正常干活的 6-agent 工作流连同集成阶段一起腰斩。现在到点时若还有
//     agent/workflow 在跑，只 stopTask 超时的 shell（记进 cutShells、不再算存活），本轮继续悬停，
//     之后由 ①② 收尾；只剩 shell 时才按原样整轮定局。
const BG_HOLD_SILENCE_MS = 15 * 60_000;

function finalizeHold(run, reason) {
  const last = run.heldResult || run.interimResult;
  if (!last || run.doneEmitted) return;
  run.bgFinalized = true;
  run.gen.familyCut = true;   // 插进来还没读到的会话间消息，收尾时还回收件箱
  console.log(`[claude] bg-hold finalize (${reason}) — finalizing with last result, aborting leftovers`);
  run.send({ type: 'bg_release', reason });
  emitDone(run, last);
  try { run.abort.abort(); } catch {}
}

// 中间轮的出口：result 因名单（awaitingUser）里还有消息没轮到而被当成中间轮，之后 CLI 却再没开轮——
// 名单里有一条永远等不来销账（既不回执、也没报 started 的新情形）。没有这道兜底，这一轮会一直显示在跑，
// 之后的消息全被当插话送进去，空闲重启也被它挡住。判据从严：中间轮之后没有任何开轮迹象（见 isTurnFrame），
// 没有存活的后台任务，没有审批在等，静默满 INTERIM_STALE_MS。正常情况下等的那条在上一轮 result 之后
// 几毫秒内就开轮（实测），只有真卡住的会话会等满这两分钟。
const INTERIM_STALE_MS = 2 * 60_000;

// 定局用的是暂存的上一个 result，等的那条可能根本没人答：在对话流里落一行警示（要在 done 之前发，之后前端会丢），
// 别让用户只看到「已完成」。文案在前端 SysLine 经 tr() 翻译。
const INTERIM_STALE_LINE = '消息处理状态未确认\n一条已送达的消息未收到处理确认，本轮已自动结束。如未获回答，请重新发送。';

function checkInterim(run, now) {
  if (!run.interimResult || run.doneEmitted || run.bgFinalized) return;
  if (run.interimStirred || liveBgTasks(run).length || (run.permGate && run.permGate.pending())) return;
  if (now - run.lastMsgAt <= INTERIM_STALE_MS) return;
  const left = [...run.awaitingUser].map((u) => String(u).slice(0, 8));
  console.warn(`[claude] interim result left hanging — CLI idle ${Math.round((now - run.lastMsgAt) / 1000)}s, no turn came for ${left.length} handed-off message(s) [${left.join(',')}]; finalizing`);
  run.awaitingUser.clear();
  run.send({ type: 'sys_line', level: 'warning', tag: 'unconfirmed_message', text: INTERIM_STALE_LINE, toolUseId: '', uuid: '', at: now });
  finalizeHold(run, 'stale');
}

function bgTick(run) {
  if (!run.heldResult && run.interimResult) { checkInterim(run, Date.now()); return; }
  if (!run.heldResult || run.doneEmitted) return;
  const now = Date.now();
  const live = liveBgTasks(run);
  if (run.gen?.bgWait) checkGroupWait(run, live, now).catch(e => console.warn('[collab] 检查后台进度失败：', e.message));
  const shells = live.filter((t) => !AGENTISH.has(t.task_type));
  for (const t of shells) if (!run.shellSeenAt.has(t.task_id)) run.shellSeenAt.set(t.task_id, now);
  const agentOnly = live.length > 0 && !shells.length;
  // 有审批卡在等人（后台子 agent 要批）：等审批的 agent 本来就一声不吭，别按静默判死把它连同这一轮收掉
  const quiet = run.permGate && run.permGate.pending() ? 0 : now - run.lastMsgAt;
  if (userStopWait(run) === 0) finalizeHold(run, 'user_stop');
  // 挂起后又开了一段、正在作答：下面几条都是给「闲着干等」准备的，这时收轮会把正在写的回答掐断
  else if (run.heldBusy && quiet <= BG_HOLD_SILENCE_MS) return;
  else if (agentOnly && quiet > BG_HOLD_SILENCE_MS) finalizeHold(run, 'silence');
  else if (!live.length && quiet > BG_EMPTY_GRACE_MS) finalizeHold(run, 'drained');
  else if (shells.length) {
    const overdue = shells.filter((t) => now - run.shellSeenAt.get(t.task_id) > run.BG_SHELL_HOLD_MS);
    if (!overdue.length) return;
    if (shells.length === live.length) { finalizeHold(run, 'timeout'); return; }
    for (const t of overdue) {
      run.cutShells.add(t.task_id);
      console.log(`[claude] bg-hold shell cap — stopping ${t.task_id} (${t.description || t.task_type}), agents keep running`);
      Promise.resolve(run.gen.stopTask?.(t.task_id)).catch(() => {});
    }
    const rest = liveBgTasks(run);   // 停不掉也照样从挂起清单里摘掉
    run.send({ type: 'bg_hold', count: rest.length, tasks: bgPayload(run, rest), deadline: bgDeadline(run, rest) });
  }
}

// 每轮一个看门狗（closeTurn 停掉；停放的 CLI 被下一条消息接着用时 warmTake 重挂）。
export function armBgWatch(run) { const t = setInterval(() => bgTick(run), 15_000); if (t.unref) t.unref(); return t; }

// 用户主动「结束等待」（POST /api/stop {release:true}）：按正常定局收尾，而不是留一条「已中断」。
export function releaseHold(run) {
  if (!run.heldResult || run.doneEmitted) return false;
  finalizeHold(run, 'user');
  return true;
}

// 用户在任务面板停掉的任务（路由 /api/claude/task/stop 经 gen.stopTask(id, {byUser:true}) 记进来）。
export function noteUserStop(run, taskId) { if (taskId) run.stoppedByUser.add(String(taskId)); }

// 悬停期间的「续轮迹象」：除后台电平与任务通知之外的任何帧（新 init、流式正文、工具……）都算，
// 用户停空任务后的快速定局据此判断 CLI 是不是已经在写汇报——在写就不掐，交回原有兜底。
export function noteHoldStir(run, msg) {
  if (run.interimResult && !run.doneEmitted && isTurnFrame(msg)) run.interimStirred = true;
  if (!run.heldResult || run.doneEmitted || !msg) return;
  if (isAnswerFrame(msg)) run.heldBusy = true;
  groupWaitFrame(run, msg);
  if (msg.type === 'system' && (msg.subtype === 'background_tasks_changed' || (typeof msg.subtype === 'string' && msg.subtype.startsWith('task_')))) return;
  run.holdStirAt = Date.now();
}

// CLI 正在跑一轮的迹象（中间轮兜底用）。上一轮收尾时补发的 completed、后台电平、任务帧、系统提示行、
// 子 agent 的帧都不算：它们在主线程闲着时也会来，算进去兜底就永远不触发。
function isTurnFrame(msg) {
  if (!msg || msg.parent_tool_use_id) return false;
  if (msg.type === 'system') return msg.subtype === 'init' || msg.subtype === 'status' || msg.subtype === 'compact_boundary';
  if (msg.type === 'command_lifecycle') return msg.state === 'started';
  return msg.type === 'stream_event' || msg.type === 'assistant' || msg.type === 'user';
}

// 挂起之后又开了一段的迹象。比 isTurnFrame 严：status 帧在闲着时也会来（改权限模式就有一帧），不能算。
function isAnswerFrame(msg) {
  if (msg.type === 'system') return msg.subtype === 'init';
  return msg.type !== 'result' && isTurnFrame(msg);
}

// 停空后快速定局的判据（看门狗每 15 秒与停空时挂的一次性定时器共用）：任务表还是空的、停空之后没有续轮迹象、
// 没有审批卡在等人、静默已满 BG_USER_STOP_GRACE_MS。返回还要等多久（0 = 现在就该定局，-1 = 不走这条）。
function userStopWait(run) {
  if (!run.userDrainAt || !run.heldResult || run.doneEmitted || run.bgFinalized) return -1;
  if (run.awaitingUser.size) return -1;                           // 刚插进来一条会话间消息，马上要开一段
  if (run.heldBusy) return -1;                                    // 正在作答（可能卡在一个很久没新帧的工具上）
  if (liveBgTasks(run).length) return -1;                         // 又冒出新任务：回到常规悬停
  if (run.holdStirAt >= run.userDrainAt) return -1;   // 同一毫秒也算（偏向不掐）                // CLI 已经在续轮写汇报：不掐，交给常规兜底
  if (run.permGate && run.permGate.pending()) return -1;          // 有审批卡在等人
  return Math.max(0, BG_USER_STOP_GRACE_MS - (Date.now() - run.lastMsgAt));
}

function armUserStopGrace(run) {
  run.userDrainAt = Date.now();
  clearTimeout(run.userStopTimer);
  const check = (ms) => {
    run.userStopTimer = setTimeout(() => {
      run.userStopTimer = null;
      const wait = userStopWait(run);
      if (wait === 0) finalizeHold(run, 'user_stop');
      else if (wait > 0) check(wait + 50);
    }, ms);
    if (run.userStopTimer.unref) run.userStopTimer.unref();
  };
  check(BG_USER_STOP_GRACE_MS);
}

// 存活后台任务全量电平（replace 语义）——悬停收轮的判据，见声明处注释。
export function onBgTasksChanged(run, msg) {
  const before = new Set(liveBgTasks(run).map((t) => t.task_id));
  run.bgTasks = Array.isArray(msg.tasks) ? msg.tasks : [];
  for (const t of run.bgTasks) if (t && t.task_id && !t.ambient) run.bgEver.add(t.task_id);
  for (const t of run.bgTasks) if (t && t.task_id && t.task_type && !run.taskTypes.has(t.task_id)) run.taskTypes.set(t.task_id, t.task_type);
  pokeCollab(run.plan && run.plan.ctx && run.plan.ctx.key);
  // 悬停期任务表变了（一个跑完还剩两个之类）：把新的挂起清单推给前端，计数与面板跟着变。
  // 清零那一刻也发（count:0 = 后台任务已完成、正在等模型续轮）。
  if (run.heldResult && !run.doneEmitted) {
    const live = liveBgTasks(run);
    groupWaitTasks(run, live);
    run.send({ type: 'bg_hold', count: live.length, tasks: bgPayload(run, live), deadline: bgDeadline(run, live) });
    // 这一下清零、而且清掉的全是用户亲手停的：走快速定局（见 BG_USER_STOP_GRACE_MS）
    const gone = [...before].filter((id) => !live.some((t) => t.task_id === id));
    if (!live.length && gone.length && gone.every((id) => run.stoppedByUser.has(id))) armUserStopGrace(run);
  }
}

// 后台任务（进过电平的，不是前台 shell 顺带注册的 local_bash）完成：CLI 会把 <task-notification> 排进命令队列，
// 本轮还在跑就可能折进本轮、本轮已收就自己再开一轮。记一笔「欠一轮」，下一个 init 清掉（parking.mjs 停放时据此接住）。
// 子 agent 名下的任务（owned_by_subagent）通知进的是它自己的队列，不算。
export function noteTaskNotification(run, msg) {
  if (!msg || msg.subtype !== 'task_notification' || !msg.task_id || msg.ambient || msg.owned_by_subagent === true) return;
  if (run.bgEver.has(msg.task_id)) run.notifyOwed = true;
}

// 一段答完、后台任务还在跑：这一段处理过的会话间消息就此结案（发回执），收件箱里压着的趁这时送进来。
// more = 还有插进来的消息排着、马上开下一段：这一段的答复单独交给父会话，别被下一段盖掉。
export function segmentEnded(run, msg, more = false) {
  const { ctx, snap } = run.plan;
  if (snap || !run.gen.sessionId) return;
  try { familySegmentEnded(ctx, run.gen, { text: String(msg.result || ''), failed: !!msg.is_error, more }); }
  catch (e) { console.warn('[family] 一段收尾出错：', e && e.message); }
}

// 后台任务（子 agent / 工作流 / 后台 shell）还活着 → 本轮悬停：不发 done、不 break。
// CLI 会在任务完成时注入 task-notification 自动续轮，后续消息继续走本循环，
// 最终（后台清零的那个）result 才定局。gate 挂着输入流，权限通道保持存活。
// 接力来的用户消息还没答（这个 result 是 CLI 先跑的中间轮，比如后台任务完成通知）——接着读。
// queued_turn_count>0 同理：CLI 队列里还有用户消息，后面必有它们的轮与 result。
// 返回 true = 先不定局，循环接着读。
export function deferResult(run, msg) {
  if (run.awaitingUser.size || msg.queued_turn_count > 0) {
    run.interimResult = msg;
    run.interimStirred = false;
    // 之前挂起时存的那份更旧：之后要是意外收轮，以这一份定局
    if (run.heldResult) { run.heldResult = msg; run.heldBusy = false; }
    if (!noteNetOutcome(run, msg)) segmentEnded(run, msg, true);
    console.log(`[claude] interim result while ${run.awaitingUser.size || msg.queued_turn_count} handed-off message(s) wait their turn — reading on`);
    return true;
  }
  const holdFor = liveBgTasks(run);
  if (holdFor.length) {
    run.heldResult = msg;
    run.interimResult = null;
    run.heldBusy = false;
    // 这一段断在网络上、排好了自动续：不算答复过，不结案、不交阶段回报，等恢复后那一段接着答
    if (noteNetOutcome(run, msg)) run.gen.bgStageFor = msg;
    else segmentEnded(run, msg);
    beginGroupWait(run, holdFor);
    if (!run.holdStartedAt) run.holdStartedAt = Date.now();
    pokeCollab(run.plan && run.plan.ctx && run.plan.ctx.key);
    run.send({ type: 'bg_hold', count: holdFor.length, tasks: bgPayload(run, holdFor), deadline: bgDeadline(run, holdFor) });
    console.log(`[claude] result with ${holdFor.length} live background task(s) [${holdFor.map((t) => t.task_type).join(',')}] — holding the turn open`);
    return true;
  }
  return false;
}
