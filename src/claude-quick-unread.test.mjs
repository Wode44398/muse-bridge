// 临时对话的「未读」：哪种结局算、看过怎么清、重启后还在不在。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noteQuickDone, noteQuickOrphans, noteQuickOutcome, readQuick } from './claude-quick-unread.mjs';
import { quickProject } from './claude-quick.mjs';
import { markCollabSeen } from './collab/service.mjs';
import { busTap } from './runtime/bus.mjs';
import { setClaudeSettings } from './runtime/claude-settings.mjs';
import { clearBackgroundSession, markBackgroundSession } from './runtime/gen.mjs';
import { setNoticeSuppressor } from './runtime/notices.mjs';
import { _resetActivityCache, forgetActivity, getActivity } from './runtime/session-activity.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const gen = (id, ev = { type: 'done', result: '好了' }, more = {}) => ({ sessionId: id, events: [ev], ...more });

// 沙箱用户身份：桶落 <dataDir>/quickchat（admin 会落真实主目录，测试别碰）
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'quick-unread-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ctx = { kind: 'user', key: `u:${root}`, cwd: root, dataDir: path.join(root, '.bridge') };
  return { ...ctx, cwd: quickProject(ctx).path };
}
const unread = (ctx) => Object.keys(getActivity(ctx).unread);

test('完成、出错算未读，重启后还在；看过才清', (t) => {
  const ctx = setup(t);
  assert.ok(noteQuickOutcome(ctx, gen(A)) > 0);
  assert.ok(noteQuickOutcome(ctx, gen(B, { type: 'error', message: 'x' })) > 0);
  _resetActivityCache();   // 等于重启：从盘上重读
  assert.deepEqual(unread(ctx).sort(), [A, B]);
  assert.deepEqual(readQuick(ctx, [{ id: A }, { id: 'nope' }]), [A]);
  _resetActivityCache();
  assert.deepEqual(unread(ctx), [B]);
});

test('人按的停止、胶囊、插件页面正开着的算看过；没有结局与空闲压缩不动原来的', (t) => {
  const ctx = setup(t);
  noteQuickOutcome(ctx, gen(A));
  assert.equal(noteQuickOutcome(ctx, gen(A, { type: 'text' })), null);
  assert.equal(noteQuickOutcome(ctx, gen(A, undefined, { family: { origin: { kind: 'idle-compact' } } })), null);
  assert.deepEqual(unread(ctx), [A]);
  assert.equal(noteQuickOutcome(ctx, gen(A, { type: 'interrupted' })), 0);
  assert.deepEqual(unread(ctx), []);
  assert.equal(noteQuickOutcome(ctx, gen(A, undefined, { source: 'capsule' })), 0);
  setNoticeSuppressor(() => true);
  t.after(() => setNoticeSuppressor(null));
  assert.equal(noteQuickOutcome(ctx, gen(A)), 0);
  assert.deepEqual(unread(ctx), []);
});

test('后台会话不记未读；用户关闭了后台会话时照常记', (t) => {
  const ctx = setup(t);
  markBackgroundSession(A);
  t.after(() => clearBackgroundSession(A));
  assert.equal(noteQuickOutcome(ctx, gen(A)), null);
  setClaudeSettings(ctx, { backgroundSessions: false });
  assert.ok(noteQuickOutcome(ctx, gen(A)) > 0);
  assert.deepEqual(unread(ctx), [A]);
});

test('项目里的会话不管；删会话一并清', (t) => {
  const ctx = setup(t);
  assert.equal(noteQuickOutcome({ ...ctx, cwd: path.dirname(ctx.dataDir) }, gen(A)), null);
  assert.deepEqual(unread(ctx), []);
  noteQuickOutcome(ctx, gen(A));
  forgetActivity(ctx, A, { turns: false });   // 只是归档记录作废，不算看过
  assert.deepEqual(unread(ctx), [A]);
  forgetActivity(ctx, A);
  assert.deepEqual(unread(ctx), []);
});

test('在主页通览里标已读也算；看的是更早那一轮的不算；清掉时告诉别的设备', (t) => {
  const ctx = setup(t);
  const got = [];
  const off = busTap((_key, ev) => got.push(ev));
  t.after(() => { if (typeof off === 'function') off(); });
  noteQuickOutcome(ctx, gen(A));
  const at = getActivity(ctx).unread[A];
  markCollabSeen(ctx, { ref: `claude:${A}`, at: at - 1000 });
  assert.deepEqual(unread(ctx), [A]);
  markCollabSeen(ctx, { ref: `claude:${A}`, at });
  assert.deepEqual(unread(ctx), []);
  assert.deepEqual(got.filter((e) => e.type === 'quick.read').map((e) => e.ids), [[A]]);
});

test('done 就记、当场告诉前端；收尾那几秒里看过了，run.end 不再标回未读', (t) => {
  const ctx = setup(t);
  const got = [];
  const off = busTap((_key, ev) => got.push(ev));
  t.after(() => { if (typeof off === 'function') off(); });
  const g = gen(A);
  noteQuickDone(ctx, g);
  assert.deepEqual(got.map((e) => [e.type, e.id]), [['quick.unread', A]]);
  assert.equal(noteQuickOutcome(ctx, g), got[0].at, '没人看过：收尾时还是同一条未读');
  readQuick(ctx, [{ id: A, at: got[0].at }]);
  assert.equal(noteQuickOutcome(ctx, g), 0);
  assert.deepEqual(unread(ctx), []);
});

test('进程中途退出的轮：临时对话的算没看过，项目里的、别家的不管', (t) => {
  const ctx = setup(t);
  const rec = { dataDir: ctx.dataDir, cwd: ctx.cwd, agent: 'claude' };
  noteQuickOrphans([{ ...rec, sessionId: A }, { ...rec, sessionId: B, cwd: path.dirname(ctx.dataDir) }, { ...rec, sessionId: B, agent: 'codex' }, { sessionId: B }]);
  assert.deepEqual(unread(ctx), [A]);
});
