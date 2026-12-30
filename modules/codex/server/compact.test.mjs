// 上下文窗口与压缩线的换算；压缩线变了的线程要卸下重载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cx-compact-'));
const home = path.join(tmp, 'home'), bare = path.join(tmp, 'bare');
for (const d of [home, bare]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { CODEX_HOME: bare, BRIDGE_DATA_ROOT: path.join(tmp, 'data') });
const models = [
  { slug: 'gpt-a', context_window: 272_000, max_context_window: 872_000, effective_context_window_percent: 95 },
  { slug: 'gpt-small', context_window: 100_000, max_context_window: 128_000, effective_context_window_percent: 95 },
  { slug: 'gpt-line', context_window: 272_000, auto_compact_token_limit: 200_000 },
];
for (const d of [home, bare]) writeFileSync(path.join(d, 'models_cache.json'), JSON.stringify({ models }));
writeFileSync(path.join(home, 'config.toml'), 'model_provider = "openai"\nmodel_context_window = 872_000\n\n[x]\nmodel_context_window = 5\n');
const { compactLimitFor, windowOf } = await import('./compact.mjs');
const { cleanBehavior, behaviorThreadParams } = await import('./settings.mjs');
const { CodexAppServer } = await import('./runtime/turn.mjs');
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('窗口：号的配置选了最大窗口就按它，超过型号上限的夹住；没写的按资料表；速度档后缀不影响', () => {
  assert.deepEqual(windowOf('gpt-a', { home }), { window: 828_400, compactAt: 784_800 });
  assert.deepEqual(windowOf('gpt-a@fast', { home }), { window: 828_400, compactAt: 784_800 });
  assert.deepEqual(windowOf('gpt-small', { home }), { window: 121_600, compactAt: 115_200 });
  assert.deepEqual(windowOf('gpt-a', { home: bare }), { window: 258_400, compactAt: 244_800 });
  assert.equal(windowOf('gpt-line', { home: bare }).compactAt, 200_000);
});

test('压缩线：没拖过、拖到默认点及以右都不带；往左按比例', () => {
  for (const f of [null, undefined, 1, 0.99, 0.948]) assert.equal(compactLimitFor(f, 'gpt-a', { home }), null, String(f));
  assert.equal(compactLimitFor(0.5, 'gpt-a', { home }), 414_200);
  // 比例全局一个：大窗口上拖到底，换到小窗口型号不能跟着低到装不下系统提示词
  assert.equal(compactLimitFor(0.13, 'gpt-a', { home }), 107_692);
  assert.equal(compactLimitFor(0.02, 'gpt-a', { home }), 100_000);
  assert.equal(compactLimitFor(0.13, 'gpt-small', { home }), 72_960);
  assert.equal(cleanBehavior({ compactFrac: 0.5 }).compactFrac, 0.5);
  for (const v of [1, 0, '0.5', null]) assert.equal(cleanBehavior({ compactFrac: v }).compactFrac, null);
  assert.equal(behaviorThreadParams({ compactFrac: 0.5 }).compactFrac, 0.5);
});

test('已载着的线程：压缩线和载入时不一样才卸下；没说要多少的（只借参数的操作）不动', async () => {
  const s = new CodexAppServer({ id: 'compact-test', home, inherit: 'pool' });
  s.request = async (m) => (m === 'thread/backgroundTerminals/list' || m === 'thread/list' ? { data: [] } : {});
  const load = (limit) => { s.loadedThreads.add('t'); s.threadCompact.set('t', limit); };
  load(null);
  await s.unloadIfStale('t', { params: {}, compactLimit: null }); await s.unloadIfStale('t', { params: {} }); await s.unloadIfStale('t', null);
  assert.equal(s.loadedThreads.has('t'), true);
  await s.unloadIfStale('t', { params: {}, compactLimit: 200_000 });
  assert.equal(s.loadedThreads.has('t'), false);
  load(200_000);
  await s.unloadIfStale('t', { params: {}, compactLimit: null });
  assert.equal(s.loadedThreads.has('t'), false);
});
