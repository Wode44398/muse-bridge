import test from 'node:test';
import assert from 'node:assert/strict';
import { pickLine, fmtLineMs } from './lines.js';

const A = 'https://bridge.example.com', B = 'https://hk.example.com';

test('当前线路不通、另一条通：换', () => {
  assert.equal(pickLine([A, B], { [A]: { ok: false, ms: 0 }, [B]: { ok: true, ms: 900 } }, A), B);
  assert.equal(pickLine([A, B], { [B]: { ok: true, ms: 90 } }, A), B, '当前线路没测到也当不通');
});

test('都不通 / 当前就是最快的：不换', () => {
  assert.equal(pickLine([A, B], { [A]: { ok: false, ms: 0 }, [B]: { ok: false, ms: 0 } }, A), '');
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 80 }, [B]: { ok: true, ms: 300 } }, A), '');
  assert.equal(pickLine([A, B], {}, A), '');
});

test('都通：另一条明显更快才换，差不多就不动', () => {
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 1200 }, [B]: { ok: true, ms: 120 } }, A), B);
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 300 }, [B]: { ok: true, ms: 200 } }, A), '', '只快 100ms');
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 1000 }, [B]: { ok: true, ms: 700 } }, A), '', '快了 300ms 但比例不够');
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 260 }, [B]: { ok: true, ms: 100 } }, A), B);
  // 换过去之后拿同一组数再判：不会换回来
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 260 }, [B]: { ok: true, ms: 100 } }, B), '');
});

test('当前地址不在线路表里（用户自己填的）：由调用方挡，这里按「当前不通」处理', () => {
  assert.equal(pickLine([A, B], { [A]: { ok: true, ms: 50 }, [B]: { ok: true, ms: 90 } }, 'http://192.168.1.5:8787'), A);
});

test('耗时写法', () => {
  assert.equal(fmtLineMs(86.4), '86 ms');
  assert.equal(fmtLineMs(1234), '1.2 s');
  assert.equal(fmtLineMs(undefined), '0 ms');
});
