// 系统提示词预设接到 Codex 上：官方正文从哪读、正文与说明怎么拼、会话上记什么、换正文时何时卸下重载、截取结果怎么认、接口。
// 不起真 app-server；真进程那几条在 prompt.it.test.mjs。隔离用的环境变量要先于 bridge 的运行时模块设好，所以不能静态 import。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'codex-prompt-')));
const dirs = Object.fromEntries(['data', 'vault', 'home', 'other', 'work'].map((k) => [k, path.join(tmp, k)]));
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
Object.assign(process.env, { BRIDGE_DATA_ROOT: dirs.data, VAULT_PATH: dirs.vault, CODEX_HOME: dirs.home, BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1' });

// 接口认「Codex 这一家开着没有」，扩展没加载会被当成没装
const { loadModules } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { folderKeyFor } = await import('@bridge/core/runtime/permissions.mjs');
const { _setRegistryFileForTest } = await import('../pool/accounts.mjs');
const { getAppServer } = await import('../runtime/instances.mjs');
const { CodexAppServer } = await import('../runtime/turn.mjs');
const { ensureConversation, readThreadMeta, updateThreadMeta } = await import('../codex-history.mjs');
const { claimThread } = await import('../ownership.mjs');
const { threadSetup } = await import('../agents/codex/thread-setup.mjs');
const { officialFor, anyOfficial } = await import('./official.mjs');
const { OFFICIAL_SWITCH, SECTION_IDS, renderBlocks } = await import('./sections.mjs');
const { applyPreset, presetBody, presetEligible, presetForNew, threadPreset } = await import('./turn.mjs');
const { assignFolder, createPreset, getPreset, removePreset, updatePreset } = await import('./store.mjs');
const { partsOf, toolTokensOf } = await import('./capture.mjs');
const { registerCodexPromptRoutes } = await import('./routes.mjs');
_setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));

const ctx = contextFor({ kind: 'admin', user: null });
const BODY = 'You are Codex. Be brief. Be careful.';
const table = (dir, file, version, models) => writeFileSync(path.join(dir, file), JSON.stringify({ client_version: version, models }));
table(dirs.home, 'models_cache.json', '1.0.0', [
  { slug: 'gpt-x', base_instructions: BODY },
  { slug: 'gpt-y', base_instructions: '旧字段', model_messages: { instructions_template: 'Y {{ personality }} end', instructions_variables: { personality_default: 'calm' } } },
]);
test.after(() => { try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} setTimeout(() => process.exit(process.exitCode || 0), 200); });

const BLOCKS = [[['identity', '你在 bridge 里'], ['media', '## 媒体'], ['browser', '## 浏览器']], [['custom', '## 自定义']], [['memory', '## 记忆']]];
const server = { home: dirs.home, addThreadCleanup() {} };
let seq = 0;
const newId = () => '0a0a0a0a-1111-4222-8333-' + String(++seq).padStart(12, '0');
const thread = (meta) => { const id = newId(); ensureConversation(id, ctx.codexHist, { titleHint: 't', accountId: 'local' }); updateThreadMeta(id, ctx.codexHist, meta); return id; };

test('官方正文：按型号读，带速度后缀与来源前缀的认得，同一份资料改了会重读', () => {
  assert.equal(officialFor('gpt-x').text, BODY);
  assert.equal(officialFor('gpt-y').text, 'Y calm end');
  assert.equal(officialFor('openai/gpt-x').text, BODY);
  assert.equal(officialFor('没有这个'), null);
  assert.ok(anyOfficial('没有这个').text);
  const v = officialFor('gpt-x').version;
  table(dirs.other, 'models_cache.json', '2.0.0', [{ slug: 'gpt-x', base_instructions: 'other' }]);
  assert.equal(officialFor('gpt-x', { home: dirs.other }).text, 'other', '对话所在的号优先');
  table(dirs.home, 'models_cache.json', '1.0.0', [{ slug: 'gpt-x', base_instructions: BODY + ' New.' }]);
  utimesSync(path.join(dirs.home, 'models_cache.json'), new Date(), new Date(Date.now() + 5000));
  assert.notEqual(officialFor('gpt-x').version, v, '程序版本没变、正文变了也算新版本');
  table(dirs.home, 'models_cache.json', '1.0.0', [{ slug: 'gpt-x', base_instructions: BODY }]);
  utimesSync(path.join(dirs.home, 'models_cache.json'), new Date(), new Date(Date.now() + 9000));
});

