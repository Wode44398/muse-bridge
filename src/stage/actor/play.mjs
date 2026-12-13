// 演一轮：按剧本的块逐个吐 SDK 消息（流式增量按演出时钟定时），同时把 CLI 会落盘的记录写进 transcript。
// 审批卡、提问卡走宿主真的 canUseTool（卡片、作答、台账都是真代码）；工具本身不执行，结果用剧本里写的。

import { sliceText } from './sdk.mjs';
import { stageT } from '../clock.mjs';
import { toolUseId, messageId, requestId, taskId as mkTaskId, agentId as mkAgentId, runId as mkRunId } from '../ids.mjs';
import { scheduleAgents, agentRecord, agentMarks, jitter } from './workflow-sim.mjs';
import { makeRateModel } from './workflow-rate.mjs';

const DEFAULT_GAP = { text: 250, think: 150, tool: null, ask: 300, workflow: 300, agent: 300, wait: 0, cue: 0 };
const TOOL_DUR = 1200;
const DENY_TEXT = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

const usageFor = (outChars) => ({ input_tokens: 6, output_tokens: Math.max(1, Math.round(outChars / 2)), cache_read_input_tokens: 31000, cache_creation_input_tokens: 400 });

/**
 * p = { io, act, f, w, director, scene, session, turn, model, cwd, permMode }
 * 生成器：yield SDK 消息。p.t 是演出时间游标（毫秒）。
 */
export async function* playTurn(p) {
  const { turn, director } = p;
  p.t = stageT();
  p.started = p.t;
  p.lastText = '';
  p.outChars = 0;
  p.n = 0;
  yield* playBlocks(p, turn.blocks);
  // 这一轮进行中宿主送来了消息（别的会话的消息、子会话的回报），而剧本里这个会话的下一轮正好是宿主替它开的（send: auto）：
  // 真 CLI 会在这一轮里读到它、接着往下干，不另起一轮——照做：报一下「读到了」，落一条插话记录，把下一轮的块接着演
  while (p.inbox && p.inbox.size() && director.peekNext(p.session) && director.peekNext(p.session).send === 'auto') {
    const m = p.inbox.take();
    const text = userTextOf(m);
    const hit = director.match(text, p.session);
    if (!hit) break;
    yield { type: 'command_lifecycle', command_uuid: m.uuid, state: 'started', session_id: p.session.sid };
    p.w.steer(text, m.uuid);
    yield* playBlocks(p, hit.turn.blocks);
    yield { type: 'command_lifecycle', command_uuid: m.uuid, state: 'completed', session_id: p.session.sid };
  }
  try { await p.io.hook('Stop', { session_id: p.session.sid }); } catch { /* 钩子失败不影响演出 */ }
  const ms = Math.max(1, stageT() - p.started);
  // 子会话这一轮停下：宿主会把「子会话停下了」的汇报送回父会话、替它开一轮
  if (p.session.parent) director.expectTurn(p.session.parent.session);
  p.act.idle('after-result');
  yield p.f.result({ text: p.lastText, model: p.model, usage: usageFor(p.outChars), ms, turns: p.n });
  p.act.busy();
}

const userTextOf = (m) => {
  const c = m && m.message ? m.message.content : '';
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '';
};

async function* playBlocks(p, blocks) {
  const { scene, director } = p;
  for (const b of blocks) {
    const gap = b.gap ?? (b.kind === 'tool' ? scene.pace.toolGap : DEFAULT_GAP[b.kind] ?? 250);
    p.t += gap;
    await p.act.sleep(p.t, 'gap ' + b.id);
    // 提示点：普通块开始即 passed；要等人的块（hold / 审批 / 提问）开始时是 waiting，等到了才 passed
    const waits = b.hold || b.kind === 'ask' || !!b.approve;
    if (b.cue && b.kind !== 'cue' && !waits) director.cue(b.cue, 'passed', b.id);
    if (b.hold) {
      await p.act.block(director.hold(b.cue || b.id, b.id), 'hold ' + (b.cue || b.id));
      if (!(b.kind === 'ask' || b.approve)) director.cue(b.cue || b.id, 'passed', b.id);
      p.t = Math.max(p.t, stageT());
    }
    switch (b.kind) {
      case 'text': yield* say(p, [{ type: 'text', text: b.text, cps: b.cps ?? scene.pace.cps, dur: b.dur }], 'end_turn', b.id); p.lastText = b.text; break;
      case 'think': yield* say(p, [{ type: 'thinking', text: b.text, cps: b.cps ?? scene.pace.thinkCps, dur: b.dur }], 'end_turn', b.id); break;
      case 'tool': yield* tool(p, b); break;
      case 'ask': yield* ask(p, b); break;
      case 'workflow': yield* workflow(p, b); break;
      case 'agent': yield* agent(p, b); break;
      case 'spawn': yield* spawn(p, b); break;
      case 'message': yield* message(p, b); break;
      case 'wait': p.t += b.dur || 0; await p.act.sleep(p.t, 'wait ' + b.id); break;
      case 'cue': director.cue(b.cue, 'passed', b.id); break;
      default: director.warn(`块 ${b.id}（${b.kind}）演员还不演，跳过`);
    }
  }
}

