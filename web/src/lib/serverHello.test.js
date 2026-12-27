import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askBridge } from './serverHello.js';

const answer = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('不带登录信息去问', async () => {
  let seen;
  const r = await askBridge('https://bridge.example.com', { fetch: async (url, o) => { seen = { url, ...o }; return new Response('{"kind":"none"}', { status: 401 }); } });
  assert.equal(r, 'ok');
  assert.equal(seen.url, 'https://bridge.example.com/api/auth');
  assert.equal(seen.credentials, 'omit');
  assert.equal(seen.headers, undefined);
});

test('是 Bridge 才算数：没登录的 401 也是，别的网站不是', async () => {
  assert.equal(await askBridge('x', { fetch: answer({ kind: 'none' }, 401) }), 'ok');
  assert.equal(await askBridge('x', { fetch: answer({ agents: ['claude'] }) }), 'ok');
  assert.equal(await askBridge('x', { fetch: answer('<html>路由器</html>') }), 'other');
  assert.equal(await askBridge('x', { fetch: answer({ ok: true }) }), 'other');
  assert.equal(await askBridge('x', { fetch: answer('null') }), 'other');
});

test('服务器停着，隧道或代理代答的 5xx：说连不上，不说它不是 Bridge', async () => {
  assert.equal(await askBridge('x', { fetch: answer('<html>Bad gateway</html>', 502) }), 'lost');
  assert.equal(await askBridge('x', { fetch: answer({ error: 'starting' }, 503) }), 'lost');
});

test('连不上、一直不答都算连不上', async () => {
  assert.equal(await askBridge('x', { fetch: async () => { throw new TypeError('failed'); } }), 'lost');
  const never = (_, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
  assert.equal(await askBridge('x', { fetch: never, ms: 20 }), 'lost');
});

// 控制器里有响应式状态，node 里跑不起来：看源码里的先后。先写后问的话，填错一次就丢掉原来的连接
test('旧外壳换地址：问过了才写下来，不带令牌', () => {
  const src = readFileSync(new URL('./settings/common.svelte.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export function createServerAddress'), src.indexOf('export function createServerInfo'));
  assert.ok(body.indexOf('askBridge(') > 0 && body.indexOf('askBridge(') < body.indexOf('setServerBase('));
  assert.doesNotMatch(body, /getToken|Authorization/);
});
