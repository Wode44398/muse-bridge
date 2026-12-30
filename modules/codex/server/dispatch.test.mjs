// Codex 的子智能体调用策略：默认只用旗舰、只调强度；放宽后按性价比选；说明只在变化时撤回；auto:<档> 的落点。
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-codex-dispatch-'));
process.env.BRIDGE_DATA_ROOT = root;
after(() => { try { rmSync(root, { recursive: true, force: true }); } catch {} });

const accounts = await import('./pool/accounts.mjs');
const D = await import('./dispatch.mjs');
const { _setCatalogForTest, _resetCatalogForTest } = await import('./models/catalog.mjs');
const P = await import('@bridge/core/runtime/dispatch-policy.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { hubCatalog } = await import('./hub/provider.mjs');
const { pickModel, whyNoExternal } = await import('./ext-agents/run.mjs');
const L = await import('./ext-agents/ledger.mjs');
const { _setRatingsForTests } = await import('@bridge/core/runtime/model-ratings.mjs');

const LEVELS = ['low', 'medium', 'high', 'max', 'ultra', 'persistent'];
const model = (id, isDefault, levels = LEVELS) => ({ id, model: id, displayName: id.toUpperCase(), isDefault, hidden: false, supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })), serviceTiers: [] });
const rated = (base, effort, ii, cost) => ({ slug: `${base}-${effort}`, base, effort, ii, cost, creator: 'OpenAI' });
const RATINGS = { generated: '2026-12-01', models: [
  rated('gpt-6-3-astra', 'low', 38, 2.7), rated('gpt-6-3-astra', 'medium', 53, 8), rated('gpt-6-3-astra', 'high', 57, 16), rated('gpt-6-3-astra', 'max', 61, 58),
  rated('gpt-6-1-terra', 'low', 25, 0.5), rated('gpt-6-1-terra', 'high', 38, 2.1),
  rated('qwen-9', 'low', 38, 0.2), rated('qwen-9', 'high', 57, 1),
] };
accounts._setRegistryFileForTest(path.join(root, 'accounts.json'));
for (const [id, kind] of [['cx-a', 'chatgpt'], ['cx-free', 'apikey']]) accounts.upsertAccount({ id, label: id, kind, home: path.join(root, id) });
beforeEach(() => { _setRatingsForTests(RATINGS); accounts.setActive('cx-a'); _resetCatalogForTest(); _setCatalogForTest('cx-a', [model('gpt-6.1-terra', false), model('gpt-6.3-astra', true)]); });
let n = 0;
const admin = () => { const dataDir = path.join(root, 'd' + ++n); mkdirSync(dataDir); return { kind: 'admin', shell: true, key: 'admin', dataDir, allowCodex: true }; };
const say = (ctx, o = {}) => { const r = D.dispatchContext(ctx, { account: 'cx-a', model: 'gpt-6.1-terra', ...o }); return { text: r.context?.['bridge.dispatch'].value || '', on: r.on }; };
const picks = (text) => [...text.split('\n')[1].matchAll(/）(\S+?)(?: \+ (\w+))?[；。]/g)].map((m) => [m[1], m[2] || '']);

test('默认：不管主线程是哪个型号，四档都派旗舰，强度按难度定；ultra 与 persistent 不给', () => {
  const { text, on } = say(admin());
  assert.equal(on, true);
  assert.deepEqual(picks(text), [['gpt-6.3-astra', 'max'], ['gpt-6.3-astra', 'high'], ['gpt-6.3-astra', 'low'], ['gpt-6.3-astra', 'low']]);
  assert.match(text, /fork_turns 设为 "none"/);
});

test('放宽到全部型号：按性价比选，档位自定义压过图谱', () => {
  const ctx = admin();
  P.updatePolicy(ctx, { pool: 'all' }, { scope: 'codex' });
  P.saveStrategy(ctx, { id: 's-00000000', overrides: { hard: { model: 'gpt-6.1-terra', effort: 'ultra' } }, note: '界面活用 Astra' }, { scope: 'codex' });
  const { text } = say(ctx);
  assert.deepEqual(picks(text), [['gpt-6.3-astra', 'max'], ['gpt-6.1-terra', 'max'], ['gpt-6.1-terra', 'high'], ['gpt-6.1-terra', 'low']]);
  assert.ok(text.endsWith('界面活用 Astra'));
});

