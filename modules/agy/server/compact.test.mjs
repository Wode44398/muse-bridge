// 自动压缩线：目录里官方的线先记下，再按滑块的比例往前提；已挂着的会话下一轮重挂。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-compact-'));
process.env.BRIDGE_DATA_ROOT = tmp;
const { applyCompactLimits, _setCompactFracForTest } = await import('./compact.mjs');
const { _resetAgyContextLimitsForTest, linesOpened, lookupModelContextLimit, peekAgyContextLimits, servedLimits } = await import('./context-limits.mjs');
const { inferStall, _setStallMsForTest } = await import('./pool/upstream.mjs');
const { sanitizeAgySettings } = await import('./settings.mjs');
const { AcpClient } = await import('./acp/client.mjs');
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const cp = (o) => ({ stringValue: JSON.stringify({ enabled: true, token_threshold: '50000', ...o }) });
const G = { maxTokens: 1_048_576, apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' };
const catalog = () => JSON.stringify({ models: {
  'gemini-4-neon-high': { ...G, maxOutputTokens: 262_144, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '512000' }), other: { boolValue: true } } } },
  'claude-opus-5-5-high': { maxTokens: 1_000_000, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '256000' }), 'CASCADE_USE_EXPERIMENT_CHECKPOINTER/claude-1m_840k': cp({ max_token_limit: '840000' }) } } },
  'gemini-3.8-flash-high': { ...G, maxOutputTokens: 65_536, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '256000' }) } } },
  // 外接模型的条目照 Gemini 的样子编，线由 byok/ 定
  'byok-x-123456': { ...G, maxOutputTokens: 65_536, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '300000' }) } } },
  small: { maxTokens: 131_072, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '80000' }) } } },
  off: { maxTokens: 100_000, modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: cp({ max_token_limit: '90000', enabled: false }) } } },
} });
const line = (text, id, key = 'CASCADE_USE_EXPERIMENT_CHECKPOINTER') => JSON.parse(JSON.parse(text).models[id].modelExperiments.experiments[key].stringValue);

test('没拖过：Gemini 放开到窗口减单次输出上限（至少留 131072），Claude、外接、关着的不动', () => {
  _resetAgyContextLimitsForTest(); _setCompactFracForTest(null);
  const t = applyCompactLimits(catalog()), of = (id, key) => line(t, id, key).max_token_limit;
  assert.deepEqual(['gemini-4-neon-high', 'gemini-3.8-flash-high', 'byok-x-123456', 'small', 'off', 'claude-opus-5-5-high'].map((id) => of(id)), ['786432', '917504', '300000', '80000', '90000', '256000']);
  assert.equal(of('claude-opus-5-5-high', 'CASCADE_USE_EXPERIMENT_CHECKPOINTER/claude-1m_840k'), '840000');
  assert.equal(line(t, 'gemini-4-neon-high').token_threshold, '50000');
  const at = (id, who) => lookupModelContextLimit(id, { thoughtLevel: 'high', liveLimits: servedLimits(who) });
  assert.deepEqual([at('gemini-4-neon', 'host'), at('claude-opus-5-5', 'host')], [786_432, 840_000]);
  assert.deepEqual([at('gemini-4-neon', 'member'), at('gemini-3.8-flash', 'member')], [512_000, 256_000], '成员仍按官方的线');
  assert.equal(peekAgyContextLimits({ upstreamScope: 'member' })['gemini-4-neon-high'], 512_000);
  assert.equal(peekAgyContextLimits({ upstreamScope: 'host' })['gemini-4-neon-high'], 786_432);
});

test('目录还没到：主机按放开后的兜底，成员与没走代理的按官方；成员那份跟着主机最新拉到的走，自己拉过就用自己的', () => {
  _resetAgyContextLimitsForTest(); _setCompactFracForTest(null);
  const at = (id, client) => lookupModelContextLimit(id, { thoughtLevel: 'high', opened: linesOpened(client) });
  const host = { upstreamScope: 'host' }, member = { upstreamScope: 'member' }, seat = { launch() {} };
  assert.deepEqual([host, member, seat].map((c) => at('gemini-4-neon', c)), [786_432, 512_000, 512_000]);
  assert.deepEqual([host, member].map((c) => at('gemini-3.8-flash', c)), [917_504, 256_000]);
  assert.deepEqual([host, member].map((c) => at('claude-opus-5-5', c)), [840_000, 840_000]);
  process.env.AGY_NO_UPSTREAM = '1';
  try { assert.equal(at('gemini-4-neon', host), 512_000); } finally { delete process.env.AGY_NO_UPSTREAM; }
  const raised = catalog().replace('\\"512000\\"', '\\"600000\\"');
  assert.notEqual(raised, catalog());
  const seen = () => servedLimits('member')['gemini-4-neon-high'];
  applyCompactLimits(catalog()); applyCompactLimits(raised);
  assert.equal(seen(), 600_000);
  applyCompactLimits(catalog(), 'member'); applyCompactLimits(raised);
  assert.equal(seen(), 512_000);
});

