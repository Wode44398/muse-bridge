import test from 'node:test';
import assert from 'node:assert/strict';
import { cpuReader } from './cpu-percent.mjs';

const core = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } });

test('占用是两次读取之间的平均；头一次没有可比的，回 null', () => {
  let cpus = [core(100, 900), core(100, 900)];
  const read = cpuReader(() => cpus);
  assert.equal(read(0), null);
  cpus = [core(400, 1600), core(200, 1800)];   // 两核各走 1000，忙 300 + 100
  assert.equal(read(5000), 20);
});

test('间隔太短沿用上一次的；隔了太久不拿那么长一段的平均当此刻', () => {
  let cpus = [core(0, 0)];
  const read = cpuReader(() => cpus);
  read(0);
  cpus = [core(50, 50)];
  assert.equal(read(2000), 50);
  cpus = [core(150, 50)];
  assert.equal(read(2300), 50);
  assert.equal(read(2000 + 11 * 60_000), null);
  cpus = [core(250, 50)];
  assert.equal(read(2000 + 11 * 60_000 + 5000), 100);
});
