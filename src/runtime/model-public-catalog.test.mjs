// 公开模型目录的拉取与缓存：碰到没见过的模型才拉、拉过的快照内不重拉、落盘重启可用、失败冷却、只拉成一份时合并。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initPublicCatalog, ensurePublicKnown, onPublicCatalogUpdate, publicCatalogStatus, _resetPublicCatalogForTest } from './model-public-catalog.mjs';
import { guessModel } from '../model-knowledge/knowledge.mjs';

const OR = { data: [{ id: 'z-ai/glm-9.1', context_length: 1048576, top_provider: { max_completion_tokens: 131072 },
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  reasoning: { mandatory: true, supported_efforts: ['low', 'high'], default_effort: 'high' } }] };
const MD = {
  zhipuai: { models: { 'glm-9.1': { id: 'glm-9.1', limit: { context: 1000000, output: 131072 }, modalities: { input: ['text', 'image'], output: ['text'] }, reasoning: true } } },
  other: { models: { 'only-md-1': { id: 'only-md-1', limit: { context: 32768, output: 4096 }, modalities: { input: ['text'], output: ['text'] } } } },
};

function fakeFetch({ fail = [] } = {}) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    if (fail.some((s) => url.includes(s))) return new Response('nope', { status: 503 });
    return new Response(JSON.stringify(url.includes('openrouter') ? OR : MD), { status: 200 });
  };
  f.calls = calls;
  return f;
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pubcat-'));

test('同步路径：第一次碰到没见过的模型先按老办法猜、后台拉一次，拉回来通知订阅方，之后就准了', async () => {
  const dir = tmp(), f = fakeFetch();
  _resetPublicCatalogForTest({ dir, fetch: f });
  initPublicCatalog();
  const updated = new Promise((res) => { const off = onPublicCatalogUpdate((found) => { off(); res(found); }); });
  assert.equal(guessModel('glm-9.1', { protocol: 'openai' }).source.contextWindow, 'default');
  assert.deepEqual(await updated, ['glm-9.1']);
  assert.equal(f.calls.length, 2);
  const g = guessModel('glm-9.1', { protocol: 'openai' });
  assert.deepEqual([g.contextWindow, g.vision, g.source.contextWindow], [1_000_000, true, 'public']);
  // 快照还新：再碰到别的没收录的不重拉，记进 missed
  guessModel('still-unknown-3b', { protocol: 'openai' });
  assert.equal(await ensurePublicKnown(['another-unknown-7b']), false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(f.calls.length, 2);
  assert.ok(publicCatalogStatus().missed >= 2);
  // 落盘：换个进程状态重新读，不联网也认得
  const f2 = fakeFetch();
  _resetPublicCatalogForTest({ dir, fetch: f2 });
  initPublicCatalog();
  assert.equal(guessModel('glm-9.1', { protocol: 'openai' }).contextWindow, 1_000_000);
  assert.equal(await ensurePublicKnown(['still-unknown-3b']), false);   // 记过没收录、快照也新
  assert.equal(f2.calls.length, 0);
});

test('异步入口：ensurePublicKnown 等拉完再回；型号表认得的、非对话模型不触发', async () => {
  const f = fakeFetch();
  _resetPublicCatalogForTest({ dir: tmp(), fetch: f });
  initPublicCatalog();
  assert.equal(await ensurePublicKnown(['claude-opus-5-5', 'glm-5.4', 'whisper-1', 'text-embedding-3-large']), false);
  assert.equal(f.calls.length, 0);
  assert.equal(await ensurePublicKnown(['z-ai/glm-9.1']), true);
  assert.equal(f.calls.length, 2);
  assert.equal(guessModel('z-ai/glm-9.1', { protocol: 'openai' }).contextWindow, 1_000_000);
});

test('拉失败：冷却期内不重试；只拉成一份时用那一份', async () => {
  const bad = fakeFetch({ fail: ['openrouter', 'models.dev'] });
  _resetPublicCatalogForTest({ dir: tmp(), fetch: bad });
  initPublicCatalog();
  assert.equal(await ensurePublicKnown(['glm-9.1']), false);
  assert.equal(bad.calls.length, 2);
  assert.equal(await ensurePublicKnown(['glm-9.1']), false);
  assert.equal(bad.calls.length, 2, '冷却期内不再拉');

  const half = fakeFetch({ fail: ['openrouter'] });
  _resetPublicCatalogForTest({ dir: tmp(), fetch: half });
  initPublicCatalog();
  assert.equal(await ensurePublicKnown(['only-md-1']), true);
  assert.equal(guessModel('only-md-1', { protocol: 'openai' }).contextWindow, 32_768);
});

test('关掉联网（BRIDGE_PUBLIC_CATALOG=0 的效果）：只用缓存、不拉', async () => {
  const f = fakeFetch();
  _resetPublicCatalogForTest({ dir: tmp(), fetch: f, enabled: false });
  initPublicCatalog();
  guessModel('glm-9.1', { protocol: 'openai' });
  assert.equal(await ensurePublicKnown(['glm-9.1']), false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(f.calls.length, 0);
});
