import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setRegistryFileForTest } from '../pool/accounts.mjs';
import { _setHostFactoryForTest } from '../pool/hosts.mjs';
import { library, recall, clearSnapshot } from './memory-library.mjs';
import { draftMemory, memoryForThread, resolveMemory, chatPrefs, editChatMemory, memoryGuard, serializeMemory, syncGeneration, withMemories } from './host-memory.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cx-host-'));
  _setRegistryFileForTest(path.join(root, 'accounts.json'));
  const calls = [];
  const server = {
    readyAt: 0, subscribe() {}, ensureStarted() {},
    async request(method, params) {
      if (method === 'config/read') return { config: { features: { memories: true } } };
      if (method === 'thread/memoryMode/set') calls.push(params.mode);
      return {};
    },
  };
  _setHostFactoryForTest(() => server);
  t.after(() => { _setHostFactoryForTest(null); rmSync(root, { recursive: true, force: true }); });
  return { root, calls, server };
}

test('同一主机两个目录、新旧格式合并去重；先备份、保留原件，清除后不从备份复活', t => {
  const { root } = fixture(t);
  const homes = new Map();
  for (const [id, version] of [['a', 'memories'], ['b', 'memories_v2']]) {
    const home = path.join(root, id);
    homes.set(home, id);
    const folder = path.join(home, version);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'memory_summary.md'), 'Shared note\n\nUnique ' + id);
    writeFileSync(path.join(folder, 'raw_memories.md'), 'raw');
    writeFileSync(path.join(home, 'auth.json'), 'not a memory');
  }
  const blocks = library(homes);
  assert.deepEqual(blocks.map(b => b.text), ['Shared note', 'Unique a', 'Unique b']);
  const backup = path.join(root, 'memory-before-merge.json');
  assert.equal(JSON.parse(readFileSync(backup)).length, 2);
  assert.equal(readFileSync(path.join(root, 'a/memories/memory_summary.md'), 'utf8'), 'Shared note\n\nUnique a');
  assert.equal(recall(blocks, '/b', 'notes', 7), 'Shared ');
  assert.deepEqual(library(new Map()), []);
  clearSnapshot();
  assert.equal(existsSync(backup), false);
});

test('关闭时不读共享资料；成员和模型中心无权注入主机记忆', async () => {
  const ctx = { 'bridge.memory': { value: 'project' } };
  for (const mode of [await memoryForThread({ kind: 'user' }, {}, 't', false),
    await memoryForThread({ kind: 'admin' }, {}, 't', true),
    resolveMemory({ enabled: true }, { use: 'off' })]) {
    assert.equal(mode.use, false);
    assert.equal(withMemories(ctx, mode, '/', '', () => assert.fail()), ctx);
  }
  const applied = withMemories(ctx, { use: true }, '/', '', () => [{ text: 'hello', summary: true }]);
  assert.equal(applied['bridge.memory'].value, 'project');
  assert.match(applied['bridge.codexMemories'].value, /hello/);
});

test('会话偏好随线程迁移，恢复跟随后保留其他会话；总开关优先', async t => {
  const { server, calls } = fixture(t);
  await editChatMemory(server, 'one', { use: 'off', generate: 'on' });
  assert.deepEqual(chatPrefs('one'), { use: 'off', generate: 'on' });
  assert.equal(resolveMemory({ enabled: false }, chatPrefs('one')).generate, false);
  assert.equal(chatPrefs('two').use, 'inherit');
  await editChatMemory(server, 'one', { generate: 'off' });
  await editChatMemory(server, 'one', { use: 'inherit', generate: 'inherit' });
  assert.deepEqual(calls, ['disabled', 'enabled']);
  await assert.rejects(editChatMemory(server, 'one', { use: 1 }), { status: 400 });
  assert.throws(() => chatPrefs('../x'));
});

test('总开关暂停、恢复已加载的对话，统一网页搜索排除后不再次启用', async t => {
  const { server, calls } = fixture(t);
  const mode = { managed: true, enabled: true, generate: true, allowTools: false };
  await syncGeneration(server, 'one', { ...mode, enabled: false, generate: false });
  await syncGeneration(server, 'one', mode);
  const guarded = memoryGuard(server, mode, { onSession() {}, onTool() {} });
  guarded.onSession('one');
  guarded.onTool({ kind: 'bridge_tool', namespace: 'bridge_search' });
  guarded.onTool({ kind: 'web_search' });
  await serializeMemory(() => {});
  assert.deepEqual(calls, ['disabled', 'enabled', 'disabled']);
  assert.equal((await editChatMemory(server, 'one')).effective.generate, false);
  await assert.rejects(editChatMemory(server, 'one', { generate: 'on' }), { status: 409 });
});

test('首轮前关闭记忆不引用旧内容，线程分配后仍然生效', async t => {
  const { server } = fixture(t);
  assert.equal(draftMemory({ use: 'not-valid', generate: 'on' }), null);
  const initial = draftMemory({ use: 'off', generate: 'off' });
  const mode = { ...resolveMemory({ enabled: true }, initial), initial, managed: true };
  assert.equal(mode.generate, false);
  assert.equal(withMemories(null, mode, '/', 'hello', () => assert.fail()), null);
  memoryGuard(server, mode, { onSession() {} }).onSession('first');
  assert.deepEqual(chatPrefs('first'), initial);
});
