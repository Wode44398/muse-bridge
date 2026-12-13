// 对外入口：协作空间外一律不生效；开空间 → 钉目录 → 建骨架 → 回执 → 视图 / 台账 / 体检 / 总览一行 / 每轮那句。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, readSpaces } from '../spaces.mjs';
import { setCollabSpace } from '../service.mjs';
import { samePath } from '../paths.mjs';
import * as M from './index.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-index-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
const ctx = { kind: 'admin', key: 'k-index', dataDir: path.join(tmp, 'data'), cwd: tmp, configDir: path.join(tmp, 'cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
let clock = Date.parse('2026-12-06T00:00:00Z');
M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
test.after(async () => { await M._resetMemory(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const P = path.join(tmp, 'ws');
const OUT = path.join(tmp, 'plain');
mkdirSync(P, { recursive: true });
mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const later = async () => { clock += 3000; await M._tickJournal(); };

test('协作空间外：什么都不生效', async () => {
  assert.equal(M.memoryForSync(ctx, OUT), null);
  for (const agent of M.EDITORS) assert.equal(M.memoryBrief(ctx, { agent, cwd: OUT }), '');
  assert.equal(M.memoryTurnNote(ctx, { agent: 'codex', cwd: OUT, sid: 't1' }), '');
  assert.equal(M.changesSince(ctx, OUT), null);
  assert.deepEqual(await M.memoryView(ctx, OUT), { on: false, reason: 'none' });
  assert.deepEqual(await M.memoryLog(ctx, OUT), { on: false, reason: 'none' });
  assert.deepEqual(await M.memoryAudit(ctx, OUT), { on: false, reason: 'none' });
  assert.equal(M.noteWrites(ctx, { agent: 'claude', sid: 's', files: [path.join(OUT, 'memory', 'a.md')] }), 0);
});

test('开空间（service.setCollabSpace）→ 旁路钉住 <空间>/memory；第一次开轮建骨架', async () => {
  setCollabSpace(ctx, { path: P, on: true });
  const s = readSpaces(ctx)[0];   // 开空间时同步钉住
  assert.equal(s.memorySource, 'workspace');
  const info = M.memoryForSync(ctx, P);
  assert.ok(samePath(info.dir, path.join(P, 'memory')));
  assert.deepEqual(M.ensureMemoryDir(info, ctx), { created: true });
  assert.ok(existsSync(path.join(info.dir, 'MEMORY.md')));
  assert.match(M.memoryBrief(ctx, { agent: 'agy', cwd: P }), /记忆索引/);
  assert.equal(M.memoryEdits(ctx, info.dir)['MEMORY.md'].via, 'skeleton', '骨架直接写进清单');
  await wait(20);
  await M._tickJournal();
  assert.equal((await M.memoryLog(ctx, P)).entries.length, 0, '骨架不出日志、不记到谁头上');
});

test('旁路才钉住的空间（旧插件导入 / 老版本开的）：写回之后发一次总线 collab.space', async () => {
  const { busTap } = await import('../../runtime/bus.mjs');
  const { setSpace } = await import('../spaces.mjs');
  const Q = path.join(tmp, 'ws-bg');
  mkdirSync(Q, { recursive: true });
  setSpace(ctx, { path: Q, on: true });                // 直接登记、不经 service（没当场钉）
  const seen = [];
  const untap = busTap((key, obj) => { if (key === ctx.key && obj && obj.type === 'collab.space') seen.push(obj); });
  assert.equal(M.memoryForSync(ctx, Q), null, '还没钉住');
  for (let i = 0; i < 50 && !seen.length; i++) await wait(10);
  untap();
  assert.equal(seen.length, 1);
  assert.deepEqual([samePath(seen[0].path, Q), seen[0].memory], [true, true]);
  assert.ok(M.memoryForSync(ctx, Q));
  setSpace(ctx, { path: Q, on: false });
});

test('回执 → 视图带「谁改的」、台账、总线；总览一行；每轮那句报别家的改动', async () => {
  const dir = path.join(P, 'memory');
  // Codex 会话第一次：只报目录
  const first = M.memoryTurnNote(ctx, { agent: 'codex', cwd: P, sid: 'x1' });
  assert.match(first, /共用记忆在/);
  assert.doesNotMatch(first, /自你上一轮以来/);
  writeFileSync(path.join(dir, 'a.md'), '---\nname: a\ndescription: 甲\nmetadata:\n  type: project\n---\n正文\n');
  writeFileSync(path.join(dir, 'MEMORY.md'), '# 记忆索引\n\n- [甲](a.md) — 钩子\n');
  assert.equal(M.noteWrites(ctx, { agent: 'agy', sid: 'g1', files: [path.join(dir, 'a.md'), path.join(dir, 'MEMORY.md')], via: 'tool', at: clock }), 2);   // agy 在工具完成那一刻报（带哈希 → 确定、盖章）
  await later();
  const view = await M.memoryView(ctx, path.join(P, 'sub'));
  assert.equal(view.on, true);
  assert.equal(view.source, 'workspace');
  assert.ok(view.graph && view.graph.files['a.md']);
  assert.deepEqual(view.graph.files['a.md'].edit, { by: 'agy', at: clock - 3000, session: 'agy:g1', sure: true, via: 'tool', claimed: 'agy' });
  assert.equal(view.latest.by, 'agy');
  assert.ok(view.rev >= 2);
  const edits = M.memoryEdits(ctx, dir);
  assert.equal(edits['a.md'].claimed, 'agy', '盖了章');
  const log = await M.memoryLog(ctx, P, { file: 'a.md' });
  assert.equal(log.entries[0].stamped, true);
  const audit = await M.memoryAudit(ctx, P, { fresh: true });
  assert.equal(audit.on, true);
  assert.equal(audit.errors, 0, JSON.stringify(audit.items));
  const sum = M.memorySummary(ctx, readSpaces(ctx)[0]);
  assert.equal(sum.latest.by, 'agy');
  assert.equal(sum.errors, 0);
  assert.equal(M.memorySummary(ctx, { path: P, memoryDir: '', memorySource: '' }), null);
  const note = M.memoryTurnNote(ctx, { agent: 'codex', cwd: P, sid: 'x1' });
  assert.match(note, /自你上一轮以来：.*a\.md（Antigravity新建）/);
  assert.ok(note.length <= 600);
  assert.doesNotMatch(M.memoryTurnNote(ctx, { agent: 'codex', cwd: P, sid: 'x1' }), /自你上一轮以来/, '看过就不再报');
  const cs = M.changesSince(ctx, P, { afterSeq: 0, excludeRef: 'agy:g1' });
  assert.deepEqual(cs.changes, [], '自己的不算');
});

test('关空间：回执不再收、视图回 none', async () => {
  setCollabSpace(ctx, { path: P, on: false });
  assert.equal(M.noteWrites(ctx, { agent: 'claude', sid: 's', files: [path.join(P, 'memory', 'a.md')] }), 0);
  assert.deepEqual(await M.memoryView(ctx, P), { on: false, reason: 'none' });
});

test('agent 参数：这一家不参与这个空间 → 当空间外', async () => {
  const Q = path.join(tmp, 'ws-only-claude');
  mkdirSync(Q, { recursive: true });
  setCollabSpace(ctx, { path: Q, on: true, agents: ['claude'] });
  assert.ok(M.memoryForSync(ctx, Q, 'claude'));
  assert.ok(M.memoryForSync(ctx, Q));
  assert.equal(M.memoryForSync(ctx, Q, 'agy'), null);
  assert.equal(await M.memoryFor(ctx, Q, { agent: 'codex' }), null);
  assert.ok(await M.memoryFor(ctx, Q, { agent: 'claude' }));
});

test('测试钩子：重置之后，之前排下的旁路任务作废；监听保持关着', async () => {
  const { soon } = await import('./dir.mjs');
  const { watchedIds } = await import('./watch.mjs');
  const Q = path.join(tmp, 'ws-reset');
  mkdirSync(path.join(Q, 'memory'), { recursive: true });
  setCollabSpace(ctx, { path: Q, on: true });
  let ran = false;
  soon(() => { ran = true; });
  M._setMemoryDeps({ watch: true });
  assert.ok(M.memoryForSync(ctx, Q), '排下一个旁路的 touchDir（会开监听）');
  M._resetMemory();
  await wait(30);
  assert.equal(ran, false, '重置之前排下的作废');
  assert.deepEqual(watchedIds(), [], '没有对着要删的目录开监听');
  M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
  assert.ok(M.memoryForSync(ctx, Q));
  await wait(30);
  assert.deepEqual(watchedIds(), [], '重置后监听默认关着');
  soon(() => { ran = true; });
  await wait(30);
  assert.equal(ran, true, '重置之后排的照常跑');
});

test('成员的记忆目录真实落点出了边界：视图回 reason boundary（不是 pending）', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const { symlinkSync } = await import('node:fs');
  const { setSpace } = await import('../spaces.mjs');
  const root = path.join(tmp, 'users', 'nia');
  const S = path.join(root, 'proj');
  const outside = path.join(tmp, 'nia-outside');
  mkdirSync(S, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const mctx = { kind: 'user', key: 'u:nia', user: 'nia', sandbox: true, dataDir: path.join(root, '.bridge'), cwd: root, agents: ['claude'] };
  setSpace(mctx, { path: S, on: true, memoryDir: path.join(S, 'memory') });
  symlinkSync(outside, path.join(S, 'memory'), 'junction');
  await M._resetMemory();   // 清掉 10 秒的复核缓存
  M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
  const v = await M.memoryView(mctx, S);
  assert.deepEqual([v.on, v.reason], [false, 'boundary']);
  rmSync(path.join(S, 'memory'), { force: true, recursive: false });
});

test('复核三：成员的视图 / 台账 / 体检不用 10 秒缓存——刚复核过、随即换成指到外面的联接，马上就回 boundary', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const { symlinkSync } = await import('node:fs');
  const { setSpace } = await import('../spaces.mjs');
  const root = path.join(tmp, 'users', 'ola');
  const S = path.join(root, 'proj');
  const MM = path.join(S, 'memory');
  const outside = path.join(tmp, 'ola-outside');
  mkdirSync(MM, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const mctx = { kind: 'user', key: 'u:ola', user: 'ola', sandbox: true, dataDir: path.join(root, '.bridge'), cwd: root, agents: ['claude'] };
  setSpace(mctx, { path: S, on: true, memoryDir: MM });
  const ok = await M.memoryView(mctx, S);
  assert.equal(ok.on, true, '真目录：可用（同时把复核结果缓存下来）');
  rmSync(MM, { recursive: true, force: true });
  symlinkSync(outside, MM, 'junction');
  assert.ok(M.memoryForSync(mctx, S), '热路径照旧用缓存（10 秒内还当可用）');
  const v = await M.memoryView(mctx, S);
  assert.deepEqual([v.on, v.reason], [false, 'boundary']);
  assert.deepEqual(await M.memoryLog(mctx, S), { on: false, reason: 'boundary' });
  assert.deepEqual(await M.memoryAudit(mctx, S), { on: false, reason: 'boundary' });
  rmSync(MM, { force: true, recursive: false });
  setSpace(mctx, { path: S, on: false });
});