test('默认预设：说明逐字不变，不带正文，不动配置', async () => {
  const p = await applyPreset({ preset: getPreset(ctx, 'default'), sticky: false }, BLOCKS, { model: 'gpt-x', home: dirs.home, cwd: dirs.work });
  assert.equal(p.developerInstructions, '你在 bridge 里\n## 媒体\n## 浏览器\n\n## 自定义\n\n## 记忆');
  assert.equal(p.developerInstructions, renderBlocks(BLOCKS));
  assert.equal(p.baseInstructions, undefined);
  assert.deepEqual(p.config, {});
});

test('追加内容在说明之后；关掉的段不带，官方的段用配置项关', async () => {
  const preset = createPreset(ctx, { name: '追加', append: '最后一句', off: ['media', 'memory', 'cxSkills'] });
  const p = await applyPreset({ preset, sticky: false }, BLOCKS, { model: 'gpt-x', home: dirs.home, cwd: dirs.work });
  assert.equal(p.developerInstructions, '你在 bridge 里\n## 浏览器\n\n## 自定义\n\n最后一句');
  assert.deepEqual(p.config, { [OFFICIAL_SWITCH.cxSkills]: false });
  assert.equal(p.baseInstructions, undefined);
});

test('空白：正文是空串而不是不带，官方与 Bridge 的段全关', async () => {
  const preset = getPreset(ctx, 'blank');
  const p = await applyPreset({ preset, sticky: false }, BLOCKS, { model: 'gpt-x', home: dirs.home, cwd: dirs.work });
  assert.equal(p.baseInstructions, '');
  assert.equal(p.developerInstructions, '');
  assert.deepEqual(Object.values(p.config), Object.values(OFFICIAL_SWITCH).map(() => false));
  const t = await threadSetup(ctx, { cwd: dirs.work, server, model: 'gpt-x', promptPreset: 'blank' });
  assert.ok(!('developerInstructions' in t.params), '没有说明就不带这一项');
  assert.equal(t.params.baseInstructions, '');
});

test('微调：并上官方的新改动；型号换了按那个型号的正文并', () => {
  const preset = createPreset(ctx, { name: '微调', body: 'tweak', tweak: { base: { version: '0', model: 'gpt-x', text: 'You are Codex. Be brief. Be kind.' }, text: 'You are Codex. Be slow. Be kind.' } });
  assert.equal(presetBody({ preset }, { model: 'gpt-x', home: dirs.home }).text, 'You are Codex. Be slow. Be careful.');
});

test('带过自定义正文的线程改回默认：把官方正文明着带上，否则换不回来', () => {
  const def = getPreset(ctx, 'default');
  assert.equal(presetBody({ preset: def, sticky: true }, { model: 'gpt-x', home: dirs.home }).text, BODY);
  assert.ok(presetBody({ preset: def, sticky: true }, { model: '没有这个', home: dirs.home }).text, '没有这个型号的就拿别的顶上');
});

