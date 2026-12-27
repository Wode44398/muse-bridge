// 设置 › 用量：各来源的去重与换算、窗口截断、会话计数、单文件汇总缓存。全部用临时目录里的假记录。
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, renameSync, readFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, beforeEach, test } from 'node:test';
import { computeUsageStats, getUsageStats, _resetUsageStatsForTest } from './index.mjs';
import { watchUsage } from './watch.mjs';
import { DB_NAME } from './ledger.mjs';
import { HOUR_MS } from './cells.mjs';
import { summarizeDimensioRecord } from './dimensio.mjs';

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
beforeEach(() => { _resetUsageStatsForTest(); });

const H = 490000;                         // 「现在」所在的小时
const NOW = H * HOUR_MS + 1234;
const iso = (hour, sec = 0) => new Date(hour * HOUR_MS + sec * 1000).toISOString();
const ALL = ['claude', 'codex', 'agy', 'dimensio', 'studio'];

function sandbox() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'usage-stats-'));
  roots.push(root);
  const ctx = { kind: 'admin', key: 'k-' + roots.length, dataDir: path.join(root, 'data'), configDir: path.join(root, 'claude'), agents: ALL };
  return { root, ctx };
}
const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const setMtime = (file, ms) => utimesSync(file, ms / 1000, ms / 1000);
const run = (ctx, hooks = {}) => computeUsageStats(ctx, { hooks, now: NOW });

// 结果按 (agent, 模型) 合计：{ 'claude|m': [in, cr, cw, out, req, sess] }
function totals(out) {
  const t = {};
  for (const r of out.rows) {
    const lane = out.lanes[r[1]];
    const k = lane.agent + '|' + lane.model;
    t[k] ??= [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 6; i++) t[k][i] += r[2 + i];
  }
  return t;
}

const claudeReply = (hour, id, model, u, extra = {}) => ({
  type: 'assistant', timestamp: iso(hour, 10), ...extra,
  message: { id, model, usage: { input_tokens: u[0], cache_read_input_tokens: u[1], cache_creation_input_tokens: u[2], output_tokens: u[3] } },
});

test('Claude：按 message.id 去重各字段取最大，<synthetic> 与主转录旁支不算，子代理只算 token，会话记在第一条回复的小时', async () => {
  const { ctx } = sandbox();
  const proj = path.join(ctx.configDir, 'projects', 'p1');
  put(path.join(proj, 's1.jsonl'), jsonl([
    { type: 'user', timestamp: iso(H - 5), message: { content: 'hi' } },
    claudeReply(H - 4, 'm1', 'claude-x', [10, 100, 20, 1]),
    claudeReply(H - 4, 'm1', 'claude-x', [10, 100, 20, 50]),          // 同一回复的另一行：输出取大
    claudeReply(H - 3, 'm2', 'claude-x', [5, 200, 0, 7]),
    claudeReply(H - 3, 'm3', '<synthetic>', [1, 1, 1, 1]),
    claudeReply(H - 3, 'm4', 'claude-x', [9, 9, 9, 9], { isSidechain: true }),
  ]));
  put(path.join(proj, 's1', 'subagents', 'agent-a.jsonl'), jsonl([
    claudeReply(H - 2, 'm5', 'claude-y', [3, 30, 4, 2], { isSidechain: true }),
  ]));
  const out = await run(ctx);
  const t = totals(out);
  assert.deepEqual(t['claude|claude-x'], [15, 300, 20, 57, 2, 1]);
  assert.deepEqual(t['claude|claude-y'], [3, 30, 4, 2, 1, 0], '子代理不计会话');
  const sessRow = out.rows.find((r) => r[7] === 1);
  assert.equal(sessRow[0], H - 4, '会话记在第一条回复那个小时');
  assert.ok(!out.lanes.some((l) => l.model === '<synthetic>'));
  assert.equal(out.sources.claude.ok, true);
  assert.equal(out.sources.claude.files, 2);
  assert.ok(out.caps.cacheWrite.includes('claude'));
});

