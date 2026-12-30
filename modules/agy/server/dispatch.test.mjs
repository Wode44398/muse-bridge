// Antigravity 的子代理调用策略：从模型目录认出能派的模型、默认只用 Gemini、说明里的名字照抄目录、改策略后已挂着的会话重挂。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-dispatch-'));
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, AGY_NO_UPSTREAM: '1', AGY_NO_WARMUP: '1', AGY_APP_DATA_DIR: path.join(root, 'cli') });
after(() => { try { rmSync(root, { recursive: true, force: true }); } catch {} });

const M = await import('./subagent-models.mjs');
const D = await import('./dispatch.mjs');
const P = await import('@bridge/core/runtime/dispatch-policy.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { byokModels } = await import('./byok/catalog.mjs');
const { _setRatingsForTests } = await import('@bridge/core/runtime/model-ratings.mjs');

// 一个真登记着的外接模型：目录里撤掉的那种（byok-demo-abcdef）认不出来
const service = provideModelService('t', 'T', { id: 's', name: '服务甲', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', agents: ['agy'], models: [{ id: 'demo-one' }] });
after(() => service.dispose());
const BYOK = byokModels('host')[0].id;
const GEM = 'API_PROVIDER_GOOGLE_GEMINI';
const levels = (...ids) => ids.map((id) => ({ thinkingSuffix: id }));
const catalog = JSON.stringify({
  models: {
    'gemini-4-neon-high': { displayName: 'Gemini Neon (High)', apiProvider: GEM }, 'gemini-4-neon-low': { displayName: 'Gemini Neon (Low)', apiProvider: GEM },
    'gemini-4-hydrogen-medium': { displayName: 'Gemini Hydrogen (Medium)', apiProvider: GEM },
    'gemini-4-carbon-disabled': { displayName: 'Gemini Carbon', apiProvider: GEM, disabled: true },
    'claude-opus-5-5-thinking': { displayName: 'Claude Opus 5.5 (Thinking)', apiProvider: 'API_PROVIDER_ANTHROPIC_VERTEX' },
    'byok-demo-abcdef': { displayName: 'Demo · 服务甲', apiProvider: GEM },
    [BYOK]: { displayName: 'demo-one', apiProvider: GEM },
    'gemini-3-flash': { displayName: 'Gemini 3 Flash', apiProvider: GEM },
  },
  groupedModels: { 'gemini-4-neon': { displayName: 'Gemini Neon', supportedThinkingLevels: levels('low', 'high') }, 'gemini-4-hydrogen': { displayName: 'Gemini Hydrogen', supportedThinkingLevels: levels('medium') } },
  agentModelSorts: [{ groups: [{ modelIds: ['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-4-hydrogen-medium', 'gemini-4-carbon-disabled', 'claude-opus-5-5-thinking', 'byok-demo-abcdef', BYOK] }] }],
});
const rated = (base, effort, ii, cost, creator = 'Google') => ({ slug: `${base}-${effort}`, base, effort, ii, cost, creator });
_setRatingsForTests({ generated: '2026-12-01', models: [
  rated('gemini-4-neon', 'high', 56, 29), rated('gemini-4-neon', 'low', 38, 7), rated('gemini-4-hydrogen', 'medium', 36, 6), rated('claude-opus-5-5', 'high', 60, 3, 'Anthropic'),
] });
let n = 0;
const admin = () => { const dataDir = path.join(root, 'd' + ++n); mkdirSync(dataDir); return { kind: 'admin', shell: true, key: 'admin', dataDir }; };
const tiersOf = (ctx) => Object.fromEntries(D.dispatchPreview(ctx, view(ctx)).tiers.map((t) => [t.key, `${t.pick.model}/${t.pick.effort}`]));
const view = (ctx) => { const p = P.policyFor(ctx, { scope: 'agy' }); return { strategy: P.activeStrategy(p), pool: p.pool }; };

test('目录 → 能派的模型：只认列出来的、去掉停用的、分组并成一条', () => {
  assert.deepEqual(M.parseSubagentModels(catalog), [
    { model: 'gemini-4-neon', label: 'Gemini Neon', kind: 'gemini', names: { high: 'Gemini Neon (High)', low: 'Gemini Neon (Low)' } },
    { model: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', kind: 'gemini', names: { medium: 'Gemini Hydrogen (Medium)' } },
    { model: 'claude-opus-5-5-thinking', label: 'Claude Opus 5.5 (Thinking)', kind: 'native', names: { '': 'Claude Opus 5.5 (Thinking)' } },
    { model: 'byok-demo-abcdef', label: 'Demo · 服务甲', kind: 'byok', names: { '': 'Demo · 服务甲' } },
    { model: BYOK, label: 'demo-one', kind: 'byok', names: { '': 'demo-one' } },
  ]);
});

test('还不知道能派什么时不带说明，预览说明原因；拉到目录后落盘，重启仍在', () => {
  const ctx = admin();
  assert.equal(D.agyDispatchText(ctx), '');
  assert.throws(() => D.dispatchPreview(ctx, view(ctx)), /尚未取得/);
  mkdirSync(path.join(root, 'agy'), { recursive: true });
  M.noteSubagentModels(catalog, 'host');
  M.noteSubagentModels('不是 JSON', 'host');
  M._setSubagentModelsForTest(null);
  assert.equal(M.subagentModels().length, 5);
  assert.deepEqual(M.subagentModels('member'), []);
});

test('默认只用 Gemini；放宽到内置模型后按性价比选到别家；外接的要再放宽', () => {
  const ctx = admin();
  assert.deepEqual(tiersOf(ctx), { top: 'gemini-4-neon/high', hard: 'gemini-4-neon/high', normal: 'gemini-4-hydrogen/medium', light: 'gemini-4-hydrogen/medium' });
  P.updatePolicy(ctx, { pool: 'native' }, { scope: 'agy' });
  assert.equal(tiersOf(ctx).top, 'claude-opus-5-5-thinking/');
  assert.deepEqual(D.dispatchPreview(ctx, view(ctx)).unrated, []);
  P.updatePolicy(ctx, { pool: 'all' }, { scope: 'agy' });
  assert.deepEqual(D.dispatchPreview(ctx, view(ctx)).unrated.map((m) => m.model), [BYOK], '已经撤掉的外接模型不再派');
});

test('说明里的名字照抄目录；指定了没有的档位换成有的；关掉总开关或范围就不带', () => {
  const ctx = admin();
  P.saveStrategy(ctx, { id: 's-00000000', overrides: { light: { model: 'gemini-4-neon', effort: 'medium' } }, note: '审查用最强的' }, { scope: 'agy' });
  const text = D.agyDispatchText(ctx);
  assert.match(text, /常规（[^）]*）"Gemini Hydrogen \(Medium\)"/);
  assert.match(text, /机械（[^）]*）"Gemini Neon \(Low\)"/);
  assert.ok(text.endsWith('审查用最强的'));
  P.updatePolicy(ctx, { scope: { subagent: false } }, { scope: 'agy' });
  assert.equal(D.agyDispatchText(ctx), '');
  P.updatePolicy(ctx, { enabled: false, scope: { subagent: true } }, { scope: 'agy' });
  assert.equal(D.agyDispatchText(ctx), '');
  assert.equal(D.agyDispatchText({ kind: 'user', key: 'u:a', dataDir: ctx.dataDir }), '', '改不了策略的身份照原生');
});

test('auto:<档> 只在「发起新会话」范围开着时有落点', () => {
  const ctx = admin();
  assert.equal(D.agyAutoTier(ctx, 'top'), null);
  P.updatePolicy(ctx, { scope: { session: true } }, { scope: 'agy' });
  assert.deepEqual(D.agyAutoTier(ctx, 'top'), { model: 'gemini-4-neon', effort: 'high', label: 'Gemini Neon' });
});

test('说明变了的通知晚到、中间又发过一轮：仍按挂载时带的那份判断，会重挂', async () => {
  const { AcpClient } = await import('./acp/index.mjs');
  const c = new AcpClient({ poolLogin: false }), closed = [];
  c.request = async (method) => { if (method === 'session/close') closed.push(method); return {}; };
  const mount = (append) => { c.rememberSession('s1', { cwd: root, systemPromptAppend: append }); };
  mount('旧说明');
  c._recordSessionResult('s1', {}, { cwd: root });
  mount('新说明');   // 通知到之前又发了一轮：登记的说明换了，agy 手里还是旧的
  c.notePromptChanged();
  await c._settlePremountUnlocked('s1', { systemPromptAppend: '新说明' });
  assert.deepEqual([closed.length, c.mountedSessions.has('s1')], [1, false]);
  c._recordSessionResult('s1', {}, { cwd: root });
  c.notePromptChanged();
  await c._settlePremountUnlocked('s1', { systemPromptAppend: '新说明' });
  assert.deepEqual([closed.length, c.mountedSessions.has('s1')], [1, true], '一样就不重挂');
});
