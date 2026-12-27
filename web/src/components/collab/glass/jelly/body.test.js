// 果冻身体（glass/jelly/body.js）：晃完要回到原样、轨迹不随帧率变、拉得再远也有上限。
import test from 'node:test';
import assert from 'node:assert/strict';
import { jellyBody, JELLY } from './body.js';

const run = (b, sec, dt) => { for (let t = 0; t < sec - 1e-9; t += dt) b.step(dt); };
const rest = { x: 40, y: 20, w: 336, h: 70 };

test('按下压扁、松手弹过头再停住；停住以后形状和原来一模一样', () => {
  const b = jellyBody();
  b.press(100, 35); run(b, 0.24, 1 / 120);
  assert.ok(b.s.e < -JELLY.squash * 0.8 && b.s.l > 0 && b.s.r > 0, '按着：压扁、两头鼓');
  b.release();
  let top = -9, flips = 0, last = b.s.e;
  for (let i = 0; i < 240; i++) { b.step(1 / 120); top = Math.max(top, b.s.e); if (Math.sign(b.s.e) !== Math.sign(last) && Math.abs(b.s.e - last) > 1e-3) flips++; last = b.s.e; }
  assert.ok(top > JELLY.squash * 0.25, `弹过头 ${top.toFixed(2)}`);
  assert.ok(flips >= 2, '至少晃两下');
  assert.equal(b.step(1 / 60), false, '两秒之内停住，不再要帧');
  const s = b.shape(rest);
  assert.deepEqual(s.box, [rest.x + 168, rest.y + 35, 168, 35]);
  assert.deepEqual(s.bow.map((v) => Math.abs(v)), [0, 0, 0, 0]);
});
test('轨迹不随帧率变：30 帧与 120 帧走到同一处', () => {
  const at = (dt) => { const b = jellyBody(); b.press(60, 20); run(b, 0.2, dt); b.release(); run(b, 0.2, dt); return b.s; };
  const a = at(1 / 120), c = at(1 / 30);
  for (const k of ['e', 'l', 'r', 'p']) assert.ok(Math.abs(a[k] - c[k]) < 0.6, `${k} ${a[k].toFixed(2)} / ${c[k].toFixed(2)}`);
});
test('拖得再远也有上限：不顶出屏幕边（块离屏幕边 12）', () => {
  const b = jellyBody();
  b.press(100, 35); b.move(900, 400);
  let right = 0;
  for (let i = 0; i < 120; i++) { b.step(1 / 120); const s = b.shape(rest); right = Math.max(right, s.box[0] + s.box[2] + s.bow[1] - (rest.x + rest.w)); }
  assert.ok(right < 12, `右边伸出去 ${right.toFixed(1)}`);
});
test('惯性：往上长时上沿鼓、两侧收；没有人在推（页面滚动）时不算', () => {
  const b = jellyBody(), f = (g) => { for (let i = 0; i < 12; i++) { b.feel({ l: 0, r: 336, t: -i * 30, b: 70 }, 1 / 60, g); b.step(1 / 60); } };
  f(0); assert.equal(Math.abs(b.s.t) + Math.abs(b.s.l), 0);
  b.forget(); f(1); assert.ok(b.s.t > 2 && b.s.l < -1 && b.s.r < -1);
});
