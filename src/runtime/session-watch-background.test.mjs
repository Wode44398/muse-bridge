// session.touch 带上后台标记：侧栏据此知道这条不在主列表里，不为它每次写盘整表重拉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { busTap } from './bus.mjs';
import { setClaudeSettings } from './claude-settings.mjs';
import { clearBackgroundSession, markBackgroundSession } from './gen.mjs';
import { publishTouch, watchSessions } from './session-watch.mjs';

test('后台会话写盘时带 background，普通会话不带', () => {
  const seen = [];
  busTap((...a) => seen.push(a.find((x) => x && x.type)));
  markBackgroundSession('bg-1');
  try {
    publishTouch('admin', 'bg-1', 1);
    publishTouch('admin', 'plain', 2);
  } finally { clearBackgroundSession('bg-1'); }
  assert.deepEqual(seen.map((e) => [e.sessionId, e.background]), [['bg-1', true], ['plain', undefined]]);
});

test('用户关闭了后台会话：写盘时不带 background；重新打开又带上', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'touch-bg-'));
  const ctx = { kind: 'admin', key: 'touch-bg', dataDir: root };
  const seen = [];
  busTap((...a) => seen.push(a.find((x) => x && x.type)));
  const stop = watchSessions(ctx.key, ctx);   // 有人订阅着，事件才知道是谁的
  markBackgroundSession('bg-2');
  try {
    for (const on of [false, true]) {
      setClaudeSettings(ctx, { backgroundSessions: on });
      publishTouch(ctx.key, 'bg-2', 1);
    }
  } finally { stop(); clearBackgroundSession('bg-2'); rmSync(root, { recursive: true, force: true }); }
  assert.deepEqual(seen.filter((e) => e.type === 'session.touch' && e.sessionId === 'bg-2').map((e) => e.background), [undefined, true]);
});
