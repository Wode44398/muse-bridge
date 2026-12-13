import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  powerLayout, pullReach, lensPath, capOpacity, seed, ORBIT_SEEDS, drawOrbit, stepOrbit, PULL, pullDistance,
} from './power-geometry.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('几何：只有普通档时两端各留 13px、档距均分', () => {
  const { centers, starts, widths } = powerLayout(300, [6]);
  assert.equal(centers.length, 6);
  assert.ok(near(centers[0], 13));
  assert.ok(near(centers[5], 287));
  assert.ok(near(centers[1] - centers[0], 274 / 5));
  assert.deepEqual(starts, [0]);
  assert.ok(near(widths[0], 300));
});

test('几何：Persistent 单独一格 28px，隔 8px 贴在最右，普通段让出 36px', () => {
  const { centers, starts, widths } = powerLayout(300, [6, 1]);
  assert.equal(centers.length, 7);
  assert.ok(near(centers[0], 13));
  assert.ok(near(centers[5], 300 - 49));
  assert.ok(near(centers[6], 300 - 14));
  assert.ok(near(widths[0], 300 - 36));
  assert.ok(near(widths[1], 28));
  assert.ok(near(starts[1], 300 - 28));
  // 最后一个普通档到 ∞ 正好 35px：拉之前透镜里的滑块就在这里
  assert.ok(near(centers[6] - centers[5], 35));
});

test('几何：太窄时档距不为负，全是单档段时整体居中', () => {
  const tight = powerLayout(40, [6, 1]);
  for (let i = 1; i < 6; i++) assert.ok(tight.centers[i] >= tight.centers[i - 1]);
  const solo = powerLayout(100, [1, 1]);
  assert.ok(near(solo.centers[0] + solo.centers[1], 100));
});

test('往 Persistent 拉：越拉越紧，拉满只挪 14.56px', () => {
  assert.equal(pullReach(0), 0);
  assert.ok(near(pullReach(1), 14.56, 1e-9));
  assert.ok(pullReach(0.5) > pullReach(0.25));
  assert.ok(PULL.distance - PULL.retreat > 0 && PULL.durationMs === 1000);
});

test('往 Persistent 拉的距离：宽屏 80px，窄屏离屏幕边留 16px 就算拉满，最少 28px', () => {
  assert.equal(pullDistance(400), 80);
  assert.equal(pullDistance(96), 80);
  assert.equal(pullDistance(66), 50);
  assert.equal(pullDistance(20), PULL.min);
  assert.equal(pullDistance(NaN), 80);
  // 再短也得比「退回作废」那段长，不然一拉就在拉满和作废之间来回跳
  assert.ok(PULL.min - PULL.retreat > 0);
});

test('透镜：分开时只有滑块那个圆，合拢时是以 ∞ 为心的整圆，路径里没有 NaN', () => {
  const apart = lensPath(35);
  assert.match(apart, /^M-35 -14a14 14 0 1 1 0 28a14 14 0 1 1 0 -28Z$/);
  const joined = lensPath(0);
  assert.ok(joined.startsWith('M0 -14'));
  for (let g = 0; g <= 40; g += 0.5) assert.ok(!/NaN|Infinity/.test(lensPath(g, 0.1)), `gap ${g}`);
  assert.ok(!/NaN/.test(lensPath(-3)));
  // 鼓一下：半径跟着 wobble 变大
  assert.ok(lensPath(35, 0.245).includes('a17.43 17.43'));
});

test('∞ 白圆：只在 28–32px 之间接住滑块', () => {
  assert.equal(capOpacity(35), 0);
  assert.equal(capOpacity(32), 0);
  assert.equal(capOpacity(28), 1);
  assert.equal(capOpacity(20), 0);
  assert.ok(capOpacity(30) > 0 && capOpacity(30) < 1);
});

test('种子：确定、落在 0..1，粒子表 29 颗', () => {
  assert.equal(seed(3, 7), seed(3, 7));
  for (let i = 0; i < 50; i++) { const v = seed(i, 2); assert.ok(v >= 0 && v < 1); }
  assert.equal(ORBIT_SEEDS.length, 29);
  for (const s of ORBIT_SEEDS) assert.ok(s.orbitSpeed >= 35 && s.orbitSpeed <= 71 && s.radius >= 0.6 && s.radius < 1.6);
});

test('粒子：散着时按种子位置画，聚拢后都落在轨道中段的椭圆里', () => {
  const calls = [];
  const ctx = { globalAlpha: 1, beginPath() {}, fill() {}, arc(x, y, r) { calls.push({ x, y, r, a: this.globalAlpha }); } };
  drawOrbit(ctx, 300, [0.1, 0.5], 0, 0, 1, Infinity);
  assert.equal(calls.length, 31);
  for (const c of calls) {
    assert.ok(c.x >= 300 * 0.02 && c.x <= 300 * 0.98, `x ${c.x}`);
    assert.ok(c.y >= 2 && c.y <= 22, `y ${c.y}`);
  }
  // 完全散开（k=0）时透明度为 0：看不见
  calls.length = 0;
  drawOrbit(ctx, 300, [], 0, 0, 0, Infinity);
  assert.ok(calls.every((c) => c.a === 0));
});

test('粒子推进：锁定那一下鼓包 162ms 内回落，没锁定且散完会停', () => {
  const st = { k: 0, hold: 0, orbit: 0, speed: 1, since: null };
  let r = stepOrbit(st, 1000, 16, { join: 0.5, gap: 10, prog: 1, fast: false });
  assert.equal(r.wobble, 0);   // 刚锁定这一帧 v=0
  r = stepOrbit(st, 1081, 16, { join: 1, gap: 0, prog: 0, fast: false });
  assert.ok(r.wobble > 0.2);
  r = stepOrbit(st, 1200, 16, { join: 1, gap: 0, prog: 0, fast: false });
  assert.equal(r.wobble, 0);
  assert.ok(st.orbit > 0);
  // 打开时已经锁定着（since = -Infinity）：不补放鼓包
  const open = { k: 1, hold: 0, orbit: 0, speed: 1, since: -Infinity };
  assert.equal(stepOrbit(open, 5, 16, { join: 1, gap: 0, prog: 0, fast: false }).wobble, 0);
  // 没在拉、没锁定：聚拢程度衰减到停
  const idle = { k: 0.5, hold: 0, orbit: 0, speed: 1, since: null };
  let done = false;
  for (let i = 0; i < 200 && !done; i++) done = stepOrbit(idle, i * 16, 16, { join: 0, gap: 40, prog: 0, fast: false }).idle;
  assert.ok(done);
});