test('全部历史包含一年以前的用量，按小时合并并排序', async () => {
  const { ctx } = sandbox();
  const hour0 = H - 372 * 24;
  const proj = path.join(ctx.configDir, 'projects', 'p');
  put(path.join(proj, 'a.jsonl'), jsonl([
    claudeReply(hour0 - 1, 'old', 'm', [1000, 0, 0, 0]),
    claudeReply(hour0, 'edge', 'm', [1, 0, 0, 0]),
    claudeReply(H, 'n1', 'm', [2, 0, 0, 0]),
    claudeReply(H, 'n2', 'm', [3, 0, 0, 0]),
  ]));
  const stale = put(path.join(proj, 'b.jsonl'), jsonl([claudeReply(H, 'z', 'm', [777, 0, 0, 0])]));
  setMtime(stale, (hour0 - 2) * HOUR_MS);
  const out = await run(ctx);
  assert.equal(out.hour0, hour0 - 1);
  assert.equal(out.generatedAt, NOW);
  assert.deepEqual(out.rows.map((r) => [r[0], r[2], r[6]]), [[hour0 - 1, 1000, 1], [hour0, 1, 1], [H, 782, 3]]);
  assert.equal(out.rows.find((r) => r[0] === hour0)[7], 0, '会话起点只计一次');
});

const tokenCount = (ts, last, total, extra = {}) => ({
  timestamp: ts, type: 'event_msg',
  payload: { type: 'token_count', info: { last_token_usage: last, total_token_usage: { total_tokens: total }, ...extra } },
});
const u = (input, cached, output, reasoning = 0) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output });

test('Codex：记录按 response_id 去重、只认本线程；老 token_count 跳过重复与已有记录代表的；输入减缓存；同名 rollout 只读最新；子线程不计会话', async () => {
  const { root, ctx } = sandbox();
  const homeA = path.join(root, 'codexA'), homeB = path.join(root, 'codexB');
  const day = path.join('sessions', '2026', '12', '01');
  // 老格式：只有 token_count，重复的一条（total 不变）不算
  put(path.join(homeA, day, 'rollout-old-1.jsonl'), jsonl([
    { timestamp: iso(H - 10), type: 'session_meta', payload: { id: 't1', timestamp: iso(H - 10), source: 'vscode' } },
    { timestamp: iso(H - 10, 1), type: 'turn_context', payload: { turn_id: 'a', model: 'gpt-a' } },
    tokenCount(iso(H - 10, 5), u(100, 60, 10, 4), 110),
    tokenCount(iso(H - 10, 6), u(100, 60, 10, 4), 110),
    tokenCount(iso(H - 9, 0), u(50, 0, 5), 165),
  ]));
  // 新格式：记录为准；它后面的 token_count 不再算；压缩那次只有记录；别的线程的记录不算；同一 response_id 只算一次
  const rec = (ts, rid, usage, thread = 't2', turn = 'b') => ({ timestamp: ts, type: 'token_usage_record', payload: { thread_id: thread, turn_id: turn, response_id: rid, usage } });
  const newer = [
    { timestamp: iso(H - 5), type: 'session_meta', payload: { id: 't2', timestamp: iso(H - 5), source: 'exec' } },
    { timestamp: iso(H - 5, 1), type: 'turn_context', payload: { turn_id: 'b', model: 'gpt-b' } },
    rec(iso(H - 5, 3), 'r1', u(1000, 800, 20)),
    tokenCount(iso(H - 5, 3), u(1000, 800, 20), 1020),
    rec(iso(H - 5, 9), 'r2', u(500, 0, 30)),                               // 压缩：没有对应的 token_count
    rec(iso(H - 5, 9), 'r2', u(500, 0, 30)),
    rec(iso(H - 5, 9), 'r9', u(9999, 0, 9), 'other-thread'),
  ];
  put(path.join(homeA, day, 'rollout-new-2.jsonl'), jsonl(newer.slice(0, 4)));        // 迁号前的旧副本
  const fresh = put(path.join(homeB, day, 'rollout-new-2.jsonl'), jsonl(newer));     // 迁过去之后接着写的
  setMtime(fresh, NOW - 1000);
  setMtime(path.join(homeA, day, 'rollout-new-2.jsonl'), NOW - 50000);
  // 分叉出来的子线程：开头抄来的父线程 token_count 不算；自己的算；子线程不计会话
  put(path.join(homeB, day, 'rollout-fork-3.jsonl'), jsonl([
    { timestamp: iso(H - 2), type: 'session_meta', payload: { id: 't3', timestamp: iso(H - 2), forked_from_id: 't1', source: { subagent: { thread_spawn: { parent_thread_id: 't1' } } } } },
    { timestamp: iso(H - 2), type: 'turn_context', payload: { turn_id: 'c', model: 'gpt-a' } },
    tokenCount(iso(H - 2, 0.1), u(100, 60, 10), 110),
    tokenCount(iso(H - 2, 0.1), u(50, 0, 5), 165),
    tokenCount(iso(H - 2, 30), u(70, 20, 7), 242),
  ]));
  const out = await run(ctx, { codex: { roots: [homeA, homeB] } });
  const t = totals(out);
  // 老格式：40+50 未缓存、60 缓存、10+5 输出（output_tokens 已含推理）
  // 分叉子线程自己那条：50 未缓存、20 缓存、7 输出，不计会话
  assert.deepEqual(t['codex|gpt-a'], [140, 80, 0, 22, 3, 1]);
  assert.deepEqual(t['codex|gpt-b'], [700, 800, 0, 50, 2, 1]);
  assert.equal(out.sources.codex.files, 3, '同名 rollout 只算一份');
  assert.ok(!out.caps.cacheWrite.includes('codex'));
});