test('大请求多等一倍再算卡死：只数文字不数图片，封顶低于 undici 的 300 秒', () => {
  const img = { request: { contents: [{ parts: [{ inlineData: { data: 'x'.repeat(1_000_000) } }, { functionResponse: { parts: [{ inlineData: { data: 'x'.repeat(900_000) } }] } }] }] } };
  assert.equal(inferStall(1_000_000, {}), 120_000);
  assert.equal(inferStall(2_500_000, {}), 240_000);
  assert.equal(inferStall(2_500_000, img), 120_000);
  _setStallMsForTest({ infer: 200_000 });
  assert.equal(inferStall(2_500_000, null), 280_000);
  _setStallMsForTest({ infer: 400_000 });
  assert.equal(inferStall(2_500_000, null), 400_000);
  _setStallMsForTest();
});

test('拖到一半：每条线都按比例提前，界面上的「共多少」不跟着缩', () => {
  _setCompactFracForTest(0.5);
  const t = applyCompactLimits(catalog());
  assert.equal(line(t, 'gemini-4-neon-high').max_token_limit, '393216');
  assert.equal(line(t, 'gemini-4-neon-high').token_threshold, '50000');
  assert.equal(line(t, 'claude-opus-5-5-high', 'CASCADE_USE_EXPERIMENT_CHECKPOINTER/claude-1m_840k').max_token_limit, '420000');
  assert.equal(line(t, 'claude-opus-5-5-high').max_token_limit, '128000');
  assert.equal(line(t, 'claude-opus-5-5-high').token_threshold, '25600', '压缩后留的不能比线还大');
  // 比例全局一个：拖到底时小窗口型号不能跟着低到装不下系统提示词
  _setCompactFracForTest(0.12);
  const low = applyCompactLimits(catalog());
  assert.deepEqual([line(low, 'gemini-4-neon-high').max_token_limit, line(low, 'small').max_token_limit], ['100000', '48000']);
  assert.equal(line(t, 'off').max_token_limit, '90000');
  assert.equal(lookupModelContextLimit('gemini-4-neon-high', { liveLimits: servedLimits() }), 786_432);
});

test('成员那份目录不改；认不得的应答原样转发', () => {
  _setCompactFracForTest(0.5);
  assert.equal(applyCompactLimits(catalog(), 'member'), catalog());
  for (const s of ['oops', '{"error":1}', 'null']) assert.equal(applyCompactLimits(s), s);
});

test('设置：只收 0 到 1 之间的比例，别的当没拖过', () => {
  for (const [v, want] of [[0.4, 0.4], [1, null], [0, null], ['0.4', null], [undefined, null]]) assert.equal(sanitizeAgySettings({ compactFrac: v }).compactFrac, want);
});

test('压缩点改了：已挂着的下一轮先关掉重挂；后台任务在跑的先留着；备用会话不管', async () => {
  const c = new AcpClient({ command: 'x' });
  const closed = [];
  c.request = async (m, p) => { closed.push([m, p.sessionId]); return {}; };
  for (const id of ['a', 'b', 'spare']) c.mountedSessions.set(id, {});
  c.spareSessions.set ? c.spareSessions.set('spare', {}) : c.spareSessions.add('spare');
  c.bgHandlers = { hasAliveBackground: (id) => id === 'b' };
  c.noteCatalogChanged();
  assert.equal(c.premounted.has('spare'), false);
  await c._settlePremountUnlocked('a', {});
  await c._settlePremountUnlocked('b', {});
  assert.deepEqual(closed, [['session/close', 'a']]);
  assert.deepEqual([c.mountedSessions.has('a'), c.mountedSessions.has('b'), c.premounted.has('b')], [false, true, true]);
  c.bgHandlers = null;
  await c._settlePremountUnlocked('b', {});
  assert.equal(c.mountedSessions.has('b'), false);
});
