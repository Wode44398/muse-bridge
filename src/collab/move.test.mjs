// 工作目录整体挪了之后协作状态跟着迁（collab/move.mjs）：空间登记、记忆目录与台账、组记录、调用台账、驱动钩子；自愈「挪过了还停在旧桶」的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { movePath, healQuickMoves, rebasePath } from './move.mjs';
import { readSpaces, _clearSpacesCache, SPACES_FILE } from './spaces.mjs';
import { upsertRecord, recordById, flushGroupsNow, _resetGroups, records } from './groups/store.mjs';
import { allCalls, flushCallsNow, _resetCalls, CALLS_FILE } from './calls.mjs';
import { dirKey, LEDGER_DIR, _resetLedgers } from './memory/ledger.mjs';
import { registerCollabDriver } from './drivers.mjs';
import { within } from './paths.mjs';
import { _resetMemory } from './memory/index.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-move-'));
test.after(() => { _resetMemory(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const slug = (p) => String(p).replace(/[^a-zA-Z0-9]/g, '-');
const G1 = 'grp_0000beef', G2 = 'grp_0000cafe';
const P = { agent: 'claude', sid: 'aaaaaaaa-0000-4000-8000-000000000001' };

// 一个账号的场景：旧桶 quick/<id>（已经不在了）被设成协作空间，挪到 saved/three-js；Claude 会话目录（含自动记忆）已跟着改名
function scene(name) {
  const root = path.join(tmp, name);
  const id = '051d36fc-f09d-4d5f-8b3d-14cf223020fc';
  const quick = path.join(root, 'quick');
  const from = path.join(quick, id);
  const to = path.join(root, 'saved', 'three-js');
  const configDir = path.join(root, 'claude');
  const ctx = { kind: 'admin', key: 'k-' + name, dataDir: path.join(root, 'data'), configDir, agents: ['claude'] };
  mkdirSync(ctx.dataDir, { recursive: true });
  mkdirSync(to, { recursive: true });
  const oldMem = path.join(configDir, 'projects', slug(from), 'memory');
  const newMem = path.join(configDir, 'projects', slug(to), 'memory');
  mkdirSync(newMem, { recursive: true });
  writeFileSync(path.join(newMem, 'MEMORY.md'), '# 记忆索引\n');
  const other = path.join(root, 'elsewhere');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(ctx.dataDir, SPACES_FILE), JSON.stringify({ v: 1, spaces: [
    { path: from, since: 1, askFirst: false, debug: true, agents: null, memoryDir: oldMem, memorySource: 'claude-memory', limits: { maxLive: 3 } },
    { path: other, since: 2, askFirst: false, debug: false, agents: null, memoryDir: path.join(other, 'memory'), memorySource: 'workspace', limits: null },
  ] }));
  mkdirSync(path.join(ctx.dataDir, LEDGER_DIR), { recursive: true });
  writeFileSync(path.join(ctx.dataDir, LEDGER_DIR, dirKey(oldMem) + '.json'),
    JSON.stringify({ v: 1, dir: oldMem, seq: 7, files: { 'MEMORY.md': { hash: 'h', size: 1, mtime: 1, by: 'claude', at: 1 } }, log: [{ seq: 7, at: Date.now(), file: 'MEMORY.md', op: 'modify', by: 'claude', hash: 'h', size: 1 }] }));
  const now = Date.now();
  const call = (n, ws) => ({ id: `call_0000000${n}`, at: now - n, kind: 'spawn', from: { agent: 'claude', sid: P.sid }, to: { agent: 'agy', sid: `bbbbbbbb-0000-4000-8000-00000000000${n}` }, brief: { title: 't', text: '' }, ws, state: 'done' });
  writeFileSync(path.join(ctx.dataDir, CALLS_FILE), JSON.stringify({ v: 1, calls: [call(1, from), call(2, path.join(from, 'lab')), call(3, other)] }));
  return { ctx, id, quick, from, to, oldMem, newMem, other };
}

function reset() { _clearSpacesCache(); _resetGroups(); _resetCalls(); _resetLedgers(); }

test('rebasePath：本身与下面的平移，别处（含同前缀的兄弟目录）不动', () => {
  const from = path.join(tmp, 'a', 'b'), to = path.join(tmp, 'z');
  assert.equal(rebasePath(from, from, to), path.resolve(to));
  assert.equal(rebasePath(path.join(from, 'x', 'y'), from, to), path.join(to, 'x', 'y'));
  assert.equal(rebasePath(path.join(tmp, 'a', 'bc'), from, to), null);
  assert.equal(rebasePath('', from, to), null);
});

test('movePath：空间登记、记忆目录与台账、组记录、调用台账一起迁；别的空间不动；幂等', () => {
  reset();
  const s = scene('move');
  const { ctx, from, to, oldMem, newMem, other } = s;
  const before = Date.now() - 60_000;
  upsertRecord(ctx, G1, () => {}, { space: from, planner: P });
  upsertRecord(ctx, G2, () => {}, { space: other, planner: { agent: 'claude', sid: 'aaaaaaaa-0000-4000-8000-000000000002' } });
  // 组记录的 updatedAt 不该被挪目录刷新：先压回一个旧时刻
  flushGroupsNow();
  const gf = path.join(ctx.dataDir, 'collab-groups.json');
  const raw = JSON.parse(readFileSync(gf, 'utf8'));
  for (const g of raw.groups) g.updatedAt = before;
  writeFileSync(gf, JSON.stringify(raw));
  _resetGroups();

  const seen = [];
  registerCollabDriver({ agent: 'fake-move', label: 'fake', live: () => [], projects: () => [], pathMoved: (c, a, b) => { seen.push([c.key, a, b]); return 2; } });
  const r = movePath(ctx, from, to);
  assert.equal(r.changed, true);
  assert.equal(r.spaces, 1);
  assert.equal(r.groups, 1);
  assert.equal(r.calls, 2);
  assert.equal(r.memory, 1);
  assert.deepEqual(r.drivers, { 'fake-move': 2 });
  assert.deepEqual(seen, [[ctx.key, from, to]]);

  _clearSpacesCache();
  const sp = readSpaces(ctx);
  const moved = sp.find((x) => within(x.path, to));
  assert.ok(moved, '空间登记换成了新目录');
  assert.equal(moved.memoryDir, newMem, 'Claude 默认记忆目录换成新目录键');
  assert.equal(moved.memorySource, 'claude-memory');
  assert.equal(moved.debug, true, '别的字段原样');
  assert.deepEqual(moved.limits, { maxLive: 3 });
  assert.ok(sp.some((x) => x.path === other && x.memoryDir === path.join(other, 'memory')), '别的空间不动');
  assert.ok(!sp.some((x) => within(x.path, from)));

  assert.ok(!existsSync(path.join(ctx.dataDir, LEDGER_DIR, dirKey(oldMem) + '.json')), '旧台账挪走');
  const led = JSON.parse(readFileSync(path.join(ctx.dataDir, LEDGER_DIR, dirKey(newMem) + '.json'), 'utf8'));
  assert.equal(led.dir, path.resolve(newMem));
  assert.equal(led.seq, 7, '历史与序号原样');

  assert.equal(recordById(ctx, G1).space, path.resolve(to));
  assert.equal(recordById(ctx, G1).updatedAt, before, 'updatedAt 不动');
  assert.equal(recordById(ctx, G2).space, other);
  flushGroupsNow();
  _resetGroups();
  assert.equal(recordById(ctx, G1).space, path.resolve(to), '落了盘');

  const ws = allCalls(ctx).map((c) => c.ws).sort();
  assert.deepEqual(ws, [other, path.resolve(to), path.join(to, 'lab')].sort());
  flushCallsNow();
  _resetCalls();
  assert.ok(allCalls(ctx).every((c) => !within(c.ws, from)), '调用台账落了盘');

  const again = movePath(ctx, from, to);
  assert.equal(again.changed, true, '驱动钩子每次都报改了（假驱动）');
  assert.equal(again.spaces + again.groups + again.calls + again.memory, 0, '协作自己的状态幂等');
});

test('movePath：挪过去的地方已经是协作空间——留原登记、丢挪来的；在空间里面的记忆目录跟着平移', () => {
  reset();
  const root = path.join(tmp, 'dup');
  const from = path.join(root, 'old'), to = path.join(root, 'new');
  mkdirSync(to, { recursive: true });
  const ctx = { kind: 'admin', key: 'k-dup', dataDir: path.join(root, 'data'), configDir: path.join(root, 'claude'), agents: [] };
  mkdirSync(ctx.dataDir, { recursive: true });
  writeFileSync(path.join(ctx.dataDir, SPACES_FILE), JSON.stringify({ v: 1, spaces: [
    { path: from, since: 1, memoryDir: path.join(from, 'memory'), memorySource: 'workspace' },
    { path: path.join(from, 'sub'), since: 2, memoryDir: path.join(from, 'sub', 'memory'), memorySource: 'workspace' },
    { path: to, since: 3, memoryDir: path.join(to, 'memory'), memorySource: 'workspace', askFirst: true },
  ] }));
  const r = movePath(ctx, from, to);
  assert.equal(r.changed, true);
  _clearSpacesCache();
  const sp = readSpaces(ctx);
  assert.equal(sp.length, 2);
  const top = sp.find((x) => x.path === to);
  assert.equal(top.askFirst, true, '原登记留着');
  assert.equal(top.since, 3);
  const sub = sp.find((x) => x.path === path.join(to, 'sub'));
  assert.ok(sub, '子目录空间平移');
  assert.equal(sub.memoryDir, path.join(to, 'sub', 'memory'));
});

test('movePath：参数不对（同一处、挪进自己下面、没有数据目录）什么都不做', () => {
  const ctx = { kind: 'admin', key: 'k-x', dataDir: path.join(tmp, 'x') };
  assert.equal(movePath(ctx, path.join(tmp, 'a'), path.join(tmp, 'a')).changed, false);
  assert.equal(movePath(ctx, path.join(tmp, 'a'), path.join(tmp, 'a', 'b')).changed, false);
  assert.equal(movePath({ key: 'k' }, path.join(tmp, 'a'), path.join(tmp, 'b')).changed, false);
  assert.equal(movePath(ctx, 'relative', path.join(tmp, 'b')).changed, false);
});

test('healQuickMoves：协作还停在已经不在了的旧桶、项目表里同 id 的存好的工作空间在新位置 → 迁过去；旧桶还在、id 对不上的不动', () => {
  reset();
  const s = scene('heal');
  const { ctx, id, quick, from, to, newMem } = s;
  upsertRecord(ctx, G1, () => {}, { space: from, planner: P });
  const isQuick = (p) => within(p, quick);
  // 对不上的 id：不动
  assert.deepEqual(healQuickMoves(ctx, [{ id: '99999999-0000-4000-8000-000000000000', path: to }], isQuick), []);
  // 还在地盘里的项目（还没挪）：不算
  assert.deepEqual(healQuickMoves(ctx, [{ id, path: from }], isQuick), []);
  const done = healQuickMoves(ctx, [{ id, path: to }], isQuick);
  assert.equal(done.length, 1);
  assert.equal(done[0].from, path.resolve(from));
  assert.equal(done[0].to, to);
  assert.equal(recordById(ctx, G1).space, path.resolve(to));
  _clearSpacesCache();
  assert.equal(readSpaces(ctx).find((x) => within(x.path, to)).memoryDir, newMem);
  assert.deepEqual(healQuickMoves(ctx, [{ id, path: to }], isQuick), [], '迁过了再跑没有事');
  // 旧桶目录还在（还没挪）就不迁
  reset();
  const s2 = scene('heal-still');
  mkdirSync(s2.from, { recursive: true });
  assert.deepEqual(healQuickMoves(s2.ctx, [{ id: s2.id, path: s2.to }], (p) => within(p, s2.quick)), []);
  assert.ok(records(s2.ctx).length === 0);
});