test('旗舰刚发布、还没有评分：仍用它，强度按难度取', () => {
  _setCatalogForTest('cx-a', [model('gpt-7-nova', true, ['low', 'medium', 'high']), model('gpt-6.3-astra', false)]);
  const ctx = admin();
  assert.deepEqual(picks(say(ctx).text), [['gpt-7-nova', 'high'], ['gpt-7-nova', 'high'], ['gpt-7-nova', 'medium'], ['gpt-7-nova', 'low']]);
  assert.deepEqual(D.dispatchPreview(ctx, { pool: 'flagship' }).tiers.map((t) => t.pick.unrated), [true, true, true, true]);
});

test('设置页的旗舰：目录还没拉到时是静态表里最强的；几个号的默认型号不同，以当前账号的为准', () => {
  const ctx = admin(), lead = () => D.dispatchPreview(ctx, { pool: 'flagship' }).tiers[0].pick.model;
  _resetCatalogForTest();
  assert.equal(lead(), 'gpt-6.3-astra');
  _setCatalogForTest('cx-free', [model('gpt-6.1-terra', true)]);
  _setCatalogForTest('cx-a', [model('gpt-6.1-terra', false), model('gpt-6.3-astra', true)]);
  assert.equal(lead(), 'gpt-6.3-astra');
  accounts.setActive('cx-free');
  assert.equal(lead(), 'gpt-6.1-terra');
  // 没共享给成员的号，成员那里看不到它的型号
  const seen = (c) => D.dispatchPreview(c, { pool: 'all' }).candidates.some((x) => x.model === 'gpt-6.3-astra');
  assert.equal(seen(ctx), true);
  accounts.updateAccount('cx-free', { shared: true });
  assert.equal(seen({ kind: 'user', key: 'u:m', user: 'm', dataDir: ctx.dataDir, allowCodex: true }), false);
});

test('关掉后撤回一次就不再说；从没说过的什么都不带；目录没拉到时不乱指型号，也不撤回说过的', () => {
  const ctx = admin();
  P.updatePolicy(ctx, { enabled: false }, { scope: 'codex' });
  assert.deepEqual(say(ctx), { text: '', on: false });
  const off = say(ctx, { told: true });
  assert.match(off.text, /已取消/);
  assert.equal(off.on, false);
  assert.match(say(admin(), { told: true, muted: true }).text, /已取消/);
  assert.deepEqual(say(admin(), { account: '没拉过' }), { text: '', on: false });
  assert.deepEqual(say(admin(), { account: '没拉过', told: true }), { text: '', on: true }, '换到还没拉过目录的号：策略没关，不能说已取消');
  assert.deepEqual(say({ kind: 'user', key: 'u:a', dataDir: ctx.dataDir, allowCodex: true }), { text: '', on: false }, '改不了策略的身份照原生');
});

test('不分档的模型不写强度', () => {
  _setCatalogForTest('cx-a', [model('gpt-6.3-astra', true, [])]);
  const ctx = admin();
  P.saveStrategy(ctx, { id: 's-00000000', overrides: { top: { model: 'gpt-6.3-astra', effort: 'high' } } }, { scope: 'codex' });
  assert.deepEqual(picks(say(ctx).text)[0], ['gpt-6.3-astra', '']);
});

test('auto:<档> 只在「发起新会话」范围开着时有落点；用不了 Codex 的身份不给预览', () => {
  const ctx = admin();
  assert.equal(D.codexAutoTier(ctx, 'hard'), null);
  P.updatePolicy(ctx, { scope: { session: true } }, { scope: 'codex' });
  assert.deepEqual(D.codexAutoTier(ctx, 'hard'), { model: 'gpt-6.3-astra', effort: 'high', label: 'GPT-6.3-ASTRA' });
  assert.throws(() => D.dispatchPreview({ ...ctx, allowCodex: false }, { pool: 'all' }), /无法使用 Codex/);
});

/* —— 含模型中心 —— */
const service = (id, models) => provideModelService('t', 'T', { id, name: id, protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], members: true, models });
const levels = ['low', 'medium', 'high'];

