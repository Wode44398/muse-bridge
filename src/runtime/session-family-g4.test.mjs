// 整分支审查 K3：内核自己拼的整段（信封、收件箱整包）送去开轮时按实际长度放行，不再被拦腰截掉闭合标签与提示；
// 收件箱整包太长时按整条取舍，剩下的留在收件箱下次送。FAMILY_MAX_MSG（约定 ③）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-g4-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('./gen.mjs');
const { _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let dir, ctx, n = 0, replays;
beforeEach(() => {
  F._resetFamily();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-g4-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'g4-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('约定 ③：FAMILY_MAX_MSG = 20000', () => {
  assert.equal(F.FAMILY_MAX_MSG, 20_000);
});

test('K3：接近上限的一条消息唤醒对方——信封完整（闭合标签与提示都在），正文本身仍按 20000 封顶', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  const r = await F.sendToSession(ctx, A, 'bee', 'x'.repeat(25_000));
  assert.equal(r.how, 'woke');
  const msg = replays[0].body.message;
  assert.ok(msg.length > 20_000, '整段按实际长度放行');
  assert.match(msg, /\n<\/session-message>\n\n<session-hint>[^]*<\/session-hint>$/);
  assert.equal((msg.match(/x/g) || []).length, 20_000, '正文仍按 20000 封顶');
});

test('K3：派子会话的首条（任务说明长）——信封完整', async () => {
  const r = await F.spawnChild(ctx, A, { title: '长任务', prompt: 'p'.repeat(15_000), background: 'b'.repeat(15_000) });
  assert.equal(r.ok, true);
  assert.match(replays[0].body.message, /\n<\/session-message>$/);
});

test('K3：收件箱整包太长——按整条取舍，剩下的留在收件箱，这一轮收尾时再送', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  const gb = { sessionId: B, done: false, events: [], subscribers: new Set() };   // B 在跑（没有 steer）：消息都进收件箱
  tryStartGen(ctx.key, gb);
  for (let i = 0; i < 5; i++) await F.sendToSession(ctx, A, 'bee', String(i).repeat(19_000));
  assert.equal(F._inbox(ctx.key, B).length, 5);
  gb.done = true;
  F.familyTurnEnded(ctx, { ...gb, events: [{ type: 'done', result: 'x' }] });
  await wait(1700);
  assert.equal(replays.length, 1);
  const first = replays[0].body.message;
  assert.equal((first.match(/<\/session-message>/g) || []).length, 3, '前三条一包');
  assert.match(first, /<session-hint>[^]*<\/session-hint>$/);
  assert.equal(F._inbox(ctx.key, B).length, 2, '剩下两条留在收件箱');
  const g2 = findGenBySession(ctx.key, B);
  g2.done = true;
  F.familyTurnEnded(ctx, { ...g2, events: [{ type: 'done', result: 'y' }] });
  await wait(1700);
  const toB = replays.filter((r) => r.body.sessionId === B);   // （另一条是 B 这一轮给父会话 A 的汇报唤醒的 A）
  assert.equal(toB.length, 2);
  assert.equal((toB[1].body.message.match(/<\/session-message>/g) || []).length, 2);
  assert.equal(F._inbox(ctx.key, B).length, 0);
});
