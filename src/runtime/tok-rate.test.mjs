import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeStreamRate, makeTranscriptRate, tailTranscript, transcriptStats, workflowRate, makeRunRates, saveRates, loadRates, applySavedRates, setRateStoreRoot, estTokens } from './tok-rate.mjs';
import { bufferLatestRate, foldProgressEvent } from './gen-fold.mjs';

// 时间都从一个真实的纪元毫秒起算（0 在实现里表示「不知道起点」）
const T = 1_765_000_000_000;
const iso = (ms) => new Date(T + ms).toISOString();
const req = (agentId, t) => JSON.stringify({ type: 'api-request', sessionId: 's', agentId, id: 'r' + t, timestamp: iso(t), params: { model: 'claude-opus-5-5' } });
const asst = (agentId, id, t, out, kind = 'text') => JSON.stringify({
  parentUuid: 'p', isSidechain: true, agentId,
  message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: kind, text: 'x' }], usage: { input_tokens: 2, output_tokens: out } },
  type: 'assistant', uuid: 'u' + t, timestamp: iso(t),
});

test('stream rate: exact value at message end excludes the wait before the first block', () => {
  const r = makeStreamRate();
  r.begin(1000);
  r.block('text', 3000);              // 首个内容块 2 秒后才来（TTFT）
  r.delta({ type: 'text_delta', text: 'hello world '.repeat(20) }, 3100);
  const f = r.end(200, 5000);         // 200 token / 2 秒
  assert.equal(f.type, 'rate');
  assert.equal(f.live, false);
  assert.equal(f.tps, 100);
  assert.equal(f.avg, 100);
});

test('stream rate: live estimate is throttled, needs a warm-up, and calibrates from the exact value', () => {
  const r = makeStreamRate({ emitMs: 500, minLiveMs: 700 });
  r.begin(T + 0);
  r.block('text', T + 0);
  assert.equal(r.delta({ type: 'text_delta', text: 'a'.repeat(100) }, T + 0), null, '太早不报');
  assert.equal(r.delta({ type: 'text_delta', text: 'a'.repeat(100) }, T + 400), null, '还没到 700ms');
  const f = r.delta({ type: 'text_delta', text: 'a'.repeat(100) }, T + 1000);
  assert.ok(f && f.live && f.tps > 0, '过了热身期给实时读数');
  assert.equal(r.delta({ type: 'text_delta', text: 'a'.repeat(10) }, T + 1200), null, '500ms 内只报一次');
  // 收尾：真实 output 是粗估的 2 倍 → 下一条消息的粗估跟着放大
  const est = estTokens(310, 0);
  r.end(Math.round(est * 2), T + 1500);
  r.begin(T + 2000); r.block('text', T + 2000);
  r.delta({ type: 'text_delta', text: 'a'.repeat(310) }, T + 2000);
  const g = r.delta({ type: 'text_delta', text: '' + 'a' }, T + 3000);
  assert.ok(g && g.tps > ((est * 2) / 1) * 0.6, '校准后实时读数接近真值');
});

test('stream rate: hidden thinking (no thinking deltas) does not skew calibration; resetTurn clears the average', () => {
  const r = makeStreamRate();
  r.begin(T + 0); r.block('thinking', T + 0); r.block('text', T + 5000);
  r.delta({ type: 'text_delta', text: 'b'.repeat(80) }, T + 5000);
  const f = r.end(1000, T + 10000);       // 1000 token 里多数是看不见的思考
  assert.equal(f.tps, 100);
  r.resetTurn();
  assert.equal(r.avg, 0);
});