// 一次 API 回复：message_start → 各内容块（流式增量）→ message_stop → 完整 assistant 帧；落盘每个内容块一条记录。
async function* say(p, parts, stopReason, key) {
  const { f, w, scene } = p;
  const seed = scene.seed;
  const msgId = messageId(seed, p.session.sid + ':' + key);
  yield f.ev({ type: 'message_start', message: { id: msgId, model: p.model, role: 'assistant', type: 'message', content: [], usage: usageFor(0) } });
  const content = [];
  let chars = 0;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part.type === 'tool_use') {
      yield f.ev({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: part.id, name: part.name, input: {} } });
      const json = JSON.stringify(part.input || {});
      for (const s of sliceText(json, p.t, { cps: 400, dur: Math.min(600, Math.max(120, json.length * 2)) })) {
        await p.act.sleep(s.at, 'stream');
        p.t = s.at;
        yield f.ev({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: s.text } });
      }
      yield f.ev({ type: 'content_block_stop', index });
      content.push({ type: 'tool_use', id: part.id, name: part.name, input: part.input || {} });
      chars += json.length;
      continue;
    }
    const thinking = part.type === 'thinking';
    yield f.ev({ type: 'content_block_start', index, content_block: thinking ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' } });
    for (const s of sliceText(part.text, p.t, { cps: part.cps, dur: part.dur })) {
      await p.act.sleep(s.at, 'stream');
      p.t = s.at;
      yield f.ev({ type: 'content_block_delta', index, delta: thinking ? { type: 'thinking_delta', thinking: s.text } : { type: 'text_delta', text: s.text } });
    }
    if (thinking) yield f.ev({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'stage' } });
    yield f.ev({ type: 'content_block_stop', index });
    content.push(thinking ? { type: 'thinking', thinking: part.text, signature: 'stage' } : { type: 'text', text: part.text });
    chars += [...String(part.text || '')].length;
  }
  const usage = usageFor(chars);
  p.outChars += chars;
  yield f.ev({ type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: usage.output_tokens } });
  yield f.ev({ type: 'message_stop' });
  p.n++;
  // 落盘：CLI 写进去的 thinking 正文是空的（只留签名），历史重建也不显示它
  const disk = content.map((c) => (c.type === 'thinking' ? { type: 'thinking', thinking: '', signature: 'stage' } : c));
  const uuid = w.assistant(disk, { msgId, reqId: requestId(seed, p.session.sid + ':' + key), model: p.model, usage, stopReason });
  yield f.assistant(uuid, { id: msgId, model: p.model, role: 'assistant', type: 'message', content, usage, stop_reason: stopReason });
  return uuid;
}

