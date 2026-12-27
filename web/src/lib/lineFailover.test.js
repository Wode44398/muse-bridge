import test from 'node:test';
import assert from 'node:assert/strict';
import { createLineFailover, LEFT_RETRY_MS } from './lineFailover.js';

const MAIN = 'https://main.example.com', HK = 'https://hk.example.com', LAN = 'http://192.168.1.5:8787';
function rig(o = {}) {
  const s = { cur: HK, down: false, lines: [MAIN, HK], left: '', up: new Set([MAIN, HK]), at: 0, went: [], ...o };
  s.tick = createLineFailover({
    current: () => s.cur, isDown: () => s.down, lines: () => s.lines, left: () => s.left, now: () => s.at,
    verify: async (x) => s.up.has(x), follow: async (x) => { s.went.push(x); s.cur = x; },
  });
  return s;
}

test('线路通着就不动；断了连着两次才换', async () => {
  const s = rig();
  await s.tick(); await s.tick();
  assert.deepEqual(s.went, []);
  s.down = true;
  await s.tick();
  assert.deepEqual(s.went, []);
  await s.tick();
  assert.deepEqual(s.went, [MAIN]);
});

test('正在用的线路被删：还通着就换走，不等它断', async () => {
  const s = rig({ lines: [MAIN], left: HK });
  await s.tick();
  assert.deepEqual(s.went, [MAIN]);
});

test('正在用的线路被删、别的都不通：先留着，隔一阵再试；它自己断了照样换', async () => {
  const s = rig({ lines: [MAIN], left: HK, up: new Set() });
  await s.tick();
  assert.deepEqual(s.went, []);
  s.up.add(MAIN);
  await s.tick();
  assert.deepEqual(s.went, [], '没到重试的时候');
  s.at = LEFT_RETRY_MS;
  await s.tick();
  assert.deepEqual(s.went, [MAIN]);
  const d = rig({ lines: [MAIN], left: HK, down: true });
  await d.tick(); await d.tick();
  assert.deepEqual(d.went, [MAIN]);
});

test('用户自己填的地址断了：不动', async () => {
  const s = rig({ cur: LAN, down: true });
  for (let i = 0; i < 4; i++) await s.tick();
  assert.deepEqual(s.went, []);
});