test('Codex：.jsonl.zst 边解压边读；total 里另算了推理的，推理并进输出', { skip: typeof zlib.zstdCompressSync !== 'function' }, async () => {
  const { root, ctx } = sandbox();
  const home = path.join(root, 'codex');
  const body = jsonl([
    { timestamp: iso(H - 1), type: 'session_meta', payload: { id: 'z', source: 'vscode' } },
    { timestamp: iso(H - 1), type: 'turn_context', payload: { model: 'gpt-z' } },
    tokenCount(iso(H - 1, 5), { input_tokens: 10, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 4, total_tokens: 17 }, 17),
  ]);
  put(path.join(home, 'archived_sessions', 'rollout-z.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(body)));
  const out = await run(ctx, { codex: { roots: [home] } });
  assert.deepEqual(totals(out)['codex|gpt-z'], [10, 0, 0, 7, 1, 1]);
});

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch {}

test('agy：整份转录都不带模型时，从 agy 会话库 gen_metadata 的第 19 号字段取出现最多的模型', { skip: !sqlite }, async () => {
  const { root, ctx } = sandbox();
  const data = path.join(root, 'agy-old');
  const id = 'dddddddd-4';
  put(path.join(data, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), jsonl([step(1, H, null, 10, 0, 1), step(2, H, null, 20, 0, 2)]));
  mkdirSync(path.join(data, 'conversations'), { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(data, 'conversations', id + '.db'));
  db.exec('CREATE TABLE gen_metadata (idx integer, data blob, PRIMARY KEY (idx))');
  const blob = (model) => Buffer.concat([Buffer.from([0x0a, 0x02, 0x41, 0x42]), Buffer.from([0x9a, 0x01, model.length]), Buffer.from(model), Buffer.from([0x10, 0x01])]);
  const ins = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
  ins.run(0, blob('gem-old-high'));
  ins.run(1, blob('gem-old-high'));
  ins.run(2, blob('gem-other'));
  db.close();
  const out = await run(ctx, { agy: { dataDirs: [data], models: { [id]: 'from-sidecar' } } });
  assert.deepEqual(totals(out)['agy|gem-old-high'], [30, 0, 0, 3, 2, 1]);
});

const step = (i, hour, model, inp, cr, out, extra = {}) => ({ step_index: i, type: 'PLANNER_RESPONSE', created_at: iso(hour, i), ...(model ? { model } : {}), input_tokens: inp, cache_read_tokens: cr, output_tokens: out, ...extra });

test('agy：简版与全版只读一份；原样重复的步骤去重、重试照算；CHECKPOINT 计入；缺模型沿用文件内的、再退到侧车与父会话；子代理不计会话', async () => {
  const { root, ctx } = sandbox();
  const cli = path.join(root, 'agy-cli'), desk = path.join(root, 'agy-desk');
  const logs = (dir, id) => path.join(dir, 'brain', id, '.system_generated', 'logs');
  const s1 = [
    { step_index: 0, type: 'USER_INPUT', created_at: iso(H - 3) },
    step(1, H - 3, null, 100, 0, 10),
    step(2, H - 3, 'gem-a', 20, 100, 5),
    step(2, H - 3, 'gem-a', 20, 100, 5),                                  // 原样重复
    { ...step(2, H - 2, 'gem-a', 30, 100, 6), created_at: iso(H - 2, 50) }, // 同 index 不同时间：重试
    { step_index: 3, type: 'CHECKPOINT', created_at: iso(H - 2, 60), input_tokens: 5, cache_read_tokens: 0, output_tokens: 1 },
  ];
  put(path.join(logs(cli, 'aaaaaaaa-1'), 'transcript.jsonl'), jsonl(s1));
  put(path.join(logs(cli, 'aaaaaaaa-1'), 'transcript_full.jsonl'), jsonl(s1));
  put(path.join(cli, 'brain', 'aaaaaaaa-1', '.system_generated', 'subagents', 'bbbbbbbb-2.json'), '{}');
  // 子代理：整份不带模型，父会话也没写，退到侧车里父会话的模型
  put(path.join(logs(cli, 'bbbbbbbb-2'), 'transcript_full.jsonl'), jsonl([step(1, H - 1, null, 7, 0, 1)]));
  // 桌面版目录里同 id 的旧副本：只读 mtime 新的那份
  const dup = put(path.join(logs(desk, 'aaaaaaaa-1'), 'transcript.jsonl'), jsonl([step(1, H - 3, 'gem-a', 99999, 0, 0)]));
  setMtime(dup, NOW - 10 * HOUR_MS);
  // 侧车也没有的：unknown
  put(path.join(logs(desk, 'cccccccc-3'), 'transcript.jsonl'), jsonl([step(1, H, null, 1, 0, 1)]));
  const out = await run(ctx, { agy: { dataDirs: [cli, desk], models: { 'aaaaaaaa-1': 'gem-side' } } });
  const t = totals(out);
  assert.deepEqual(t['agy|gem-a'], [155, 200, 0, 22, 4, 1], '没写模型的第一步沿用后面的 gem-a');
  assert.deepEqual(t['agy|gem-side'], [7, 0, 0, 1, 1, 0], '子代理用父会话侧车里的模型、不计会话');
  assert.deepEqual(t['agy|unknown'], [1, 0, 0, 1, 1, 1]);
  assert.equal(out.sources.agy.files, 3);
});

test('dimensio：有分桶的按小时、分桶之前的余量落在 updatedAt；未缓存输入 = input − 缓存读 − 缓存写；会话按 createdAt（有旧账时）', async () => {
  const { root, ctx } = sandbox();
  const dir = path.join(root, 'dim-sessions');
  put(path.join(dir, 's1.json'), JSON.stringify({
    id: 's1', createdAt: (H - 20) * HOUR_MS + 5, updatedAt: (H - 1) * HOUR_MS + 5,
    usage: {
      'anthropic|claude-z|main': { provider: 'anthropic', model: 'claude-z', task: 'main', input: 1000, output: 50, cacheRead: 600, cacheWrite: 200, calls: 5,
        hours: { [H - 2]: [400, 20, 300, 50, 2] } },
      'kimi|k2|subagent': { provider: 'kimi', model: 'k2', task: 'subagent', input: 80, output: 8, cacheRead: 30, cacheWrite: 0, calls: 1 },
    },
  }));
  put(path.join(dir, 's2.json'), JSON.stringify({
    id: 's2', createdAt: (H - 3) * HOUR_MS, updatedAt: H * HOUR_MS,
    usage: { 'openai|g|main': { provider: 'openai', model: 'g', task: 'main', input: 10, output: 1, cacheRead: 0, cacheWrite: 0, calls: 1, hours: { [H - 3]: [10, 1, 0, 0, 1] } } },
  }));
  put(path.join(dir, 'traces', 's1.jsonl'), '');
  const out = await run(ctx, { dimensio: { sessionsDir: dir } });
  const t = totals(out);
  // 分桶 400/300/50 → 未缓存 50；余量 600/300/150 → 未缓存 150
  assert.deepEqual(t['dimensio|claude-z'], [200, 600, 200, 50, 5, 1]);
  assert.deepEqual(t['dimensio|k2'], [50, 30, 0, 8, 1, 0]);
  assert.deepEqual(t['dimensio|g'], [10, 0, 0, 1, 1, 1]);
  const byHour = Object.fromEntries(out.rows.filter((r) => out.lanes[r[1]].model === 'claude-z').map((r) => [r[0] - H, r.slice(2)]));
  assert.deepEqual(byHour[-2], [50, 300, 50, 20, 2, 0]);
  assert.deepEqual(byHour[-1], [150, 300, 150, 30, 3, 0]);
  assert.deepEqual(byHour[-20], [0, 0, 0, 0, 0, 1], '带旧账的会话按 createdAt 计');
  assert.equal(out.sources.dimensio.approxRequests, 4);
  assert.ok(out.caps.cacheWrite.includes('dimensio'));
});

test('dimensio 的成员记录：同一个型号花自己的和花服务器的分两格，没记来源的另算', () => {
  const row = (src, input) => ({ provider: 'kimi', model: 'k3', task: 'main', input, output: 1, cacheRead: 0, cacheWrite: 0, calls: 1, hours: { [H - 1]: [input, 1, 0, 0, 1] }, ...(src ? { src } : {}) });
  const s = summarizeDimensioRecord({ createdAt: (H - 2) * HOUR_MS, updatedAt: H * HOUR_MS, usage: { a: row('own', 10), b: row('shared', 20), c: row('', 40) } });
  assert.deepEqual(s.c.map((c) => [c[2], c[7]]).sort(), [[10, 'o'], [20, 's'], [40, undefined]]);
  assert.deepEqual(s.s, [H - 1, 'k3', 'o']);
});

test('Media Studio：图按张、视频按秒（没量出时长看参数）、尾帧图不算、语音按秒、音乐按首', async () => {
  const { root, ctx } = sandbox();
  const dir = path.join(root, 'media');
  const side = (id, o) => put(path.join(dir, id + '.json'), JSON.stringify({ id, ...o }));
  side('img00001', { kind: 'image', ext: 'png', created: (H - 1) * HOUR_MS });
  side('img00002', { kind: 'image', ext: 'png', created: (H - 1) * HOUR_MS + 99 });
  side('vid00001', { kind: 'video', ext: 'mp4', created: (H - 1) * HOUR_MS, duration: 8.2 });
  side('vid00002', { kind: 'video', ext: 'mp4', created: H * HOUR_MS, params: { durationSeconds: 6 } });
  side('vid00003', { kind: 'video', ext: 'png', created: H * HOUR_MS });
  side('aud00001', { kind: 'audio', ext: 'mp3', created: H * HOUR_MS, duration: 12.4 });
  side('mus00001', { kind: 'music', ext: 'mp3', created: H * HOUR_MS, duration: 120 });
  put(path.join(dir, 'img00001.png'), 'x');
  const out = await run(ctx, { studio: { mediaDir: dir } });
  assert.deepEqual(out.media, [[H - 1, 2, 8, 0, 0], [H, 0, 6, 12, 1]]);
  assert.deepEqual(out.rows, [], 'Media Studio 不进 token 行');
});

test('来源不可用：这个身份没开、扩展没装、钩子说不可用——只该来源 ok:false，别的照出', async () => {
  const { root, ctx } = sandbox();
  put(path.join(ctx.configDir, 'projects', 'p', 'a.jsonl'), jsonl([claudeReply(H, 'x', 'm', [1, 0, 0, 1])]));
  const out = await run({ ...ctx, agents: ['claude', 'codex', 'agy'] }, { codex: { unavailable: '成员没有 Codex' } });
  assert.equal(out.sources.claude.ok, true);
  assert.deepEqual(out.sources.codex, { ok: false, reason: '成员没有 Codex' });
  assert.equal(out.sources.agy.ok, false, '扩展没装');
  assert.equal(out.sources.dimensio.ok, false, '没开');
  assert.equal(out.sources.studio.ok, false);
  assert.deepEqual(out.media, []);
  assert.equal(out.rows.length, 1);
  void root;
});

test('单文件汇总缓存：二次只读变了的文件；落盘后换一个进程（清内存）照样命中；结果复用到下次写入、force 重算', async () => {
  const { ctx } = sandbox();
  const proj = path.join(ctx.configDir, 'projects', 'p');
  put(path.join(proj, 'a.jsonl'), jsonl([claudeReply(H, 'a', 'm', [1, 0, 0, 1])]));
  const b = put(path.join(proj, 'b.jsonl'), jsonl([claudeReply(H, 'b', 'm', [2, 0, 0, 1])]));
  const first = await run(ctx);
  assert.equal(first.sources.claude.read, 2);
  const second = await run(ctx);
  assert.equal(second.sources.claude.read, 0);
  _resetUsageStatsForTest();                                   // 模拟重启：只剩磁盘上的缓存文件
  const third = await run(ctx);
  assert.equal(third.sources.claude.read, 0, '读的是 ' + DB_NAME);
  writeFileSync(b, jsonl([claudeReply(H, 'b', 'm', [2, 0, 0, 1]), claudeReply(H, 'c', 'm', [4, 0, 0, 1])]));
  const fourth = await run(ctx);
  assert.equal(fourth.sources.claude.read, 1);
  assert.deepEqual(totals(fourth)['claude|m'], [7, 0, 0, 3, 3, 2]);

  const p1 = await getUsageStats(ctx, { now: NOW });
  const p2 = await getUsageStats(ctx, { now: NOW });
  assert.equal(p1, p2, '没有写入时直接复用');
  const [p3, p4] = await Promise.all([getUsageStats(ctx, { force: true }), getUsageStats(ctx, { force: true })]);
  assert.notEqual(p3, p1);
  assert.equal(p3, p4, '同时来的合并成一次');
});

test('独立账本：跨进程续读半行、同一消息更新、清掉转录后重启、权限隔离', async () => {
  const { ctx } = sandbox();
  const msg = (id, n) => claudeReply(H, id, 'm', [1, 0, 0, n]);
  const file = put(path.join(ctx.configDir, 'projects/p/a.jsonl'), jsonl([
    { type: 'user', text: 'NEVER_PERSIST_THIS_TEXT' }, msg('A', 2),
  ]));
  await run(ctx);
  const part = jsonl([msg('B', 5)]);
  const tail = jsonl([msg('A', 4)]) + part.slice(0, 20);
  appendFileSync(file, tail);
  _resetUsageStatsForTest();
  const next = await run(ctx);
  assert.equal(next.sources.claude.bytes, Buffer.byteLength(tail));
  assert.deepEqual(totals(next)['claude|m'], [1, 0, 0, 4, 1, 1]);
  appendFileSync(file, part.slice(20));
  const last = await run(ctx);
  assert.equal(last.sources.claude.bytes, Buffer.byteLength(part));
  assert.deepEqual(totals(last)['claude|m'], [2, 0, 0, 9, 2, 1]);
  rmSync(file);
  assert.deepEqual(totals(await run(ctx)), totals(last));
  _resetUsageStatsForTest();
  assert.deepEqual(totals(await getUsageStats(ctx)), totals(last));
  assert.deepEqual((await getUsageStats({ ...ctx, agents: [] })).rows, []);
  assert.deepEqual((await getUsageStats(sandbox().ctx, { hooks: {} })).rows, []);
  const db = path.join(ctx.dataDir, DB_NAME);
  if (existsSync(db)) assert.equal(readFileSync(db).includes('NEVER_PERSIST_THIS_TEXT'), false);
});

test('Codex 追加时跨批去重、沿用模型，归档与旧副本回退都不重复、不冲销', async () => {
  const { ctx, root } = sandbox();
  const hooks = { codex: { roots: [root] } };
  const rec = id => ({ type: 'token_usage_record', timestamp: iso(H), payload: { response_id: id, usage: u(50, 20, 2) } });
  const head = jsonl([{ type: 'turn_context', payload: { model: 'gpt' } }, rec('A')]);
  const file = put(path.join(root, 'sessions/rollout-test.jsonl'), head);
  await run(ctx, hooks);
  const more = jsonl([tokenCount(iso(H), u(50, 20, 2), 52), rec('A'), rec('B')]);
  appendFileSync(file, more);
  const out = await run(ctx, hooks);
  assert.equal(out.sources.codex.bytes, Buffer.byteLength(more));
  assert.deepEqual(totals(out)['codex|gpt'], [60, 40, 0, 4, 2, 1]);
  const archived = path.join(root, 'archived_sessions/rollout-test.jsonl');
  mkdirSync(path.dirname(archived));
  renameSync(file, archived);
  assert.deepEqual(totals(await run(ctx, hooks)), totals(out));
  put(file, head);
  rmSync(archived);
  assert.deepEqual(totals(await run(ctx, hooks)), totals(out));
});

test('dimensio 删除交接、媒体删除、agy 追加后删除，历史保留且只结算一次', async () => {
  const { ctx, root } = sandbox();
  const hooks = { agy: { dataDirs: [root] }, studio: { mediaDir: root }, dimensio: { sessionsDir: path.join(root, 'sessions') } };
  const receipt = put(path.join(root, 'sessions/.usage-pending/s.json'), JSON.stringify({
    updatedAt: NOW, usage: { a: { model: 'm', calls: 1, input: 8 } },
  }));
  const img = put(path.join(root, 'abcdef.json'), JSON.stringify({ kind: 'image', created: NOW }));
  const a = step(1, H, 'gem', 10, 1, 1);
  const log = put(path.join(root, 'brain/12345678/.system_generated/logs/transcript.jsonl'), jsonl([a]));
  const first = await run(ctx, hooks);
  assert.equal(existsSync(receipt), false);
  assert.deepEqual(totals(first)['dimensio|m'], [8, 0, 0, 0, 1, 1]);
  appendFileSync(log, jsonl([a, step(2, H, 'gem', 20, 1, 2)]));
  const second = await run(ctx, hooks);
  assert.deepEqual(totals(second)['agy|gem'], [30, 2, 0, 3, 2, 1]);
  rmSync(log); rmSync(img);
  const gone = await run(ctx, hooks);
  assert.deepEqual(gone.media, [[H, 1, 0, 0, 0]]);
  assert.deepEqual(totals(gone), totals(second));
});

test('外部写入后后台自动入账，普通查询不触发文件读取', async () => {
  const { ctx } = sandbox();
  ctx.agents = ['claude'];
  const file = put(path.join(ctx.configDir, 'projects/p/a.jsonl'), '');
  const worker = watchUsage(() => ctx, { delay: 20 });
  try {
    const until = async check => {
      for (let i = 0; i < 100; i++) {
        await new Promise(r => setTimeout(r, 40));
        if (check()) return;
      }
      assert.fail('等待后台入账超时');
    };
    await until(() => existsSync(path.join(ctx.dataDir, DB_NAME)) || existsSync(path.join(ctx.dataDir, 'usage-ledger.json')));
    await getUsageStats(ctx);
    appendFileSync(file, jsonl([claudeReply(H, 'A', 'm', [1, 0, 0, 1])]));
    let seen = false;
    await until(() => {
      getUsageStats(ctx, { onSources: () => assert.fail('读取时不应扫描目录') }).then(out => { seen = out.rows.length === 1; });
      return seen;
    });
  } finally { worker.stop(); }
});
