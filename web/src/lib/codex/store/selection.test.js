// 编译实际 store，控制历史、实时事件的到达顺序，并检查发给 startChat 的参数。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileModule } from 'svelte/compiler';

const root = mkdtempSync(join(tmpdir(), 'cx-selection-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'codex/store'), { recursive: true });
const put = (name, code) => writeFileSync(join(root, name), code);
const load = (name) => import(pathToFileURL(join(root, name)).href);
put('package.json', '{"type":"module"}');
for (const name of ['state', 'catalog', 'sessions', 'run']) {
  const filename = name + '.svelte.js';
  const source = readFileSync(new URL(filename, import.meta.url), 'utf8');
  const { js } = compileModule(source, { filename, generate: 'client' });
  put('codex/store/' + filename, js.code.replaceAll('svelte/internal/client', import.meta.resolve('svelte/internal/client')));
}
for (const name of ['codex/turns.js', 'speedTier.js']) {
  put(name, `export * from '${new URL('../../' + name, import.meta.url).href}';`);
}
put('state.svelte.js', 'export const me = {}, caps = {}, ui = {};');
put('caps.js', 'export const codexCapabilities = () => null;');
put('i18n.js', 'export const t = String, tr = String;');
put('api.js', 'export const api = {};');
put('bus.js', 'export let emit; export const busOn = fn => { emit = fn; };');
put('notices.svelte.js', 'export const noticeSessionSeen = () => {};');
put('dock.svelte.js', 'export const noteCodexAgentBrowser = () => {};');
put('fsSync.svelte.js', 'export const noteFsChange = () => {};');
put('codex/settings-logic.js', 'export const visibleCodexAccounts = () => [];');
put('codex/feedback.js', 'export const haptic = () => {}, processHaptic = haptic, resetProcessHaptic = haptic, chime = haptic;');
put('codex/motion.js', 'export const reduced = () => false;');
put('codex/prefs.svelte.js', 'export const codexPrefs = { splitUltra: false };');
put('codex/store/warm.js', 'export const prewarm = () => {}, prewarmUsed = prewarm;');
put('codex/api.js', 'export const codexApi = { turns: async () => ({}), usage: async () => ({}) };');
put('sse.js', `
  export let sent, stream;
  export function startChat(data, handlers) { sent = data; stream = handlers; return {}; }
  export async function resumeActive(handlers) { stream = handlers; return {}; }
`);

const { codex, threadOf } = await load('codex/store/state.svelte.js');
const { openThread, newThread } = await load('codex/store/sessions.svelte.js');
const { selectModel, settleSelection, powerOf } = await load('codex/store/catalog.svelte.js');
const { codexPrefs } = await load('codex/prefs.svelte.js');
const { send, resumeAll, watchBus } = await load('codex/store/run.svelte.js');
const { codexApi } = await load('codex/api.js');
const sse = await load('sse.js');
const bus = await load('bus.js');
watchBus();
const model = 'gpt-6.3-astra';
const selection = (effort) => ({ model, effort, serviceTier: effort === 'persistent' ? 'fast' : null });
const history = (effort) => ({ last: selection(effort) });
const models = { merged: [{ id: model, serviceTiers: [{ id: 'priority' }],
  supportedReasoningEfforts: ['high', 'persistent'].map(effort => ({ effort })) }] };
codex.models = models;

test('High 历史迟到只填自己的缓存，当前会话保持 Persistent，发送也一致', async () => {
  const slow = Promise.withResolvers();
  codexApi.session = id => id === 'A' ? slow.promise : history('persistent');
  const a = openThread('A');
  await openThread('B');
  slow.resolve(history('high'));
  await a;
  assert.equal(threadOf('A').last.effort, 'high');
  assert.equal(codex.effort, 'persistent');
  assert.equal(send('测试'), true);
  assert.equal(sse.sent.codexEffort, 'persistent');
  assert.equal(sse.sent.codexServiceTier, 'fast');
  await openThread('A');
  assert.equal(codex.effort, 'high');
});

test('同一会话两次加载乱序，旧结果不能回滚新结果', async () => {
  const slow = Promise.withResolvers();
  codexApi.session = () => slow.promise;
  const old = openThread('C');
  codexApi.session = () => history('persistent');
  await openThread('C');
  slow.resolve(history('high'));
  await old;
  assert.equal(threadOf('C').last.effort, 'persistent');
  assert.equal(codex.effort, 'persistent');
});

test('加载中手动调档，切走再回来和刷新目录都保留，发送后续改不被本轮回执覆盖', async () => {
  codexApi.session = () => history('high');
  const loading = openThread('D');
  selectModel({ effort: 'persistent' });
  await loading;
  newThread();
  selectModel({ effort: 'high' });
  await openThread('D');
  settleSelection();
  assert.equal(codex.effort, 'persistent');
  assert.equal(send('测试'), true);
  assert.equal(sse.sent.codexEffort, 'persistent');
  selectModel({ effort: 'high' });
  sse.stream.onEvent({ type: 'session', sessionId: 'D', ...selection('persistent') });
  assert.equal(codex.effort, 'high');
  assert.equal(threadOf('D').last.effort, 'persistent');
});

test('接回在跑的轮，历史晚到和重放都不覆盖较新的配置', async () => {
  codexApi.active = async () => ({ runs: [{ sessionId: 'E' }] });
  await resumeAll();
  sse.stream.onEvent({ type: 'session', sessionId: 'E', ...selection('persistent') });
  codexApi.session = () => history('high');
  await openThread('E');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(threadOf('E').loaded, true);
  assert.equal(codex.effort, 'persistent');
  bus.emit({ type: 'codex.config', sessionId: 'E', effort: 'high' });
  sse.stream.onEvent({ type: 'session', sessionId: 'E', ...selection('persistent') });
  assert.equal(codex.effort, 'high');
  assert.equal(threadOf('E').last.effort, 'high');
});

test('加载前直接发送由服务端沿用原会话，晚到的会话事件不改新对话', async () => {
  codexApi.session = () => history('persistent');
  const loading = openThread('F');
  assert.equal(send('测试'), true);
  for (const k of ['codexModel', 'codexEffort', 'codexUltra', 'codexServiceTier']) assert.equal(sse.sent[k], undefined);
  await loading;
  newThread();
  selectModel({ effort: 'high' });
  sse.stream.onEvent({ type: 'session', sessionId: 'F', ...selection('persistent') });
  assert.equal(codex.effort, 'high');
  assert.equal(threadOf('F').last.effort, 'persistent');
});

test('型号目录晚于历史时恢复该会话的设置', async () => {
  codex.models = { merged: [] };
  codexApi.session = () => history('persistent');
  await openThread('G');
  codex.models = models;
  settleSelection();
  assert.equal(codex.effort, 'persistent');
});

test('慢请求期间切到新对话，旧历史不修改新对话的选项', async () => {
  codexApi.session = () => history('high');
  const loading = openThread('H');
  newThread();
  selectModel({ model, effort: 'persistent', speed: 'fast' });
  await loading;
  assert.equal(codex.effort, 'persistent');
  assert.equal(codex.speed, 'fast');
});

test('本轮回执只消耗发送时的选择，之后可以正常接收远端档位', async () => {
  codexApi.session = () => history('high');
  await openThread('I');
  selectModel({ effort: 'persistent' });
  assert.equal(send('测试'), true);
  sse.stream.onEvent({ type: 'session', sessionId: 'I', ...selection('persistent') });
  assert.equal(threadOf('I').pendingSelection, null);
  bus.emit({ type: 'codex.config', sessionId: 'I', effort: 'high' });
  assert.equal(codex.effort, 'high');
});

const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const full = { ...models.merged[0], ultraBase: 'xhigh', supportedReasoningEfforts: levels.map(effort => ({ effort })) };
test('开关可逆，老会话按账号基础档拆开，不覆盖原生选项', async () => {
  codex.models = { merged: [full] };
  codexApi.session = () => history('ultra');
  await openThread('native');
  assert.equal(powerOf().effort, 'ultra');
  codexPrefs.splitUltra = true;
  assert.deepEqual(powerOf(), { split: true, checked: true, effort: 'xhigh', efforts: levels.filter(e => e !== 'ultra') });
  codex.models = { merged: [{ ...full, ultraBase: 'max' }] };
  assert.equal(powerOf().effort, 'max');
  codexPrefs.splitUltra = false;
  assert.equal(powerOf().effort, 'ultra');
  assert.equal(powerOf().split, false);
  assert.equal(send('测试'), true);
  assert.equal(sse.sent.codexEffort, 'ultra');
  assert.equal(sse.sent.codexUltra, false);
});

test('拆分后所有基础档、速度、持续执行可组合，未确认选择不被重放覆盖', async () => {
  codexPrefs.splitUltra = true;
  codex.models = { merged: [full, { ...models.merged[0], id: 'other' }] };
  codexApi.session = () => ({ last: { ...selection('persistent'), ultra: true } });
  await openThread('split');
  assert.equal(powerOf().checked, true);
  selectModel({ ultra: false });
  assert.equal(powerOf().effort, 'persistent');
  selectModel({ ultra: true });
  for (const effort of levels.filter(e => e !== 'ultra')) {
    selectModel({ effort });
    settleSelection();
    assert.equal(powerOf().effort, effort);
    assert.equal(powerOf().checked, true);
  }
  assert.equal(send('测试'), true);
  assert.deepEqual([sse.sent.codexEffort, sse.sent.codexUltra, sse.sent.codexServiceTier], ['persistent', true, 'fast']);
  selectModel({ ultra: false });
  sse.stream.onEvent({ type: 'session', sessionId: 'split', ...selection('persistent'), ultra: true });
  assert.equal(powerOf().checked, false);
  selectModel({ ultra: true, effort: 'max' });
  codexPrefs.splitUltra = false;
  assert.equal(powerOf().checked, false);
  assert.equal(powerOf().effort, 'max');
  codexPrefs.splitUltra = true;
  selectModel({ model: 'other' });
  assert.equal(powerOf().split, false);
  assert.equal(powerOf().checked, false);
  selectModel({ model });
  assert.equal(powerOf().checked, false);
});

test('通用新线程不沿用上次项目，首轮认领时工作目录随会话保存', () => {
  newThread({ projectId: 'p1' });
  assert.equal(codex.projectId, 'p1');
  newThread();
  assert.equal(codex.projectId, '');
  assert.equal(send('项目外对话'), true);
  assert.equal(sse.sent.codexProjectId, 'projectless');
  sse.stream.onEvent({ type:'session', sessionId:'outside', workspacePath:'/chat/a' });
  assert.equal(threadOf('outside').workspacePath, '/chat/a');
  assert.equal(codex.sessions.find(s => s.id === 'outside').projectId, 'projectless');
});
