// 动态工作流的排程与快照（纯计算，不碰 I/O）：剧本里的 agent 表 → 每个 agent 的派出、开跑、首条回复、各条回复（心跳）、
// 卡住、重试、结束时刻，以及任意时刻 workflow_progress 里它那一条记录的样子。照真实 CLI（2.1.319 workflow-vm-runner）的行为：
//   · 脚本走到 agent() 才往列表里追加一条（index 按派出先后从 1 起）；先是 state:'start'，只带 queuedAt；
//   · 并发槽先派先得（FIFO）。拿到槽再发一条 'start'，补上 agentId / startedAt / attempt；dur 从拿到槽算起；
//     一个结束（done 或 error），排在最前的那个在同一刻接过槽；卡住与重试都在同一个槽里（重试循环在拿槽之内）；
//   · 第一条回复到了才变 'progress'（首字延迟 ttft，本机模型并发高时差别很大，按长尾分布错开）；
//   · 之后每条回复刷新一次 tokens（当前上下文大小，不是累计输出）/ toolCalls / lastProgressAt——各 agent 各自的节奏，
//     记录只在它自己的回复时刻变，不跟别人同一拍；
//   · 卡住被看门狗判停后重试：同一个 index、换新 agentId、attempt+1、lastAttemptReason:'stalled'，先回到 'start'；
//   · 结束 'done'（带 durationMs / resultPreview）或 'error'（带 error）；普通出错不重试——脚本要重来就是再调一次
//     agent()，即剧本里另一条 agent（after 指向失败的那条）。
// 时间单位毫秒，全部相对工作流开跑那一刻。先按剧本里的自然时长排（派出、ttft、卡住窗口都是自然时间），最后统一按 scale 缩放
// 到片子里的时长；回复之间的间隔是片子里的时间（压缩后的回复节奏要看得出是一条一条来的，不能跟着缩没了）。

const STALL_MS = 90_000;   // 前端判「卡住」的阈值（web/src/lib/taskModel.js STALL_MS）
const RETRY_GAP = 350;     // 重试：回到 'start' 后多久出第一条回复（片子里的时间）
const BEAT_MIN = 550, BEAT_SPAN = 1100;   // 相邻两条回复的间隔：550–1650ms（片子里的时间），每个 agent 每一拍各不相同