test('用哪套：会话记着的优先；新对话按点名、文件夹指派、默认；删掉的退回默认', () => {
  const a = createPreset(ctx, { name: 'A' }), b = createPreset(ctx, { name: 'B' });
  assignFolder(ctx, folderKeyFor(ctx, dirs.work), dirs.work, a.id);
  assert.equal(presetForNew(ctx, { cwd: dirs.work }).id, a.id);
  assert.equal(presetForNew(ctx, { cwd: dirs.work, requested: b.id }).id, b.id);
  assert.equal(presetForNew(ctx, { cwd: dirs.other }).id, 'default');
  const old = thread({}), mine = thread({ promptPreset: b.id, promptBody: 'custom' });
  assert.equal(threadPreset(ctx, { threadId: old, requested: b.id, cwd: dirs.work }).preset.id, 'default', '老对话不受指派与点名影响');
  assert.deepEqual([threadPreset(ctx, { threadId: mine }).preset.id, threadPreset(ctx, { threadId: mine }).sticky], [b.id, true]);
  assert.equal(threadPreset(ctx, { forkOf: mine }).preset.id, b.id);
  removePreset(ctx, b.id);
  assert.deepEqual([threadPreset(ctx, { threadId: mine }).preset.id, threadPreset(ctx, { threadId: mine }).sticky], ['default', true]);
  removePreset(ctx, a.id);
});

test('成员与分享快照不归预设管', async () => {
  const member = { ...ctx, kind: 'user', user: 'm' };
  for (const c of [member, { ...ctx, sandbox: true }, { ...ctx, snap: {} }]) {
    assert.equal(presetEligible(c), false);
    assert.equal(threadPreset(c, { requested: 'blank', cwd: dirs.work }), null);
  }
});

test('线程参数：自定义正文先在会话上记一笔再载；新对话交给建会话时记', async () => {
  const p = createPreset(ctx, { name: '重写', body: 'rewrite', text: '新正文' });
  const id = thread({ promptPreset: p.id });
  const t = await threadSetup(ctx, { cwd: dirs.work, server, threadId: id, resume: true, model: 'gpt-x' });
  assert.equal(t.params.baseInstructions, '新正文');
  assert.equal(readThreadMeta(id, ctx.codexHist).promptBody, 'custom');
  const n = await threadSetup(ctx, { cwd: dirs.work, server, model: 'gpt-x', promptPreset: p.id });
  assert.deepEqual([n.preset.record, n.preset.body], [p.id, 'custom']);
  updatePreset(ctx, p.id, { body: 'official' });
  const back = await threadSetup(ctx, { cwd: dirs.work, server, threadId: id, resume: true, model: 'gpt-x' });
  assert.equal(back.params.baseInstructions, BODY);
});

test('换正文：不一样才卸下；有后台命令或子智能体在跑、有轮在跑就先不换', async () => {
  const s = new CodexAppServer({ id: 'body-test', home: dirs.home, inherit: 'pool' });
  const asked = [];
  let terminals = [], kids = [];
  s.request = async (method) => {
    asked.push(method);
    if (method === 'thread/backgroundTerminals/list') return { data: terminals };
    if (method === 'thread/list') return { data: kids };
    return {};
  };
  const id = newId(), want = (text) => ({ params: { baseInstructions: text } });
  const { bodyKey } = await import('./body-key.mjs');
  const load = (text) => { s.loadedThreads.add(id); s.threadBody.set(id, bodyKey(text)); asked.length = 0; };
  load('a');
  await s.unloadIfStale(id, want('a')); await s.unloadIfStale(id, { params: {} });
  assert.deepEqual(asked, []);
  await s.unloadIfStale(id, want('b'));
  assert.equal(s.loadedThreads.has(id), false);
  load(undefined);
  await s.unloadIfStale(id, want(''));
  assert.equal(s.loadedThreads.has(id), false, '没带正文与空正文不是一回事');
  load('a'); terminals = [{ id: 't' }];
  await s.unloadIfStale(id, want('b'));
  assert.ok(s.loadedThreads.has(id) && !asked.includes('thread/unsubscribe'));
  terminals = []; kids = [{ id: 'kid' }]; s.runningThreads.add('kid'); load('a');
  await s.unloadIfStale(id, want('b'));
  assert.ok(s.loadedThreads.has(id));
  s.runningThreads.clear(); s.turns.set(id, {}); load('a');
  await s.unloadIfStale(id, want('b'));
  assert.deepEqual([s.loadedThreads.has(id), asked.length], [true, 0]);
});

