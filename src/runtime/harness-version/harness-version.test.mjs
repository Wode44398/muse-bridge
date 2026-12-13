import test from 'node:test';
import assert from 'node:assert/strict';
import { cmpVersion, isVersion, tail, versionIn } from './common.mjs';
import { harnessAvailable, harnessStatus, HARNESS_AGENTS } from './index.mjs';
import { _claudeHarnessForTest, claudeUpdateBlocked } from './claude.mjs';

test('版本号比较：认不出的当最旧', () => {
  assert.equal(isVersion('2.1.346'), true);
  assert.equal(isVersion('2.1'), false);
  assert.ok(cmpVersion('2.1.346', '2.1.321') > 0);
  assert.ok(cmpVersion('0.3.9', '0.3.10') < 0);
  assert.equal(cmpVersion('1.0.0', '1.0.0'), 0);
  assert.ok(cmpVersion('1.0.0', 'x') > 0);
  assert.equal(versionIn('1.5.18\n'), '1.5.18');
  assert.equal(versionIn('Claude Code 2.1.346 (x)'), '2.1.346');
  assert.equal(versionIn('none'), null);
  assert.equal(tail('a\nb\n\nc\nd\ne'), 'b | c | d | e');
});

test('Claude 总在；状态整理成统一形状', async () => {
  assert.deepEqual([...HARNESS_AGENTS], ['claude', 'codex', 'agy', 'dimensio']);
  assert.equal(harnessAvailable('claude'), true);
  assert.equal(harnessAvailable('nope'), false);
  _claudeHarnessForTest.lastCheck = { at: 1, sdk: '99.0.0', cli: '99.1.0', behind: 7, error: null };
  const st = await harnessStatus('claude');
  assert.equal(st.agent, 'claude');
  assert.equal(st.name, 'Claude Code');
  assert.equal(st.latest, '99.1.0');
  assert.equal(st.newer, true);
  assert.equal(st.behind, 7);
  assert.deepEqual(st.latestParts, [{ label: 'Agent SDK', version: '99.0.0' }]);
  assert.equal(typeof st.update.can, 'boolean');
  if (!st.update.can) assert.ok(st.update.how);
  _claudeHarnessForTest.lastCheck = null;
});

test('不是维护者主机那种部署就只看不装（测试进程的端口 / 形态都对不上）', () => {
  const r = claudeUpdateBlocked();
  if (process.platform !== 'win32') assert.equal(r, 'other');
  else assert.ok(r === null || typeof r === 'string');
});

test('查新版：latest 清单 + 数落后几版，第一个源不通就换下一个', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).startsWith('https://registry.npmjs.org')) throw new Error('down');
    if (String(url).endsWith('/latest')) return new Response(JSON.stringify({ version: '0.3.346', claudeCodeVersion: '2.1.346' }), { status: 200 });
    assert.equal(init.headers.accept, 'application/vnd.npm.install-v1+json');
    return new Response(JSON.stringify({ versions: { '0.3.320': {}, '0.3.321': {}, '0.3.322': {}, '0.3.345': {}, '0.3.346': {}, '0.3.400': {} } }), { status: 200 });
  };
  try {
    const r = await _claudeHarnessForTest.queryLatest('0.3.321');
    assert.deepEqual(r, { sdk: '0.3.346', cli: '2.1.346', behind: 3 });
    assert.ok(calls.some((u) => u.startsWith('https://registry.npmmirror.com')));
  } finally { globalThis.fetch = realFetch; }
});