test('含模型中心：带工具的新对话能派到，并说清用哪个工具；老对话、别的范围只在账号的型号里选', (t) => {
  const svc = service('a', [{ id: 'qwen-9', label: 'Qwen 9', efforts: levels, reasoningLevels: levels }, { id: 'cold', label: '没加载', efforts: levels, local: true, loaded: false }]);
  t.after(() => svc.dispose());
  const ctx = admin(), [warm, cold] = hubCatalog(ctx)[0].models.map((m) => m.id);
  const models = (o) => picks(say(ctx, o).text).map(([m]) => m);
  assert.ok(whyNoExternal(ctx));
  assert.ok(!models({ external: true }).includes(warm), '默认只用旗舰');
  P.updatePolicy(ctx, { pool: 'hub' }, { scope: 'codex' });
  assert.equal(whyNoExternal(ctx), '');
  assert.deepEqual(picks(say(ctx, { external: true }).text), [['gpt-6.3-astra', 'max'], [warm, 'high'], [warm, 'low'], [warm, 'low']], '够得着的里面它最便宜');
  assert.match(say(ctx, { external: true }).text, /bridge_agents\.run_agent/);
  assert.ok(!models({}).includes(warm));
  assert.doesNotMatch(say(ctx).text, /run_agent/);
  assert.equal(say(ctx, { external: true, account: '没拉过' }).text, '', '账号目录没拉到时不只剩模型中心');
  const seen = D.dispatchPreview(ctx, { pool: 'hub' }).candidates.map((c) => c.model);
  assert.ok(seen.includes(warm) && seen.includes('gpt-6.3-astra') && !seen.includes(cold));
  assert.ok(!D.dispatchPreview({ kind: 'user', key: 'u:m', user: 'm', dataDir: ctx.dataDir, allowCodex: true }, { pool: 'hub' }).candidates.some((c) => c.model === warm));
});

test('点名型号：完整写法、型号名、显示名都认；重名或没有时列出能填的', (t) => {
  const a = service('a', [{ id: 'qwen4', label: 'Qwen 4' }, { id: 'glm', label: 'GLM' }]), b = service('b', [{ id: 'glm', label: 'GLM 5' }]);
  t.after(() => { a.dispose(); b.dispose(); });
  const ctx = admin(), id = hubCatalog(ctx)[0].models[0].id;
  assert.deepEqual([id, 'qwen4', ' qwen 4 '].map((x) => pickModel(ctx, x)), [id, id, id]);
  assert.throws(() => pickModel(ctx, 'glm'), /有 2 个型号/);
  assert.throws(() => pickModel(ctx, 'gpt-9'), (e) => e.message.includes(id));
});

test('台账：只给属主看；重启后还写着在跑的算中断；父会话删了一并划掉', () => {
  const me = { key: 'admin' }, about = { owner: 'admin', parent: 'p', name: 'x', model: 'm', effort: '' };
  L.agentStarted('t1', about);
  L.agentStarted('t2', about);
  L.agentEnded('t1', 'done');
  assert.deepEqual(L.extAgentsOf(me, 'p').map((a) => [a.id, a.status]), [['t1', 'done'], ['t2', 'running']]);
  assert.equal(L.extAgent({ key: 'u:a' }, 't1'), null);
  L.agentStarted('t1', about, 'c9');
  const items = [{ type: 'dynamicToolCall', namespace: 'bridge_agents', id: 'c9', contentItems: [] }, { type: 'dynamicToolCall', namespace: 'bridge_agents', id: '没派成' }];
  L.markAgentCalls({ key: 'u:a' }, items);
  assert.equal(items[0].agent, undefined);
  L.markAgentCalls(me, items);
  assert.deepEqual(items.map((x) => x.agent?.id), ['t1', undefined]);
  L.agentEnded('t1', 'done');
  L._resetExtAgentsForTest();
  assert.equal(L.extAgent(me, 't2').status, 'stopped');
  assert.deepEqual(L.forgetAgentsOf(me, 'p'), ['t1', 't2']);
  assert.equal(L.extAgent(me, 't1'), null);
});
