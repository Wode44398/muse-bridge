// 「谁擅长什么」表：默认值、用户改的优先、驱动自带的居中、按账号分开、校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_HINTS, AGENTS_FILE, HINT_MAX, hintOf, hintSource, readHints, setHints, agentHints, _resetHints } from './strengths.mjs';
import { registerCollabDriver } from './drivers.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-strengths-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const admin = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'admin') };
const bob = { kind: 'user', key: 'u:bob', dataDir: path.join(tmp, 'bob') };

test('没改过：四家都有默认一句，来源 default；不认识的 agent 回空', () => {
  for (const a of ['claude', 'agy', 'codex', 'dimensio']) {
    assert.equal(hintOf(admin, a), DEFAULT_HINTS[a]);
    assert.equal(hintSource(admin, a), 'default');
  }
  assert.equal(DEFAULT_HINTS.dimensio, 'bridge 自带的 agent，模型由用户自己配（可以是本机模型）；适合派什么看它当前用的模型');
  assert.equal(hintOf(admin, 'nobody'), '');
  assert.equal(hintSource(admin, 'nobody'), '');
  assert.deepEqual(readHints(admin), {});
});

test('用户改的优先，落在自己的 collab-agents.json；null / 空串回默认；按账号分开', () => {
  const r = setHints(admin, { agy: '  会画图  ', codex: '审代码' });
  assert.equal(r.changed, true);
  assert.equal(hintOf(admin, 'agy'), '会画图');
  assert.equal(hintSource(admin, 'agy'), 'user');
  assert.equal(hintOf(bob, 'agy'), DEFAULT_HINTS.agy, '别的账号看不到');
  const disk = JSON.parse(readFileSync(path.join(admin.dataDir, AGENTS_FILE), 'utf8'));
  assert.deepEqual(disk, { v: 1, hints: { agy: '会画图', codex: '审代码' } });
  assert.equal(setHints(admin, { agy: '会画图' }).changed, false);
  setHints(admin, { agy: null, codex: '' });
  assert.equal(hintOf(admin, 'agy'), DEFAULT_HINTS.agy);
  assert.equal(hintOf(admin, 'codex'), DEFAULT_HINTS.codex);
  assert.ok(!existsSync(path.join(bob.dataDir, AGENTS_FILE)));
});

test('校验：agent id 不对、不是字符串、超长 → 400；没有数据目录 → 403', () => {
  assert.throws(() => setHints(admin, { 'Bad Id': 'x' }), (e) => e.status === 400);
  assert.throws(() => setHints(admin, { agy: 3 }), (e) => e.status === 400);
  assert.throws(() => setHints(admin, { agy: 'x'.repeat(HINT_MAX + 1) }), (e) => e.status === 400);
  assert.throws(() => setHints(admin, ['agy']), (e) => e.status === 400);
  assert.throws(() => setHints({ kind: 'admin', key: 'x' }, { agy: 'x' }), (e) => e.status === 403);
});

test('驱动自带的 hint 排在用户改的之后、默认之前；agentHints 给总览用', () => {
  _resetHints();
  const undo = registerCollabDriver({ agent: 'zz-test', label: 'ZZ', hint: '驱动自带', live: () => [] });
  try {
    assert.equal(hintOf(admin, 'zz-test'), '驱动自带');
    assert.equal(hintSource(admin, 'zz-test'), 'driver');
    setHints(admin, { 'zz-test': '用户写的' });
    assert.equal(hintOf(admin, 'zz-test'), '用户写的');
    const list = agentHints(admin, [{ agent: 'zz-test', label: 'ZZ' }, { agent: 'claude', label: 'Claude' }]);
    assert.deepEqual(list, [
      { id: 'zz-test', label: 'ZZ', hint: '用户写的', hintBy: 'user' },
      { id: 'claude', label: 'Claude', hint: DEFAULT_HINTS.claude, hintBy: 'default' },
    ]);
  } finally { undo(); }
});
