import test from 'node:test';
import assert from 'node:assert/strict';
import { pringKeyframesCss, _test } from './pring.js';

test('协作进度弧：角度表复刻原 dasharray / dashoffset 关键帧', () => {
  const { at, crossings, C } = _test;
  // 起点：3 点钟方向（距 12 点 90°）、弧长 3/C 圈；半程：弧长 34、起点前移 8；末尾：弧长回到 3
  assert.ok(Math.abs(at(0).A - 90) < 1e-9);
  assert.ok(Math.abs(at(0).L - 3 * 360 / C) < 1e-9);
  assert.ok(Math.abs(at(0.5).L - 34 * 360 / C) < 1e-6);
  assert.ok(Math.abs(at(0.5).A - (90 + 8 * 360 / C + 180)) < 1e-6);
  // 末尾那段顶到路径终点被截短（原 dasharray 周期 < 周长的副作用，照样复刻）
  assert.ok(at(1).L < 3 * 360 / C && at(1).L > 0);
  // 弧长只在半程附近超过 180°：恰好两次跨越，左半段只在这段里显示
  const cr = crossings();
  assert.equal(cr.length, 2);
  assert.ok(cr[0] < 0.5 && cr[1] > 0.5);
  for (const c of cr) assert.ok(Math.abs(at(c).L - 180) < 1e-3);
});

test('协作进度弧：三组关键帧齐全、偏移单调递增', () => {
  const css = pringKeyframesCss();
  for (const name of ['agy-pr-spin', 'agy-pr-r', 'agy-pr-l']) {
    const m = new RegExp(`@keyframes ${name}\{(.*?)\}(?=@keyframes|$)`).exec(css);
    assert.ok(m, name);
    const offs = [...m[1].matchAll(/([\d.]+)%\{/g)].map((x) => Number(x[1]));
    assert.equal(offs[0], 0);
    assert.equal(offs[offs.length - 1], 100);
    for (let i = 1; i < offs.length; i++) assert.ok(offs[i] > offs[i - 1], `${name} 偏移 ${offs[i - 1]} → ${offs[i]}`);
  }
});
