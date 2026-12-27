// 一轮可以多次 result → 后台续写 → result。每一段的答复各交一次、各提醒一次停滞（按 result 认，任务表变了重建等待时不重发）；
// 收尾凭据跟当前这次等待，不能跨接力复用。
import { randomUUID } from 'node:crypto';
import { pokeCollab } from '../../collab/step.mjs';
import { familyBackground, backgroundGroup } from '../../runtime/session-family/turn.mjs';

export const STALL_MS = 5 * 60_000;
const SAMPLE_MS = 60_000;
const fingerprint = (tasks) => tasks.map(t => t.task_id).sort().join('|');

function available(run, w) {
  return w && run.gen.bgWait === w && run.heldResult === w.result && !run.doneEmitted && !run.bgFinalized &&
    !run.turnClosed && !run.gen.done && !run.gen.userTouched && !run.userStopped && !run.abort?.signal.aborted &&
    !run.handoffSwitching && !run.awaitingUser?.size && !run.permGate?.pending();
}

function progress(run, w, now) {
  w.lastAt = Math.max(w.lastAt, now);
  if (w.stalled) {
    w.stalled = false;
    w.id = randomUUID();
    pokeCollab(run.plan.ctx.key);
  }
}

function report(run, w, stalled, now = Date.now()) {
  const g = run.gen;
  const flag = stalled ? 'bgAlertFor' : 'bgStageFor';
  if (g[flag] === w.result || !available(run, w)) return;
  const status = stalled ? 'stalled' : 'background';
  const minutes = Math.floor((now - w.lastAt) / 60_000);
  const label = stalled ? `后台连续 ${minutes} 分钟未观察到新进展，静默不代表失败` : '已有阶段答复，仍在等待后台任务';
  const reply = String(w.result.result || '').trim();
  // 停滞提醒只说在等什么、等了多久：答复上一次已经交过，再贴一遍只是占对方的上下文
  const head = g.netArmed ? '' : reply.split('\n').find((x) => x.trim()) || '';   // 断在网络上的那段只有报错，不是答复
  const text = `${label}（${w.count} 项：${w.tasks}）。${stalled && head ? `\n它这一段的答复已经交过，开头是：${head.slice(0, 80)}` : ''}`;
  if (familyBackground(run.plan.ctx, g, { status, text, ...(stalled ? {} : { full: reply }), group: w.group, waitId: w.id })) g[flag] = w.result;
}

export function beginGroupWait(run, tasks) {
  const g = run.gen;
  if (!g || !run.heldResult || !tasks.length) return;
  try {
    const group = backgroundGroup(run.plan.ctx, g);
    if (!group) return;
    const now = Date.now();
    const w = g.bgWait = {
      group, since: now, lastAt: now, id: randomUUID(), result: run.heldResult, stalled: false,
      key: fingerprint(tasks), count: tasks.length, frames: new Map(), outputs: new Map(), nextSample: now,
      tasks: tasks.slice(0, 5).map(t => `${t.task_id} ${String(t.description || t.task_type || '').slice(0, 60)}`).join('、'),
    };
    // 调用方只持有本次等待号。复核到释放之间不能让出执行权，也不能回退到硬停前台轮。
    w.canRelease = () => run.gen === g && available(run, w) && !run.notifyOwed;
    report(run, w, false);
    pokeCollab(run.plan.ctx.key);
  } catch (e) { console.warn('[collab] 阶段回报失败：', e.message); }
}

export function groupWaitFrame(run, msg) {
  const w = run.gen?.bgWait;
  if (!w) return;
  if (msg.type === 'system' && msg.subtype === 'task_progress' && !msg.ambient && !msg.owned_by_subagent) {
    if (!w.key.split('|').includes(msg.task_id)) return;
    // 纯心跳的耗时数字一直增长，不能据此判定有进展。
    const u = msg.usage || {};
    const flow = Array.isArray(msg.workflow_progress) ? msg.workflow_progress.map(x => [x?.index, x?.state, x?.tokens, x?.toolUses]) : null;
    const fields = [u.total_tokens ?? u.tokens, u.tool_uses ?? u.toolUses, msg.last_tool_name, msg.summary, flow?.length ? flow : null];
    if (!fields.some(v => v != null && v !== '')) return;
    const sig = JSON.stringify(fields);
    if (sig !== w.frames.get(msg.task_id)) progress(run, w, Date.now());
    w.frames.set(msg.task_id, sig);
  } else if ((msg.type === 'system' && (msg.subtype === 'init' || (msg.subtype === 'task_notification' && !msg.ambient && !msg.owned_by_subagent && run.bgEver.has(msg.task_id)))) ||
      (!msg.parent_tool_use_id && ['assistant', 'user', 'stream_event'].includes(msg.type))) {
    // CLI 已进入下一段处理；旧 heldResult 暂时还在，不能再据它结束等待。
    run.gen.bgWait = null;
    pokeCollab(run.plan.ctx.key);
  }
}

export function groupWaitTasks(run, tasks) {
  const w = run.gen?.bgWait;
  if (!w || fingerprint(tasks) === w.key) return;
  run.gen.bgWait = null;
  if (tasks.length && !run.notifyOwed) beginGroupWait(run, tasks);
}

// 复用任务面板的有界读取，只比较字节数和末段，不把命令输出交给规划者。控制通道失败不视为任务失败。
export async function checkGroupWait(run, tasks, now = Date.now()) {
  const g = run.gen, w = g?.bgWait;
  if (!w || w.sampling) return;
  if (w.key !== fingerprint(tasks)) return groupWaitTasks(run, tasks);
  if (!available(run, w)) { progress(run, w, now); return; }
  report(run, w, false);
  if (now < w.nextSample) return;
  w.nextSample = now + SAMPLE_MS;
  w.sampling = true;
  try {
    for (const t of tasks) {
      if (t.task_type !== 'local_bash' || !g.taskOutput) continue;
      let r;
      try { r = await g.taskOutput(t.task_id); } catch { continue; }
      if (!available(run, w)) return;
      if (!r || typeof r.output !== 'string' || (r.task_id && r.task_id !== t.task_id)) continue;
      const sig = `${r.total_bytes ?? r.output.length}:${r.output.slice(-128)}`;
      if (w.outputs.has(t.task_id) && w.outputs.get(t.task_id) !== sig) progress(run, w, now);
      w.outputs.set(t.task_id, sig);
    }
    if (available(run, w) && !w.stalled && now - w.lastAt >= STALL_MS) {
      w.stalled = true;
      pokeCollab(run.plan.ctx.key);
      report(run, w, true, now);
    }
  } finally { w.sampling = false; }
}
