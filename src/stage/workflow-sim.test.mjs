// 工作流排程：并发闸门先派先得、拿到槽才计时、一个结束下一个同刻接上、卡住与重试占着槽、出错当场放槽；after 依赖；
// 按总时长缩放。记录的 state 照真实 CLI（start → progress → done / error）：首条回复前仍是 start；回复各 agent 各自的节奏；
// 卡住窗口报成「上次心跳在 90 秒前」、重试换 agentId 且 attempt+1。
import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleAgents, agentRecord, agentMarks, defaultTtft } from './actor/workflow-sim.mjs';

const ag = (id, o = {}) => ({ id, label: id, phase: null, model: null, prompt: '', start: 0, dur: 1000, dispatch: null, ttft: 0, after: [], stalls: [], fail: null, tps: null, tokens: 10000, toolCalls: 4, result: '', ...o });
const ctx = (a) => ({ abs: (t) => 1_000_000 + t, agentIdOf: (n) => a.id + '#' + n, phaseIndexOf: () => 1 });

test('槽位接力：拿到槽才计时、结束同刻接上、出错当场放槽、after 等依赖结束才派出', () => {
  const agents = [ag('a', { dur: 1000 }), ag('b', { dur: 400, fail: '炸了' }), ag('c', { dur: 500 }), ag('d', { after: ['a'], dur: 200 })];
  const { plan, end } = scheduleAgents(agents, { concurrency: 2 });
  const by = Object.fromEntries(plan.map((a) => [a.id, a]));
  assert.equal(by.a.runAt, 0);
  assert.equal(by.b.runAt, 0);
  assert.equal(by.c.dispatchAt, 0);
  assert.equal(by.c.runAt, 400, 'b 出错当场放槽，c 同刻接上');
  assert.equal(by.c.endAt, 900, 'c 的时长从拿到槽算');
  assert.equal(by.d.dispatchAt, 1030, 'd 在 a 结束后才派出');
  assert.equal(by.d.runAt, 1030);
  assert.equal(end, 1230);
  assert.deepEqual(plan.map((a) => a.index), [1, 2, 3, 4]);
});

test('卡住与重试期间一直占着槽', () => {
  const { plan } = scheduleAgents([ag('a', { dur: 3000, stalls: [{ at: 500, dur: 1000, retry: true }] }), ag('b', { dur: 100 })], { concurrency: 1 });
  assert.equal(plan.find((x) => x.id === 'b').runAt, 3000);
});

test('按总时长缩放；没有并发闸门时照 start 开跑、全部在 0 时刻派出', () => {
  const { plan, end } = scheduleAgents([ag('a', { start: 0, dur: 2000 }), ag('b', { start: 1000, dur: 3000 })], { total: 2000 });
  assert.equal(end, 2000);
  assert.equal(plan[1].runAt, 500);
  assert.equal(plan[1].dispatchAt, 0);
});

test('首字延迟：不写时按长尾分布、各 agent 不同、不超过时长一半；写了就随缩放', () => {
  const vals = Array.from({ length: 200 }, (_, i) => defaultTtft({ id: 'x' + i, dur: 100_000 }));
  vals.sort((x, y) => x - y);
  const med = vals[100];
  assert.ok(med > 5000 && med < 12_000, `中位数约 8%（实际 ${med}）`);
  assert.ok(vals[199] > med * 2.5, '有长尾');
  assert.ok(vals[199] <= 50_000);
  assert.ok(new Set(vals.map((v) => Math.round(v))).size > 150, '各不相同');
  const { plan } = scheduleAgents([ag('a', { dur: 10_000, ttft: 2000 })], { total: 1000 });
  assert.equal(plan[0].replyAt, 200);
});

test('回复节奏各 agent 错开，记录只在自己的回复时刻变', () => {
  const { plan } = scheduleAgents([ag('a', { dur: 20_000 }), ag('b', { dur: 20_000 })], { concurrency: 2 });
  const [a, b] = plan;
  assert.notDeepEqual(a.beats.slice(1, 6), b.beats.slice(1, 6));
  const gaps = a.beats.slice(1).map((x, i) => x - a.beats[i]);
  assert.ok(gaps.every((g) => g >= 550 && g <= 1650));
  assert.ok(new Set(gaps).size > 3, '间隔不是一个常数');
  const between = Math.round((a.beats[3] + a.beats[4]) / 2);
  assert.equal(agentRecord(a, between, ctx(a)).rec.lastProgressAt, 1_000_000 + a.beats[3], '两条回复之间不刷新');
});

