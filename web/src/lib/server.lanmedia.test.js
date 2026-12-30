// 安卓壳的局域网图片代理：一张图失败不等于线路不通。真的 server.js + 假的 <img> 探测。
import test from 'node:test';
import assert from 'node:assert/strict';

const LAN = 'http://192.168.1.5:8787', TUNNEL = 'https://tunnel.test', APP = 'https://appassets.androidplatform.net';
const mem = new Map([['bridge-server', TUNNEL], ['bridge-server-lan', LAN]]);
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.location = { hostname: 'appassets.androidplatform.net', origin: APP, pathname: '/app/index.html', search: '', href: APP + '/app/index.html' };
globalThis.window = { addEventListener() {}, AndroidStore: { hasLanProxy: () => true } };
globalThis.document = { hidden: false, addEventListener() {} };
globalThis.fetch = async (u) => (String(u).startsWith(LAN) ? new Response('ok') : Promise.reject(new TypeError('down')));
let probeOk = true;
const probes = [];
globalThis.Image = class {
  naturalWidth = 32;
  set src(u) { probes.push(u); queueMicrotask(() => (probeOk ? this.onload() : this.onerror())); }
};
const tick = () => new Promise((r) => setImmediate(r));

test('代理图片失败：这一张换隧道，线路由探测决定，探不通后会自己再探回来', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { mediaUrl, mediaFallbackUrl, lanMediaState, probeLan } = await import('./server.js');
  await probeLan();
  for (let i = 0; i < 20 && !lanMediaState().lanMedia; i++) await tick();
  const via = APP + '/__lan/api/file?path=a.png';
  assert.equal(mediaUrl('/api/file?path=a.png'), via);

  mediaFallbackUrl(via);
  assert.equal(probes.length, 1, '刚探过，不马上再探');
  t.mock.timers.tick(3000);
  assert.equal(probes.length, 2, '到点补查');
  await tick();

  t.mock.timers.tick(4000);
  assert.equal(mediaFallbackUrl(via), TUNNEL + '/api/file?path=a.png');
  assert.equal(mediaFallbackUrl(LAN + '/api/file?path=a.png'), TUNNEL + '/api/file?path=a.png');
  await tick();
  assert.equal(probes.length, 3, '复查了一次线路');
  assert.equal(mediaUrl('/api/file?path=a.png'), via, '别的图照旧走局域网');

  probeOk = false;
  t.mock.timers.tick(4000);
  mediaFallbackUrl(via);
  await tick();
  assert.equal(mediaUrl('/api/file?path=a.png'), TUNNEL + '/api/file?path=a.png', '真不通才改走隧道');

  probeOk = true;
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(mediaUrl('/api/file?path=a.png'), via, '通了自动回到局域网');
});