test('截到的请求：按标签认段，占位与最后那句话不算内容', () => {
  const msg = (role, ...t) => ({ type: 'message', role, content: t.map((text) => ({ type: 'input_text', text })) });
  const parts = partsOf({ instructions: '', input: [
    msg('developer', '[[bridge:body]]'), msg('developer', '[[bridge:notes]]', '<permissions instructions>\np'), msg('developer', '<multi_agent_mode>m', '<没见过>'),
    msg('user', '# AGENTS.md instructions for X', '<environment_context>e'), msg('user', '.'),
  ] });
  assert.deepEqual(parts.map((p) => p.id), ['body', 'notes', 'cxPermissions', 'cxAgents', 'cxOther', 'cxProject', 'cxEnvironment']);
  // 工具清单：老型号在 tools 里，新型号在 input 的 additional_tools 项里，两边都要算到
  const tools = [{ type: 'function', name: 'exec', description: 'x'.repeat(4000) }];
  const inTools = toolTokensOf({ tools, input: [msg('user', '.')] }), inInput = toolTokensOf({ input: [{ type: 'additional_tools', tools }, msg('user', '.')] });
  assert.ok(inTools > 1000 && Math.abs(inTools - inInput) < 50, `${inTools} / ${inInput}`);
});

const routes = new Map();
let who = { kind: 'admin', user: null };
registerCodexPromptRoutes({ on: (m, p, fn) => routes.set(m + ' ' + p, fn) }, { identify: () => who });
async function call(method, sub, body, query = '') {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method, headers: {} });
  let code = 0, out = '';
  const res = { writeHead: (c) => { code = c; }, end: (s) => { out = s; } };
  await routes.get(method + ' /api/codex/prompt-presets' + sub)(req, res, new URL('http://x/' + (query ? '?' + query : '')));
  return { code, ...JSON.parse(out) };
}

test('接口：老对话能换预设，别人的会话与不存在的不能；官方附加说明取不到时照样有预览', async (t) => {
  const s = getAppServer('local');
  s.ensureStarted = async () => { throw new Error('测试里不起进程'); };
  t.after(() => { delete s.ensureStarted; });
  const list = await call('GET', '');
  assert.equal(list.code, 200, list.error);
  assert.deepEqual(list.sections.map((x) => x.id), SECTION_IDS);
  const { preset } = await call('POST', '/create', { name: '接口' });
  assert.equal((await call('POST', '/save', { id: preset.id, patch: { body: 'rewrite', text: '接口正文' }, baseAt: preset.at })).code, 200);
  const id = thread({});
  claimThread(ctx, id, 'local');
  assert.equal((await call('GET', '/pick', undefined, 'session=' + id)).current, 'default');
  assert.equal((await call('POST', '/session', { session: id, preset: preset.id })).code, 200);
  assert.equal(readThreadMeta(id, ctx.codexHist).promptPreset, preset.id);
  const pick = await call('GET', '/pick', undefined, 'session=' + id);
  assert.equal(pick.current, preset.id);
  assert.ok(pick.presets.every((p) => p.ok));
  assert.ok((await call('POST', '/session', { session: newId(), preset: preset.id })).code >= 400);
  assert.equal((await call('GET', '/pick', undefined, 'project=projectless')).code, 200);
  assert.equal((await call('GET', '/official', undefined, 'model=gpt-x')).text, BODY);
  assert.notEqual((await call('GET', '/official')).code, 400, '不带型号时按默认型号查');
  const v = await call('POST', '/preview', { id: preset.id, model: 'gpt-x', cwd: dirs.work });
  assert.equal(v.code, 200);
  assert.equal(v.partsMissing, true);
  assert.equal(v.segs[0].text, '接口正文');
  who = { kind: 'user', user: 'm' };
  assert.ok((await call('GET', '')).code >= 400);
});
