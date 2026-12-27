// node --test web/src/lib/motion.test.js —— 全站共用的那一份弹簧积分
import test from 'node:test';
import assert from 'node:assert/strict';
import { SPRING, springCurve, springStep } from './motion.js';

const run = (how, dts, v = 0) => { const s = { x: 0, v }, out = []; for (const dt of dts) { springStep(s, 1, how, dt); out.push(s.x); } return out; };

test('掉帧不改轨迹：60 Hz 与 30 Hz 走到同一时刻，位置几乎一样', () => {
  const a = run(SPRING.crisp, Array(24).fill(1 / 60)), b = run(SPRING.crisp, Array(12).fill(1 / 30));
  b.forEach((x, i) => assert.ok(Math.abs(x - a[i * 2 + 1]) < 1e-9, String(i)));
});

test('一大步也不发散，最后停在目标上', () => {
  for (const how of Object.values(SPRING)) { const L = run(how, Array(60).fill(.1)); assert.ok(L.every((x) => x > -.5 && x < 1.6)); assert.ok(Math.abs(L.at(-1) - 1) < 1e-3); }
});

test('初速度接得上：带着速度起步的先走得更远', () => {
  assert.ok(run(SPRING.glide, [.05], 6)[0] > run(SPRING.glide, [.05])[0]);
});

test('烘成 CSS 缓动的那条和逐帧积分是同一条弹簧', () => {
  const c = springCurve(SPRING.glide), s = { x: 0, v: 0 }; let t = 0; while (s.x < .5) { springStep(s, 1, SPRING.glide, 1 / 1200); t += 1000 / 1200; }
  assert.ok(Math.abs(c.reach(.5) - t) < 12, `${c.reach(.5)} ${t}`);
});
