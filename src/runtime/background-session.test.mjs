import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INTERNAL_IDENTITY } from './identity.mjs';
import { getClaudeSettings, setClaudeSettings, _resetClaudeSettingsCache } from './claude-settings.mjs';
import { clearBackgroundSession, markBackgroundSession } from './gen.mjs';
import { backgroundFor, backgroundIgnored, backgroundOn, backgroundResult, inBackground, userSpoke } from './background-session.mjs';

const inside = { [INTERNAL_IDENTITY]: { kind: 'admin' }, headers: {} };
const outside = { headers: {} };

test('后台标记只认进程内请求、只对新会话、只认 true', () => {
  assert.equal(backgroundFor(inside, { background: true }), true);
  assert.equal(backgroundFor(outside, { background: true }), false, '网络上来的请求写了不算');
  assert.equal(backgroundFor(null, { background: true }), false);
  assert.equal(backgroundFor(inside, { background: true }, { sessionId: 's' }), false, '续聊不改');
  for (const v of ['true', 1, undefined]) assert.equal(backgroundFor(inside, { background: v }), false);
});

test('用户本人发话：进程内请求与各种自动续跑都不算', () => {
  assert.equal(userSpoke(outside, {}), true);
  assert.equal(userSpoke(inside, {}), false);
  assert.equal(userSpoke(outside, { autoRetry: true }), true, 'Claude 页每条都带的能力声明，不是自动续跑');
  for (const k of ['limitResume', 'restartResume', 'netResume']) assert.equal(userSpoke(outside, { [k]: true }), false, k);
  assert.equal(userSpoke(null, {}), false, '没有请求 = 服务端自己发起的轮');
});

test('续聊带 background：附 background:false 和说明，原有说明保留', () => {
  assert.equal(backgroundIgnored({ status: 'done' }).background, false);
  const r = backgroundIgnored({ status: 'queued', note: '这一轮结束后自动发出' });
  assert.match(r.note, /^这一轮结束后自动发出；.*background/);
});

test('设置「允许后台会话」：缺省开、能存；关着时不记标记、已有的不算后台；读不出来按开着算', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bg-switch-'));
  const ctx = { kind: 'user', key: 'u:bg', dataDir: dir };
  markBackgroundSession('bg-switch');
  try {
    assert.equal(getClaudeSettings(ctx).backgroundSessions, true);
    assert.deepEqual([backgroundOn(ctx), backgroundFor(inside, { background: true }, { ctx }), inBackground(ctx, 'bg-switch')], [true, true, true]);
    setClaudeSettings(ctx, { backgroundSessions: false });
    _resetClaudeSettingsCache();   // 从盘上重读
    assert.deepEqual([backgroundOn(ctx), backgroundFor(inside, { background: true }, { ctx }), inBackground(ctx, 'bg-switch')], [false, false, false]);
    setClaudeSettings(ctx, { backgroundSessions: true });
    assert.deepEqual([backgroundOn(ctx), inBackground(ctx, 'bg-switch'), inBackground(ctx, 'plain')], [true, true, false]);
    for (const bad of [null, undefined, {}]) assert.equal(backgroundOn(bad), true);
  } finally { clearBackgroundSession('bg-switch'); rmSync(dir, { recursive: true, force: true }); }
});

test('chat.send 带了 background 的返回：开成了、续聊、用户关着，三种说法', () => {
  assert.deepEqual(backgroundResult({ status: 'done' }, { allowed: true }), { status: 'done', background: true });
  const off = backgroundResult({ status: 'done' }, { allowed: false });
  assert.deepEqual([off.background, /用户关闭了后台会话.*普通会话/.test(off.note)], [false, true]);
  for (const allowed of [true, false]) assert.match(backgroundResult({}, { sessionId: 's', allowed }).note, /续聊/);
});
