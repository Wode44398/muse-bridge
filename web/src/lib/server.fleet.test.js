// 平台托管的实例停着时由平台代答；自己部署的服务器返回同样的状态码时，离线判断必须和以前一样。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const noop = () => {};
Object.assign(globalThis, {
  localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  window: { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }) },
  document: { addEventListener: noop, hidden: false, documentElement: { setAttribute: noop } },
  location: new URL('https://u1.people.test/'),
});
let answer;
globalThis.fetch = async () => answer();
const reply = (status, body, type = 'application/json') => new Response(body, { status, headers: { 'content-type': type } });
const asleep = JSON.stringify({ fleet: true, state: 'asleep', portal: 'https://portal.test', auto: true });

const s = await import('./server.js');
after(() => s.noteServerReachable());   // 收掉离线重探的定时器，否则测试进程退不出去
const settle = () => new Promise((r) => setTimeout(r, 20));

test('自部署的服务器回 503 / 403：不当成平台代答，不进离线态，也不通知叫醒', async () => {
  const told = [];
  s.setFleetListener((v) => told.push(v));
  for (const r of [reply(403, asleep), reply(503, '{"error":"busy"}'), reply(503, 'bad gateway', 'text/html'), reply(403, '{"error":"no"}'), reply(500, asleep), reply(503, '{')]) {
    assert.equal(await s.noteFleetDown(r), false);
  }
  await settle();
  assert.equal(s.isServerDown(), false);
  answer = () => reply(503, '{"error":"x"}');
  s.confirmReachability(502);
  await settle();
  assert.equal(s.isServerDown(), true);
  assert.notEqual(s.offlineWhy(), 'fleet');
  assert.deepEqual(told, [null]);
  s.noteServerReachable();
});

test('平台代答：进入离线态并说明状态，恢复后清掉', async () => {
  const told = [];
  s.setFleetListener((v) => told.push(v));
  answer = () => reply(503, asleep);
  assert.equal(await s.noteFleetDown(reply(503, asleep)), true);
  await settle();
  assert.equal(s.isServerDown(), true);
  assert.equal(s.offlineWhy(), 'fleet');
  assert.equal(told.at(-1).state, 'asleep');
  assert.equal(told.at(-1).portal, 'https://portal.test');
  answer = () => reply(200, 'ok', 'text/plain');
  s.confirmReachability(503);
  await settle();
  assert.equal(s.isServerDown(), false);
  assert.equal(told.at(-1), null);
});