// 确定性的小抖动（0..1）：同一个 agent 每次一样
function jitter(seedStr, n) {
  let h = 2166136261;
  const s = seedStr + ':' + n;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
// 确定性的标准正态（Box–Muller）
function gauss(seedStr, n) {
  const u = Math.max(1e-6, jitter(seedStr, n * 2 + 101)), v = jitter(seedStr, n * 2 + 102);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
/** 首字延迟的缺省值（自然时间）：对数正态，中位数为时长的 8%，σ=0.8；不超过时长的一半。 */
export function defaultTtft(a) {
  const dur = Math.max(200, a.dur || 0);
  return Math.min(dur * 0.5, dur * 0.08 * Math.exp(0.8 * gauss(a.id, 1)));
}

/**
 * agents：编译后的 agent 表（id、dispatch、after、start、dur、ttft、stalls、fail、tokens、toolCalls、tps…）。
 * opts：{ concurrency（0 = 不设闸门）, total（目标总时长，给了就按它缩放） }。
 * 回 { plan: [{ …agent, index, dispatchAt, runAt, replyAt, endAt, stalls:[{s,e,retry}], beats:[…] }], end }，时刻都已缩放。
 */
export function scheduleAgents(agents, { concurrency = 0, total = 0 } = {}) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  for (const a of agents) for (const d of a.after || []) if (!byId.has(d)) throw new Error(`agent ${a.id} 的 after 指向不存在的 ${d}`);
  const ends = new Map();
  const plan = agents.map((a, i) => ({ ...a, order: i }));
  const done = new Set();
  const out = [];
  const pending = [...plan];
  let guard = 0;
  // 并发槽：每个在用槽的释放时刻。按派出先后（FIFO）分配：排得最早的那个拿最早空出来的槽
  const slots = [];
  const takeSlot = (at, dur) => {
    if (!concurrency) return at;
    slots.sort((x, y) => x - y);
    while (slots.length && slots[0] <= at) slots.shift();
    if (slots.length < concurrency) { slots.push(at + dur); return at; }
    const free = slots.shift();
    slots.push(free + dur);
    return free;
  };
  // 每一步都在「依赖已排完」的 agent 里取派出最早的那个：派出时刻因此单调不减，先派先得成立
  while (pending.length && guard++ < 1e6) {
    let best = null;
    for (const a of pending) {
      const deps = a.after || [];
      if (deps.some((d) => !done.has(d))) continue;
      const depEnd = deps.length ? Math.max(...deps.map((d) => ends.get(d))) + 30 : 0;
      const base = a.dispatch != null ? a.dispatch : (concurrency ? (a.start || 0) : 0);
      const at = Math.max(base, depEnd);
      if (!best || at < best.at || (at === best.at && a.order < best.a.order)) best = { a, at };
    }
    if (!best) throw new Error('工作流 agent 的 after 有环：' + pending.map((x) => x.id).join('、'));
    const { a, at } = best;
    pending.splice(pending.indexOf(a), 1);
    const dur = Math.max(200, a.dur || 0);
    const runAt = concurrency ? takeSlot(at, dur) : Math.max(at, a.start || 0);
    const endAt = runAt + dur;
    ends.set(a.id, endAt);
    done.add(a.id);
    const ttft = Math.max(0, Math.min(dur * 0.9, a.ttft != null ? a.ttft : defaultTtft(a)));
    out.push({ ...a, dispatchAt: at, runAt, endAt, ttftN: ttft });
  }
  out.sort((x, y) => x.dispatchAt - y.dispatchAt || x.order - y.order);
  out.forEach((a, i) => { a.index = i + 1; });
  const natural = Math.max(...out.map((a) => a.endAt));
  const k = total > 0 ? total / natural : 1;
  const sc = (v) => Math.round(v * k);
  for (const a of out) {
    a.dispatchAt = sc(a.dispatchAt); a.runAt = sc(a.runAt); a.endAt = Math.max(a.runAt + 1, sc(a.endAt));
    a.stalls = (a.stalls || []).map((st) => ({ s: a.runAt + sc(st.at), e: a.runAt + sc(st.at + st.dur), retry: !!st.retry }))
      .filter((st) => st.e > st.s && st.s < a.endAt).sort((x, y) => x.s - y.s);
    a.replyAt = Math.min(a.endAt, a.runAt + sc(a.ttftN));
    // 首条回复不晚于第一段卡住的开头（卡住之前总得先动过）
    if (a.stalls.length && a.replyAt > a.stalls[0].s) a.replyAt = a.stalls[0].s;
    a.beats = beatsOf(a);
  }
  return { plan: out, end: Math.max(...out.map((a) => a.endAt)) };
}

// 这个 agent 的各条回复时刻（片子里的时间）：首条回复起，间隔 550–1650ms 各不相同；卡住窗口里没有回复，
// 窗口结束后（重试的再等 RETRY_GAP）接着来
function beatsOf(a) {
  const beats = [];
  let x = a.replyAt, i = 0;
  while (x < a.endAt && i < 100_000) {
    const st = a.stalls.find((w) => x >= w.s && x < w.e);
    if (st) { x = st.e + (st.retry ? RETRY_GAP : 0); continue; }
    beats.push(x);
    x += BEAT_MIN + Math.round(BEAT_SPAN * jitter(a.id, ++i));
  }
  return beats;
}

/**
 * 一个 agent 在时刻 t 的记录（没派出回 null）。abs(t) = 绝对时间戳；agentIdOf(n) = 第 n 次尝试的 agentId。
 * 回 { rec, running（此刻在出字，不在卡住窗口里）, attempt }。
 */
export function agentRecord(a, t, { abs, agentIdOf, phaseIndexOf }) {
  if (t < a.dispatchAt) return null;
  const base = {
    type: 'workflow_agent', index: a.index, label: a.label,
    ...(a.phase ? { phaseIndex: phaseIndexOf(a.phase), phaseTitle: a.phase } : {}),
    ...(a.model ? { model: a.model } : {}),
    queuedAt: abs(a.dispatchAt),
    ...(a.prompt ? { promptPreview: a.prompt.length > 400 ? a.prompt.slice(0, 399) + '…' : a.prompt } : {}),
  };
  if (t < a.runAt) return { rec: { ...base, state: 'start', lastProgressAt: abs(a.dispatchAt) }, running: false, attempt: 0 };
  // 第几次尝试：每个带 retry 的卡住窗口结束算一次重来
  let attempt = 1, attemptAt = a.runAt;
  for (const st of a.stalls) if (st.retry && t >= st.e) { attempt++; attemptAt = st.e; }
  const rec = {
    ...base, agentId: agentIdOf(attempt), startedAt: abs(a.runAt), attempt,
    ...(attempt > 1 ? { lastAttemptReason: 'stalled' } : {}), promptFramed: true,
  };
  // 上下文大小与工具次数按「到这一条回复为止」的进度算（回复与回复之间不变），带一点确定性的起伏
  const progressAt = (tb) => {
    const k = a.beats.length ? Math.max(0, a.beats.findIndex((b) => b > tb) === -1 ? a.beats.length : a.beats.findIndex((b) => b > tb)) : 0;
    const frac = a.beats.length ? k / a.beats.length : 1;
    return {
      tokens: Math.round((a.tokens || 0) * (0.18 + 0.82 * frac) * (frac >= 1 ? 1 : 0.94 + 0.12 * jitter(a.id, k + 500))),
      toolCalls: Math.round((a.toolCalls || 0) * frac),
    };
  };
  if (t >= a.endAt) {
    const fail = a.fail != null;
    const fin = fail ? progressAt(a.endAt) : { tokens: a.tokens || 0, toolCalls: a.toolCalls || 0 };
    return {
      rec: { ...rec, state: fail ? 'error' : 'done', ...fin, durationMs: a.endAt - a.runAt, lastProgressAt: abs(a.endAt),
        ...(fail ? { error: String(a.fail || 'agent failed') } : {}),
        ...(!fail && a.result ? { resultPreview: a.result.length > 400 ? a.result.slice(0, 399) + '…' : a.result } : {}) },
      running: false, attempt,
    };
  }
  const stall = a.stalls.find((st) => t >= st.s && t < st.e);
  // 最近一条回复（这一次尝试之内的）
  let lastBeat = -1;
  for (const b of a.beats) { if (b > t) break; if (b >= attemptAt) lastBeat = b; }
  if (stall) {
    // 卡住：前端按「距上次心跳超过 90 秒」判黄。片子里时间是压缩的，等不了 90 秒——把上次心跳报成窗口开头再往前 90 秒
    return { rec: { ...rec, state: 'progress', ...progressAt(stall.s), lastProgressAt: abs(stall.s) - STALL_MS - 1000 }, running: false, attempt };
  }
  if (lastBeat < 0) {
    // 拿到槽了、这一次尝试的第一条回复还没到：仍是 'start'（前端画成空心格）
    return { rec: { ...rec, state: 'start', ...(attempt > 1 ? progressAt(attemptAt) : {}), lastProgressAt: abs(attemptAt) }, running: false, attempt };
  }
  return { rec: { ...rec, state: 'progress', ...progressAt(lastBeat), lastProgressAt: abs(lastBeat) }, running: true, attempt };
}

/** 一个 agent 的「事件时刻」（记录会变的那些）：派出、拿到槽、每条回复、卡住起止、结束。 */
export function agentMarks(a) {
  const m = [a.dispatchAt, a.runAt, a.endAt, ...a.beats];
  for (const st of a.stalls) m.push(st.s, st.e);
  return m.filter((x) => x >= a.dispatchAt && x <= a.endAt);
}

export { jitter };
