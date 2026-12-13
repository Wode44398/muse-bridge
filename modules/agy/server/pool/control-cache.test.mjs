import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-ctlcache-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.AGY_OAUTH_CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.AGY_OAUTH_CLIENT_SECRET = 'test-client-secret';

const cache = await import('./control-cache.mjs');
const accountsMod = await import('./accounts.mjs');
const upstreamMod = await import('./upstream.mjs');

after(() => {
  upstreamMod._resetUpstreamForTest();
  rmSync(tmp, { recursive: true, force: true });
});

test('控制面缓存：只认 loadCodeAssist / fetchAvailableModels，按号 + 请求体分键，只收 200 的 JSON，过期就不给', () => {
  cache._resetControlCacheForTest();
  assert.equal(cache.controlCacheKind('/v1internal:loadCodeAssist'), 'loadCodeAssist');
  assert.equal(cache.controlCacheKind('/v1internal:fetchAvailableModels?x=1'), 'fetchAvailableModels');
  assert.equal(cache.controlCacheKind('/v1internal:streamGenerateContent?alt=sse'), '');
  assert.equal(cache.controlCacheKey({ kind: 'loadCodeAssist', path: '/p', authHeader: '', body: Buffer.from('{}') }), '', '没有凭据不缓存');

  const k1 = cache.controlCacheKey({ kind: 'loadCodeAssist', path: '/v1internal:loadCodeAssist', authHeader: 'Bearer a', body: Buffer.from('{"x":1}') });
  const k2 = cache.controlCacheKey({ kind: 'loadCodeAssist', path: '/v1internal:loadCodeAssist', authHeader: 'Bearer b', body: Buffer.from('{"x":1}') });
  const k3 = cache.controlCacheKey({ kind: 'loadCodeAssist', path: '/v1internal:loadCodeAssist', authHeader: 'Bearer a', body: Buffer.from('{"x":2}') });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);

  assert.equal(cache.storeControlCache(k1, 'loadCodeAssist', { status: 429, headers: [], text: '{}' }), false);
  assert.equal(cache.storeControlCache(k1, 'loadCodeAssist', { status: 200, headers: [], text: '<html>' }), false);
  assert.equal(cache.storeControlCache(k1, 'loadCodeAssist', { status: 200, headers: [['content-type', 'application/json']], text: '{"ok":1}' }, 1000), true);
  assert.equal(cache.readControlCache(k2, 1000), null);
  assert.equal(cache.readControlCache(k1, 1000 + 60_000).text, '{"ok":1}');
  assert.equal(cache.readControlCache(k1, 1000 + 11 * 60_000), null, 'loadCodeAssist 留 10 分钟');

  const km = cache.controlCacheKey({ kind: 'fetchAvailableModels', path: '/v1internal:fetchAvailableModels', authHeader: 'Bearer a', body: Buffer.from('{}') });
  cache.storeControlCache(km, 'fetchAvailableModels', { status: 200, headers: [], text: '{"models":{}}' }, 0);
  assert.ok(cache.readControlCache(km, 2 * 60_000));
  assert.equal(cache.readControlCache(km, 4 * 60_000), null, '模型目录带额度，只留 3 分钟');
});

test('上游代理：同一个号几分钟内再问 loadCodeAssist / fetchAvailableModels 不再去 Google，换号、出错不吃缓存', async () => {
  upstreamMod._resetUpstreamForTest();
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts.json'));
  const seen = [];
  let failNext = false;
  upstreamMod._setUpstreamFetchForTest(async (url, init) => {
    const u = new URL(String(url));
    seen.push({ path: u.pathname, auth: init?.headers?.authorization || '' });
    if (failNext) { failNext = false; return new Response('{"error":{}}', { status: 503, headers: { 'content-type': 'application/json' } }); }
    if (u.pathname.includes('loadCodeAssist')) {
      return new Response(JSON.stringify({ cloudaicompanionProject: 'p-1', currentTier: { id: 'free-tier' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ models: { 'gemini-x': {} } }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const base = await upstreamMod.ensureAgyUpstream();
  const ask = (p, auth, body = '{"metadata":{}}') => fetch(`${base}/v1internal:${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body,
  });

  const r1 = await ask('loadCodeAssist', 'Bearer host-1');
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).cloudaicompanionProject, 'p-1');
  const r2 = await ask('loadCodeAssist', 'Bearer host-1');
  assert.equal((await r2.json()).cloudaicompanionProject, 'p-1');
  assert.equal(seen.filter((x) => x.path.includes('loadCodeAssist')).length, 1, '第二次命中缓存');

  await (await ask('loadCodeAssist', 'Bearer host-2')).text();
  assert.equal(seen.filter((x) => x.path.includes('loadCodeAssist')).length, 2, '令牌换了（换号 / 续期）就是另一把键');

  failNext = true;
  const bad = await ask('fetchAvailableModels', 'Bearer host-1');
  assert.equal(bad.status, 503);
  await bad.text();
  await (await ask('fetchAvailableModels', 'Bearer host-1')).text();
  await (await ask('fetchAvailableModels', 'Bearer host-1')).text();
  assert.equal(seen.filter((x) => x.path.includes('fetchAvailableModels')).length, 2, '报错不进缓存，下一次照常去问，再下一次才命中');
  assert.ok(upstreamMod.agyUpstreamStatus().controlCache.hits >= 2);
});