async function* callTool(p, b, name, input) {
  const id = toolUseId(p.scene.seed, p.session.sid + ':' + b.id);
  p.director.mapId(b.id, id);
  const src = yield* say(p, [{ type: 'tool_use', id, name, input }], 'tool_use', b.id);
  try { await p.io.hook('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: id, session_id: p.session.sid }); } catch { /* 同上 */ }
  return { id, src };
}

async function* finishTool(p, b, id, src, name, input, content, { isError = false, toolUseResult, permissionDecision } = {}) {
  const f = p.f;
  const uuid = p.w.toolResult(id, content, { isError, toolUseResult, sourceUuid: src, permissionDecision });
  yield f.toolResult(uuid, id, content, { isError, toolUseResult });
  try { await p.io.hook('PostToolUse', { tool_name: name, tool_input: input, tool_response: toolUseResult ?? content, tool_use_id: id, session_id: p.session.sid }); } catch { /* 同上 */ }
}

// 审批：click = 等真人（录制器的光标）去点；allow / always / deny = 卡片出来一会儿后由演员替人作答。
async function* approve(p, b, name, input, id) {
  const cue = b.cue || b.id;
  // forceCard：剧本写了 approve 就要真出这张卡（宿主对自家工具、绕过权限模式本来会直接放行，见 runtime/permissions.mjs）
  const ask = p.io.canUseTool(name, input, { toolUseID: id, signal: p.io.signal, displayName: name, forceCard: true });
  p.director.cue(cue, 'waiting', b.id, { kind: 'approval', sid: p.session.sid, toolUseId: id });
  if (b.approve !== 'click') {
    const decision = b.approve === 'allow' ? 'once' : b.approve;
    p.t += 1500;
    await p.act.sleep(p.t, 'auto-approve ' + cue);
    p.director.answerPending(p.session.sid, { decision });
  }
  const r = await p.act.block(ask, 'approval ' + cue);
  p.director.cue(cue, 'passed', b.id);
  p.t = Math.max(p.t, stageT());
  return r;
}

async function* tool(p, b) {
  const { id, src } = yield* callTool(p, b, b.tool, b.input);
  let denied = false, decision;
  if (b.approve) {
    const r = yield* approve(p, b, b.tool, b.input, id);
    denied = !r || r.behavior !== 'allow';
    decision = denied ? 'deny' : 'allow';
  }
  p.t += b.dur ?? TOOL_DUR;
  await p.act.sleep(p.t, 'tool ' + b.id);
  if (denied) { yield* finishTool(p, b, id, src, b.tool, b.input, DENY_TEXT, { isError: true, permissionDecision: decision }); return; }
  yield* finishTool(p, b, id, src, b.tool, b.input, b.result, { isError: b.isError, toolUseResult: toolResultShape(b), permissionDecision: decision });
}

function toolResultShape(b) {
  if (b.tool === 'Bash' || b.tool === 'PowerShell') return { stdout: b.result, stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
  return undefined;
}

async function* ask(p, b) {
  const input = { questions: b.questions };
  const { id, src } = yield* callTool(p, b, 'AskUserQuestion', input);
  const cue = b.cue || b.id;
  const pending = p.io.canUseTool('AskUserQuestion', input, { toolUseID: id, signal: p.io.signal });
  p.director.cue(cue, 'waiting', b.id, { kind: 'question', sid: p.session.sid, toolUseId: id });
  if (b.answer && typeof b.answer === 'object' && b.answer.pick != null) {
    const picks = Array.isArray(b.answer.pick) ? b.answer.pick : [b.answer.pick];
    p.t += 1500;
    await p.act.sleep(p.t, 'auto-answer ' + cue);
    p.director.answerPending(p.session.sid, { answers: b.questions.map((_, i) => ({ selected: i === 0 ? picks : [] })) });
  }
  const r = await p.act.block(pending, 'question ' + cue);
  p.director.cue(cue, 'passed', b.id);
  p.t = Math.max(p.t, stageT()) + 300;
  await p.act.sleep(p.t, 'answered ' + cue);
  const answers = r && r.updatedInput && r.updatedInput.answers ? r.updatedInput.answers : {};
  const text = r && r.behavior === 'allow'
    ? 'User has answered your questions: ' + Object.entries(answers).map(([q, a]) => `"${q}"="${a}"`).join(', ') + ". You can now continue with the user's answers in mind."
    : (r && r.message) || DENY_TEXT;
  yield* finishTool(p, b, id, src, 'AskUserQuestion', input, text, { isError: !(r && r.behavior === 'allow'), toolUseResult: r && r.updatedInput ? { questions: b.questions, answers } : undefined });
}

// 动态工作流：起飞（async_launched）→ 照真实 CLI 的节奏发 task_progress（排程与每条记录的样子见 workflow-sim.mjs）
// → 写 .output → 完成通知。真 CLI 是主线程先收轮、后台跑完再起一轮；这里在同一轮里等它跑完，画面上的工作流卡一样。
// 进度帧只带这一刻有变化的 agent 记录（前端与重放缓冲都按 (type,index) 合并，没列出的保留）：上千个 agent 的工作流
// 每帧发全量太重。每个在出字的 agent 定期往自己的转录里记一条回复，宿主照真实逻辑从转录算卡上的出字速度。
const WF_TICK = 16;       // 状态变化按这个粒度合批（同真 CLI 的 16ms 一批）：粒度粗了，60fps 下一批格子会在同一帧一起翻，看着整齐
// 每秒一帧全量快照：宿主只读「这一帧里列出的 agent」的转录（runtime/tok-rate.mjs workflow）——只发有变化的记录时，结束了的 agent
// 再也不在帧里，最后那条回复读不到、在飞的请求一直被外推，卡上的速率越跑越高。真 CLI 每批带 start/done 的都发全量
const WF_FULL = 1000;
async function* workflow(p, b) {
  const wf = b.workflow;
  const seed = p.scene.seed;
  const key = p.session.sid + ':' + b.id;
  const tid = mkTaskId(seed, key);
  const run = mkRunId(seed, key);
  const meta = `export const meta = {\n  name: ${JSON.stringify(wf.name)},\n  description: ${JSON.stringify(wf.description)},\n  phases: [\n${wf.phases.map((ph) => `    { title: ${JSON.stringify(ph.title)}${ph.detail ? `, detail: ${JSON.stringify(ph.detail)}` : ''} },`).join('\n')}\n  ],\n}\n\nexport default async function () {}\n`;
  const input = { script: meta };
  const { id, src } = yield* callTool(p, b, 'Workflow', input);
  p.director.mapId(wf.id, tid);
  if (b.approve) {
    const r = yield* approve(p, b, 'Workflow', input, id);
    if (!r || r.behavior !== 'allow') { yield* finishTool(p, b, id, src, 'Workflow', input, DENY_TEXT, { isError: true, permissionDecision: 'deny' }); return; }
  }
  const outFile = p.w.taskOutputPath(tid);
  p.t += 400;
  await p.act.sleep(p.t, 'wf launch');
  yield p.f.sys('task_started', { task_id: tid, tool_use_id: id, task_type: 'local_workflow', workflow_name: wf.name, description: wf.description, prompt: meta, spawn_depth: 1 });
  const launched = { status: 'async_launched', taskId: tid, taskType: 'local_workflow', workflowName: wf.name, runId: run, summary: wf.description, outputFile: outFile };
  yield* finishTool(p, b, id, src, 'Workflow', input, `Workflow launched in background. Task ID: ${tid}\nSummary: ${wf.description}`, { toolUseResult: launched });

  const t0 = p.t;
  const { plan, end: span } = scheduleAgents(wf.agents, { concurrency: wf.concurrency, total: b.dur || 0 });
  const abs = (rel) => p.scene.at + t0 + rel;
  const idOf = (a, n) => mkAgentId(seed, key + ':' + a.id + (n > 1 ? ':' + n : ''));
  const phaseIndexOf = (title) => Math.max(0, wf.phases.findIndex((ph) => ph.title === title)) + 1;
  const recOf = (a, tt) => agentRecord(a, tt, { abs, agentIdOf: (n) => idOf(a, n), phaseIndexOf });
  for (const a of plan) p.director.mapId(`${wf.id}.${a.id}`, idOf(a, 1));
  const phases = wf.phases.map((ph, i) => ({ type: 'workflow_phase', index: i + 1, title: ph.title }));
  // 聚合出字速度的曲线（写了 rate 才有）：每个 agent 每条回复吐多少 token 按它分摊，卡上的读数落在 mean 附近（workflow-rate.mjs）
  const model = wf.rate ? makeRateModel(plan, span, wf.rate, { cap: wf.concurrency, seed: key }) : null;

  // 要出帧的时刻：各 agent 的状态变化点（派出、拿到槽、每条回复、卡住起止、结束；回复的节奏各 agent 各自错开）；按 WF_TICK 合批
  const ticks = new Set([0]);
  for (const a of plan) for (const m of agentMarks(a)) ticks.add(Math.ceil(m / WF_TICK) * WF_TICK);
  for (let x = WF_FULL; x <= span + WF_FULL; x += WF_FULL) ticks.add(x);
  const order = [...ticks].filter((x) => x <= span + WF_TICK).sort((x, y) => x - y);
  const last = new Map();       // index → 上次发出的记录（JSON）
  const tokensOf = new Map();   // index → 最近一次的 tokens / toolCalls
  const logs = new Map();       // agentId → { log, at, closed }
  const attemptNow = new Map(); // agent id → 当前第几次尝试
  for (const tt of order) {
    p.t = t0 + tt;
    await p.act.sleep(p.t, 'wf tick');
    const delta = tt === 0 ? [...phases] : [];
    let lastAgent = null;
    for (const a of plan) {
      if (a.dispatchAt > tt) continue;
      const r = recOf(a, tt);
      if (!r) continue;
      if (r.attempt > 1 && attemptNow.get(a.id) !== r.attempt) { attemptNow.set(a.id, r.attempt); p.director.mapId(`${wf.id}.${a.id}`, idOf(a, r.attempt)); }
      // 转录：照真转录的落法——请求发出时落 api-request 行、回复到了落 assistant 行（宿主给在飞的请求按上一条速度补读数）。
      // 一次尝试开跑时发出第一个请求；每条回复到了就落回复、紧接着发下一个请求；卡住窗口开头落回复、不再发请求（卡住不出字），
      // 窗口结束（没重试）再发；重试是新的 agentId、新的转录。每条回复的 token 数：有 rate 时按聚合曲线分摊，否则按各自 tps
      if (r.rec.agentId) {
        let lg = logs.get(r.rec.agentId);
        if (!lg) {
          const startAt = r.attempt > 1 ? (a.stalls.filter((w) => w.retry && w.e <= tt).pop() || { e: a.runAt }).e : a.runAt;
          lg = { log: p.w.agentLog(run, r.rec.agentId, { label: a.label, phase: a.phase, model: a.model, prompt: a.prompt, at: abs(startAt) }), at: startAt, beat: -1, open: true, closed: false };
          lg.log.request(abs(startAt));
          logs.set(r.rec.agentId, lg);
          // 上一次尝试的转录：卡住窗口开头已经落过回复；保险起见确认关上
          if (r.attempt > 1) { const old = logs.get(idOf(a, r.attempt - 1)); if (old) old.closed = true; }
        }
        const fin = r.rec.state === 'done' || r.rec.state === 'error';
        const outOf = (t1, t2) => (model ? model.share(t1, t2) : ((a.tps || wf.tps) * (0.8 + 0.4 * jitter(a.id, 7)) * (t2 - t1)) / 1000);
        const reply = (to, text = '') => { lg.log.reply(abs(to), outOf(lg.at, to), text); lg.at = to; lg.open = false; };
        const send = (from) => { lg.log.request(abs(from)); lg.at = from; lg.open = true; };
        if (lg.closed) { /* 这次尝试已结束 */ }
        else if (fin) { if (lg.open) reply(a.endAt, r.rec.state === 'done' ? a.result : ''); lg.closed = true; }
        else if (r.rec.state === 'progress' && !r.running) {
          // 卡住：窗口开头落下这条回复，之后不出字
          const st = a.stalls.find((w) => tt >= w.s && tt < w.e);
          if (lg.open && st) reply(st.s);
        } else if (r.running || r.rec.state === 'start') {
          if (!lg.open) {
            // 卡住窗口（没重试）刚结束：从窗口结束那一刻再发请求
            const st = a.stalls.filter((w) => w.e <= tt).pop();
            send(st ? st.e : tt);
          }
          if (r.running) {
            const beat = r.rec.lastProgressAt - abs(0);
            if (beat !== lg.beat && beat > lg.at) { lg.beat = beat; reply(beat); send(beat); }
          }
        }
      }
      const j = JSON.stringify(r.rec);
      if (last.get(a.index) === j && tt % WF_FULL !== 0) continue;
      last.set(a.index, j);
      tokensOf.set(a.index, { tokens: r.rec.tokens || 0, calls: r.rec.toolCalls || 0 });
      delta.push(r.rec);
      lastAgent = r.rec;
    }
    if (!delta.length) continue;
    let tokens = 0, calls = 0;
    for (const v of tokensOf.values()) { tokens += v.tokens; calls += v.calls; }
    yield p.f.sys('task_progress', {
      task_id: tid, tool_use_id: id,
      description: lastAgent ? (lastAgent.phaseTitle ? lastAgent.phaseTitle + ': ' : '') + lastAgent.label : wf.description,
      ...(lastAgent ? { last_tool_name: lastAgent.label } : {}),
      usage: { total_tokens: tokens, tool_uses: calls, duration_ms: tt },
      workflow_progress: delta,
    });
  }
  p.t = t0 + span + 300;
  await p.act.sleep(p.t, 'wf done');
  const finalList = [...phases, ...plan.map((a) => recOf(a, span).rec)];
  const tokens = finalList.reduce((n, e) => n + (e.tokens || 0), 0), calls = finalList.reduce((n, e) => n + (e.toolCalls || 0), 0);
  const failed = plan.filter((a) => a.fail != null).length;
  p.w.writeTaskOutput(tid, { runId: run, taskId: tid, workflowName: wf.name, summary: wf.description, status: 'completed', agentCount: plan.length, logs: [], result: wf.result || null, workflowProgress: finalList, totalTokens: tokens, totalToolCalls: calls, durationMs: span, phases: wf.phases });
  const summary = `Dynamic workflow "${wf.description}" completed`;
  p.w.notification(`<task-notification>\n<task-id>${tid}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${outFile}</output-file>\n<status>completed</status>\n<summary>${summary}</summary>\n${wf.result ? `<result>${wf.result}</result>\n` : ''}</task-notification>`);
  yield p.f.sys('task_notification', { task_id: tid, tool_use_id: id, status: 'completed', summary, output_file: outFile, usage: { total_tokens: tokens, tool_uses: calls, duration_ms: span } });
  if (failed) p.director.warn(`${b.id}：工作流里 ${failed} 个 agent 以失败结束`);
}

// 同步子 agent（Agent 工具）：task_started → 每秒 task_progress → 完成通知 → tool_result 就是它的最终回复。
async function* agent(p, b) {
  const a = b.agent;
  const input = { description: a.description, prompt: a.prompt, subagent_type: a.type, ...(a.model ? { model: a.model } : {}) };
  const { id, src } = yield* callTool(p, b, 'Agent', input);
  if (b.approve) {
    const r = yield* approve(p, b, 'Agent', input, id);
    if (!r || r.behavior !== 'allow') { yield* finishTool(p, b, id, src, 'Agent', input, DENY_TEXT, { isError: true, permissionDecision: 'deny' }); return; }
  }
  const aid = mkAgentId(p.scene.seed, p.session.sid + ':' + b.id);
  p.director.mapId(a.id, aid);
  p.t += 300;
  await p.act.sleep(p.t, 'agent start');
  yield p.f.sys('task_started', { task_id: aid, tool_use_id: id, task_type: 'local_agent', description: a.description, subagent_type: a.type, prompt: a.prompt });
  const t0 = p.t, dur = b.dur ?? 8000, end = t0 + dur;
  for (let t = t0 + 1000; t < end; t += 1000) {
    p.t = t;
    await p.act.sleep(t, 'agent progress');
    yield p.f.sys('task_progress', { task_id: aid, tool_use_id: id, description: a.description, usage: { total_tokens: Math.round((a.tokens || 8000) * (t - t0) / dur), tool_uses: 0, duration_ms: t - t0 } });
  }
  p.t = end;
  await p.act.sleep(end, 'agent done');
  const usage = { total_tokens: a.tokens || 8000, tool_uses: 0, duration_ms: dur };
  yield p.f.sys('task_notification', { task_id: aid, tool_use_id: id, status: 'completed', summary: a.result, usage });
  const content = [{ type: 'text', text: a.result }];
  yield* finishTool(p, b, id, src, 'Agent', input, content, { toolUseResult: { status: 'completed', agentId: aid, content, totalTokens: usage.total_tokens, totalToolUseCount: 0, totalDurationMs: dur } });
}

// 宿主进程内 MCP 工具（会话工具等）的直接调用：走的是宿主真的处理函数，和 CLI 经 mcp_message 调过来的是同一段代码。
async function callMcp(p, server, name, args, toolUseId) {
  const srv = p.io.options.mcpServers && p.io.options.mcpServers[server];
  const t = srv && srv.instance && srv.instance._registeredTools && srv.instance._registeredTools[name];
  if (!t) return { content: [{ type: 'text', text: '（演出台：这一轮没挂 ' + server + ' 工具里的 ' + name + '）' }], isError: true };
  try { return await t.handler(args, { _meta: { 'claudecode/toolUseId': toolUseId }, signal: p.io.signal }); }
  catch (e) { return { content: [{ type: 'text', text: String((e && e.message) || e) }], isError: true }; }
}

// 宿主的工具处理函数是宿主自己的活（开会话、投递消息），期间演员算「在忙」：逐帧时钟等它做完再往前走，
// 否则它用掉的真实时间会被随手推进的演出时间吞掉，同一份剧本每次落在不同时刻
async function mcpBlocking(p, tool, args, id) {
  return callMcp(p, 'sessions', tool, args, id);
}

// 块上写了 approve 就先过审批卡；拒了就落成被拒的工具结果，回 false
async function* approved(p, b, name, input, id, src) {
  if (!b.approve) return true;
  const r = yield* approve(p, b, name, input, id);
  if (r && r.behavior === 'allow') return true;
  yield* finishTool(p, b, id, src, name, input, DENY_TEXT, { isError: true, permissionDecision: 'deny' });
  return false;
}

const textOf = (c) => (Array.isArray(c) ? c.map((x) => (x && x.text) || '').join('') : String(c || ''));

// 开子会话：经宿主真的 start_session。宿主会替子会话起一轮，新进程按宿主定的会话 id 认领剧本里的子会话（director.takeSpawn）。
async function* spawn(p, b) {
  const sp = b.spawn;
  const child = p.director.sessionById(sp.session);
  let background = sp.background || '';
  // 宿主要求 fresh 子会话的 background 至少 80 个字：剧本没写够就补一段通用交代
  if ([...background].length < 80) background = (background ? background + '。' : '') + '父会话把「' + sp.title + '」这一块单独交给你去做。整体目标由父会话的用户定，你只负责这一块：照下面的要求完成，不扩大范围；做完把结果用 send_message 发回父会话，之后父会话可能会再回你一句确认。';
  const input = { initiation: sp.initiation, title: sp.title, prompt: sp.prompt, background, context: 'fresh', use_worktree: false, ...(sp.model ? { model: sp.model } : {}) };
  const name = 'mcp__sessions__start_session';
  const { id, src } = yield* callTool(p, b, name, input);
  if (!(yield* approved(p, b, name, input, id, src))) return;
  p.director.expectSpawn(child, id);
  const r = await mcpBlocking(p, 'start_session', input, id);
  if (r.isError) { p.director.dropSpawn(child); p.director.warn(b.id + '：开子会话失败：' + textOf(r.content).slice(0, 200)); }
  p.t = Math.max(p.t, stageT()) + (b.dur ?? 600);
  await p.act.sleep(p.t, 'spawn ' + b.id);
  yield* finishTool(p, b, id, src, name, input, r.content, { isError: !!r.isError });
}

// 给别的会话发消息（report = 发给父会话）：经宿主真的 send_message，对方的下一轮现场（send: auto）由宿主替它开。
async function* message(p, b) {
  const target = p.director.sessionById(b.message.to);
  const input = { to: target.sid, message: b.message.text };
  const name = 'mcp__sessions__send_message';
  const { id, src } = yield* callTool(p, b, name, input);
  if (!(yield* approved(p, b, name, input, id, src))) return;
  p.director.expectTurn(target.id);
  const r = await mcpBlocking(p, 'send_message', input, id);
  if (r.isError) p.director.warn(b.id + '：发消息失败：' + textOf(r.content).slice(0, 200));
  p.t = Math.max(p.t, stageT()) + (b.dur ?? 400);
  await p.act.sleep(p.t, 'message ' + b.id);
  yield* finishTool(p, b, id, src, name, input, r.content, { isError: !!r.isError });
}
