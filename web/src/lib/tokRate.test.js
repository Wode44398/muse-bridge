// 输出速度的显示口径（lib/tokRate.js）：数字怎么写、agent 与工作流各取哪个数、曲线点。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtTps, agentTps, flowTps, sparkValues } from './tokRate.js';

test('fmtTps：<10 一位小数、<1000 取整、再往上 k；无效值为空', () => {
  assert.equal(fmtTps(6.43), '6.4');
  assert.equal(fmtTps(9.96), '10');
  assert.equal(fmtTps(86.4), '86');
  assert.equal(fmtTps(999.4), '999');
  assert.equal(fmtTps(1412), '1.4k');
  assert.equal(fmtTps(12500), '13k');
  assert.equal(fmtTps(0), '');
  assert.equal(fmtTps(-3), '');
  assert.equal(fmtTps(NaN), '');
  assert.equal(fmtTps(undefined), '');
});

test('agentTps 均值优先、flowTps 在跑看现值跑完看均值', () => {
  assert.equal(agentTps({ tps: 40, avg: 92 }), 92);
  assert.equal(agentTps({ tps: 40, avg: 0 }), 40);
  assert.equal(agentTps(null), 0);
  assert.equal(flowTps({ tps: 412, avg: 300 }, true), 412);
  assert.equal(flowTps({ tps: 0, avg: 300 }, false), 300);
  assert.equal(flowTps({ tps: 0, avg: 300 }, true), 0);
});

test('sparkValues：在跑时接上现值；不足三个点不画', () => {
  assert.deepEqual(sparkValues({ series: [1, 2], tps: 3 }, true), [1, 2, 3]);
  assert.deepEqual(sparkValues({ series: [1, 2], tps: 3 }, false), []);
  assert.deepEqual(sparkValues({ series: [1, 2, 4] }, false), [1, 2, 4]);
  assert.deepEqual(sparkValues(null, true), []);
});