test('transcript tail: incremental reads, per-message rate includes time to first token, live while a request is out', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tokrate-'));
  try {
    const f = path.join(dir, 'agent-a1.jsonl');
    writeFileSync(f, [req('a1', 0), asst('a1', 'm1', 1000, 50, 'thinking'), asst('a1', 'm1', 2000, 50, 'tool_use')].join('\n') + '\n');
    const st = makeTranscriptRate(f);
    assert.ok(tailTranscript(st, 10, { force: true }));
    let s = transcriptStats(st);
    assert.equal(s.out, 50);
    assert.equal(s.tps, 25, '50 token / (2000-0)ms');
    assert.equal(s.live, false);
    appendFileSync(f, req('a1', 3000) + '\n');
    tailTranscript(st, 20, { force: true });
    assert.equal(transcriptStats(st).live, true, '发了请求还没回答 = 在生成');
    // 半行：没写完的行留到下次
    appendFileSync(f, asst('a1', 'm2', 5000, 400).slice(0, 50));
    tailTranscript(st, 30, { force: true });
    assert.equal(st.msgs.size, 1);
    appendFileSync(f, asst('a1', 'm2', 5000, 400).slice(50) + '\n');
    tailTranscript(st, 40, { force: true });
    s = transcriptStats(st);
    assert.equal(st.msgs.size, 2);
    assert.equal(s.tps, 200, '400 token / 2s');
    assert.equal(s.avg, 112.5, '450 / 4s');
    assert.equal(s.live, false);
    assert.equal(tailTranscript(st, 50), false, '1.5s 内不重读');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('workflow rate: window throughput, in-flight estimate, average and series', () => {
  const mk = (msgs, extra = {}) => ({ msgs: new Map(msgs.map((m, i) => ['m' + i, m])), pend: 0, lastEnd: 0, lastTps: 0, final: false, ...extra });
  const a = mk([{ s: T, e: T + 10_000, o: 1000 }]);
  const b = mk([{ s: T + 5_000, e: T + 15_000, o: 2000 }]);
  const done = workflowRate([a, b], T, { t0: T, end: T + 20_000 });
  assert.equal(done.out, 3000);
  assert.equal(done.avg, 150, '3000 / 20s');
  assert.equal(done.tps, 0, '结束后不给现值');
  assert.ok(done.series.length > 0 && done.peak >= done.series[0]);
  // 在跑：窗口 [8s, 20s]，a 贡献 200、b 贡献 1400，另有 c 在飞 4s × 100 tok/s
  const c = mk([{ s: T + 1_000, e: T + 2_000, o: 100 }], { pend: T + 16_000, lastEnd: T + 2_000, lastTps: 100 });
  const live = workflowRate([a, b, c], T + 20_000, { t0: T });
  assert.equal(live.tps, Math.round(((200 + 1400 + 400) / 12) * 10) / 10);
});

test('run rates: workflow snapshot entries get rate; settled agents close after a grace; snapshot + store round trip', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tokrate-run-'));
  const store = mkdtempSync(path.join(os.tmpdir(), 'tokrate-store-'));
  setRateStoreRoot(store);
  try {
    const wfDir = path.join(dir, 'workflows', 'wf_1');
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(path.join(wfDir, 'agent-x1.jsonl'), [req('x1', 0), asst('x1', 'm1', 2000, 200)].join('\n') + '\n');
    const rr = makeRunRates(() => dir);
    const p = [{ type: 'workflow_phase', index: 0, title: 'A' }, { type: 'workflow_agent', index: 0, agentId: 'x1', state: 'progress' }];
    const r1 = rr.workflow('wf_task', p, T + 3000, { startedAt: T });
    assert.equal(r1.progress[1].rate.out, 200);
    assert.equal(r1.progress[0], p[0], '阶段记录原样');
    assert.ok(r1.rate && r1.rate.out === 200);
    const r2 = rr.workflow('wf_task', p, T + 4000, { done: true });
    assert.equal(r2.rate.tps, 0);
    const snap = rr.snapshot('wf_task', T + 4000);
    assert.equal(snap.agents.x1.out, 200);
    assert.ok(saveRates('0418e65a-ab19-4eb8-acf7-82fbacb7c521', 'wf_task', snap));
    const back = loadRates('0418e65a-ab19-4eb8-acf7-82fbacb7c521');
    const t = { taskId: 'wf_task', taskType: 'local_workflow', progress: p };
    applySavedRates(t, back);
    assert.equal(t.rate.out, 200);
    assert.equal(t.progress[1].rate.live, false);
    assert.deepEqual(loadRates('../evil'), {}, '非法会话 id 不读');
  } finally {
    setRateStoreRoot('');
    rmSync(dir, { recursive: true, force: true });
    rmSync(store, { recursive: true, force: true });
  }
});

test('run rates: close() re-reads lines that land after the completion event, then seals', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tokrate-close-'));
  try {
    const f = path.join(dir, 'agent-s1.jsonl');
    writeFileSync(f, req('s1', 0) + '\n');
    const rr = makeRunRates(() => dir);
    assert.equal(rr.agent('s1', T + 100, { force: true }), null, '完成通知到时最后一条还没落盘');
    appendFileSync(f, asst('s1', 'm1', 4000, 800, 'thinking') + '\n' + asst('s1', 'm1', 5000, 800, 'tool_use') + '\n');
    const v = rr.close('s1', T + 7000);
    assert.equal(v.out, 800);
    assert.equal(v.avg, 160);
    appendFileSync(f, req('s1', 6000) + '\n' + asst('s1', 'm2', 7000, 100) + '\n');
    assert.equal(rr.agent('s1', T + 9000, { force: true }).out, 800, '封账后不再读');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('replay buffer keeps only the latest rate / task_rate frames; task_progress fold keeps the last rate', () => {
  const gen = { events: [] };
  bufferLatestRate(gen, { type: 'rate', tps: 1 });
  gen.events.push({ type: 'text', text: 'x' });
  bufferLatestRate(gen, { type: 'rate', tps: 2 });
  bufferLatestRate(gen, { type: 'task_rate', taskId: 'a', rate: { avg: 1 } });
  bufferLatestRate(gen, { type: 'task_rate', taskId: 'b', rate: { avg: 2 } });
  bufferLatestRate(gen, { type: 'task_rate', taskId: 'a', rate: { avg: 3 } });
  assert.deepEqual(gen.events.map((e) => e.type + ':' + (e.tps || (e.rate && e.rate.avg))), ['text:undefined', 'rate:2', 'task_rate:2', 'task_rate:3']);
  assert.equal(bufferLatestRate(gen, { type: 'text' }), false);
  const folded = foldProgressEvent({ type: 'task_progress', taskId: 't', rate: { tps: 5 } }, { type: 'task_progress', taskId: 't', at: 1 });
  assert.deepEqual(folded.rate, { tps: 5 });
});