test('记录：排队 → 拿到槽（start 带 agentId）→ 首条回复后 progress → 卡住（旧心跳）→ 重试换 id → done', () => {
  // x 先占着唯一的槽到 200ms，a 在 100ms 派出、排队到 200ms 才拿到槽；首字延迟 300ms
  const { plan } = scheduleAgents([ag('x', { dur: 200 }), ag('a', { dispatch: 100, ttft: 300, dur: 10_000, stalls: [{ at: 3000, dur: 2000, retry: true }], result: '好了' })], { concurrency: 1 });
  const a = plan.find((x) => x.id === 'a');
  assert.equal(agentRecord(a, 50, ctx(a)), null, '没派出不在列表里');
  const q = agentRecord(a, 150, ctx(a)).rec;
  assert.equal(q.state, 'start');
  assert.equal(q.agentId, undefined);
  const s = agentRecord(a, 400, ctx(a)).rec;
  assert.equal(s.state, 'start', '拿到槽、首条回复还没到');
  assert.equal(s.agentId, 'a#1');
  assert.equal(s.startedAt, 1_000_200);
  const p = agentRecord(a, 600, ctx(a));
  assert.equal(p.rec.state, 'progress');
  assert.equal(p.running, true);
  assert.equal(p.rec.lastProgressAt, 1_000_500);
  const st = agentRecord(a, 4200, ctx(a));
  assert.equal(st.rec.state, 'progress');
  assert.equal(st.running, false);
  assert.ok(1_004_200 - st.rec.lastProgressAt > 90_000, '卡住窗口里前端要判成黄');
  const r = agentRecord(a, 5300, ctx(a)).rec;
  assert.equal(r.state, 'start', '重试先回到 start');
  assert.equal(r.attempt, 2);
  assert.equal(r.agentId, 'a#2');
  assert.equal(r.lastAttemptReason, 'stalled');
  assert.equal(r.startedAt, 1_000_200, 'startedAt 不重置');
  assert.equal(agentRecord(a, 5600, ctx(a)).rec.state, 'progress', '重试后 350ms 接着出字');
  const d = agentRecord(a, 10_300, ctx(a)).rec;
  assert.equal(d.state, 'done');
  assert.equal(d.resultPreview, '好了');
  assert.equal(d.tokens, 10000);
  assert.ok(agentMarks(a).includes(5200 + 350));
});

test('失败以 error 结束、带原因', () => {
  const { plan } = scheduleAgents([ag('a', { fail: '超时' })]);
  const e = agentRecord(plan[0], 5000, ctx(plan[0])).rec;
  assert.equal(e.state, 'error');
  assert.equal(e.error, '超时');
});

test('after 有环或指向不存在的 agent 时报错', () => {
  assert.throws(() => scheduleAgents([ag('a', { after: ['b'] }), ag('b', { after: ['a'] })]), /有环/);
  assert.throws(() => scheduleAgents([ag('a', { after: ['z'] })]), /不存在/);
});

test('聚合速率：按模型分摊的输出交给宿主真的 workflowRate，稳态读数在 mean 附近、平滑抖动；少了按 n/(n+k) 降', async () => {
  const { makeRateModel } = await import('./actor/workflow-rate.mjs');
  const { workflowRate } = await import('../runtime/tok-rate.mjs');
  // 64 路满载跑 30 秒，之后只剩 8 路再跑 10 秒
  const agents = [];
  for (let i = 0; i < 64; i++) agents.push(ag('a' + i, { dur: i < 8 ? 40_000 : 30_000 }));
  const { plan, end } = scheduleAgents(agents, { concurrency: 64 });
  const model = makeRateModel(plan, end, { mean: 3300, jitter: 0.08, k: 12 }, { cap: 64, seed: 's' });
  const states = plan.map((a) => {
    const msgs = new Map(); let at = a.runAt, k = 0;
    for (const b of [...a.beats.filter((x) => x > a.runAt && x < a.endAt), a.endAt]) { if (b > at) msgs.set('m' + (++k), { s: at, e: b, o: model.share(at, b) }); at = b; }
    return { msgs, pend: 0, lastEnd: 0, lastTps: 0, final: true };
  });
  const read = (t) => workflowRate(states.map((st) => ({ ...st, msgs: new Map([...st.msgs].filter(([, m]) => m.e <= t)) })), t, { t0: 0 }).tps;
  const steady = [14, 17, 20, 23, 26, 29].map((s) => read(s * 1000));
  const avg = steady.reduce((x, y) => x + y, 0) / steady.length;
  // 读数只算已落下的回复（比宿主实际少了在飞请求的外推）：比目标低一点，补偿系数 1.12 把它抬回 mean 附近
  assert.ok(avg > 3300 * 0.9 && avg < 3300 * 1.2, `稳态读数 ${Math.round(avg)}`);
  assert.ok(Math.max(...steady) - Math.min(...steady) > 30, '有抖动');
  assert.ok(Math.max(...steady) < 3300 * 1.35 && Math.min(...steady) > 3300 * 0.8, '抖动不离谱');
  // 8 路时目标 = mean × (8/20)/(64/76) ≈ 0.475 × mean
  assert.ok(Math.abs(model.curve(38_000) / 3300 - (8 / 20) / (64 / 76)) < 0.12, `8 路时的目标曲线 ${Math.round(model.curve(38_000))}`);
});
