// 会话协作的收件箱与连续唤醒计数落盘、重放身份兜底（协作第 3 期 S1）。
// 老测试（session-family.test.mjs）一字不改；这里只测新增的：写盘 / _reloadFamily 读回、重启后 24 小时内补唤醒、
// 没记到真人请求身份时按身份现拼（x-bridge-replay-as）、记到了真人的就用真人的。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from '../collab/spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-persist-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const {
  addLink, familyTurnEnded, familyTurnStart, sendToSession, forgetSession, rememberReplay, wakeSoon,
  ensureFamilyLoaded, _resetFamily, _reloadFamily, _inbox, _limits, _setReplayWakeDelay,
} = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const D = 'dddddddd-0000-4000-8000-000000000004';

let dir, ctx, calls;
beforeEach(() => {
  _resetFamily();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-persist-'));
  ctx = { key: 'admin', kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir };
  calls = [];
  // 重放口打桩：只记下发起的请求（身份头、请求体），回失败——测试里不真开轮
  setQueueReplayer(async (rq) => { calls.push(rq); return { status: 503, detail: '{"error":"测试不开轮"}' }; });
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fileOf = () => path.join(dir, 'collab-inbox.json');
const spawnGen = (sid, from, result) => ({ sessionId: sid, events: [{ type: 'done', result }], family: { origin: { kind: 'spawn', from: [from] } } });

test('落盘：汇报进收件箱、连续计数都写进 collab-inbox.json；_reloadFamily 之后读回，语义不变', async () => {
  addLink(ctx, B, { parent: A, title: '跑测试', name: 'runner' });
  familyTurnEnded(ctx, spawnGen(B, A, '全部通过'));
  for (let i = 0; i < _limits.MAX_STREAK; i++) familyTurnStart(ctx, B, { origin: { kind: 'inbox', from: [A] } }, null);
  await tick();
  const disk = JSON.parse(readFileSync(fileOf(), 'utf8'));
  assert.equal(disk.v, 1);
  assert.equal(disk.inbox[A].length, 1);
  assert.equal(disk.inbox[A][0].text, '全部通过');
  assert.equal(disk.streak[B].n, _limits.MAX_STREAK, '连续计数落盘成 { n, at }（审查 D3）');
  assert.ok(Date.now() - disk.streak[B].at < 60_000);

  _reloadFamily();
  assert.equal(_inbox('admin', A).length, 0, '重启后内存是空的');
  ensureFamilyLoaded(ctx);
  assert.equal(_inbox('admin', A).length, 1, '第一次碰到这个身份时从盘上读回');
  // 连续计数也读回了：B 已到上限，再发消息只能扣着
  const r = await sendToSession(ctx, A, 'runner', '再改一版');
  assert.deepEqual([r.ok, r.how], [true, 'held']);
  // 用户在父会话发话：汇报照常附上，收件箱清空并落盘
  const extra = familyTurnStart(ctx, A, null, null);
  assert.match(extra, /<side-sessions-event>/);
  assert.match(extra, /全部通过/);
  await tick();
  const after = JSON.parse(readFileSync(fileOf(), 'utf8'));
  assert.equal(after.inbox[A], undefined);
  assert.equal(after.inbox[B].length, 1, '扣着的那条消息仍在 B 的收件箱里');
});

test('删会话：落盘的收件箱与连续计数一并清掉', async () => {
  addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  familyTurnEnded(ctx, spawnGen(B, A, 'x'));
  familyTurnStart(ctx, A, { origin: { kind: 'inbox', from: [B] } }, null);
  await tick();
  assert.ok(JSON.parse(readFileSync(fileOf(), 'utf8')).inbox[A]);
  forgetSession(ctx, A);
  await tick();
  const disk = JSON.parse(readFileSync(fileOf(), 'utf8'));
  assert.equal(disk.inbox[A], undefined);
  assert.equal(disk.streak[A], undefined);
});

test('没有收件箱的身份不建文件', async () => {
  addLink(ctx, B, { parent: A, title: 'b' });
  familyTurnStart(ctx, A, null, null);
  await tick();
  assert.equal(existsSync(fileOf()), false);
});

test('重启后补唤醒：只补 24 小时内、不是安静的条目；没记到真人身份时按身份现拼（x-bridge-replay-as: admin）', async () => {
  const now = Date.now();
  const note = (from, extra = {}) => ({ kind: 'note', from, name: '', title: 't', status: 'done', text: '汇报 ' + from.slice(0, 4), at: now - 60_000, ...extra });
  writeFileSync(fileOf(), JSON.stringify({
    v: 1,
    inbox: {
      [A]: [note(B)],                                         // 该补
      [C]: [note(B, { quiet: true, status: 'stopped' })],      // 安静的：不补
      [D]: [note(B, { at: now - 25 * 60 * 60_000 })],          // 超过 24 小时：不补
    },
    streak: {},
  }));
  _setReplayWakeDelay(0);   // 读回的补唤醒默认推迟 60 秒（审查 D1，另有一条测它）；这里只验唤醒谁
  try { ensureFamilyLoaded(ctx); } finally { _setReplayWakeDelay(null); }
  assert.equal(_inbox('admin', A).length, 1);
  assert.equal(_inbox('admin', C).length, 1);
  assert.equal(_inbox('admin', D).length, 1, '老条目留着，等用户下次在那个会话发话时附上');
  await wait(1900);   // WAKE_DELAY_MS = 1500
  assert.equal(calls.length, 1, '只唤醒 A');
  assert.equal(calls[0].body.sessionId, A);
  assert.match(calls[0].body.message, /<side-sessions-event>/);
  assert.equal(calls[0].headers['x-bridge-replay-as'], 'admin', '现拼的重放身份');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(_inbox('admin', A).length, 1, '没开成就退回收件箱');

  // 之后来了真人请求：以真人的为准（现拼的那份没写回缓存）
  rememberReplay(ctx, { headers: { authorization: 'Bearer real-person' }, url: '/api/chat', body: { client: 'web' } });
  wakeSoon(ctx, A);
  await wait(1900);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers.authorization, 'Bearer real-person');
  assert.equal(calls[1].headers['x-bridge-replay-as'], undefined);
});

test('拼不出身份（ctx 没有身份种类）：照旧报找不到登录身份，条目留在收件箱', async () => {
  const anon = { ...ctx, kind: undefined };
  addLink(anon, B, { parent: A, title: 'b', name: 'bee' });
  const r = await sendToSession(anon, A, 'bee', '在吗');
  assert.equal(r.ok, false);
  assert.match(r.reason, /登录身份/);
  assert.equal(calls.length, 0);
  assert.equal(_inbox('admin', B).length, 1);
});
