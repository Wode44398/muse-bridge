// 视差输入（lib/tilt.js）：指针、陀螺仪角速度积分（死区 / 漏回中心 / 软限幅 / 横屏换轴）、没有陀螺仪时的重力兜底。
// 期望值是 2026-12-03 把这段逻辑从 SpatialLayer.svelte 搬出来时钉下的特征基准：同一串事件喂给搬之前的原代码，输出逐项相同。
// 改算法时这些数会变——先确认是有意的，再重新钉。跑法（web 目录）：node --test src/lib/tilt.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
function world() {
  let clock = 1000;
  const L = { window: {}, document: {} };
  const mk = (bag) => ({
    addEventListener(t, f) { (bag[t] ||= []).push(f); },
    removeEventListener(t, f) { bag[t] = (bag[t] || []).filter((x) => x !== f); },
  });
  const window = { ...mk(L.window), innerWidth: 1000, innerHeight: 800, orientation: 0,
    DeviceOrientationEvent: function () {}, DeviceMotionEvent: function () {} };
  const document = mk(L.document);
  const screen = { orientation: { angle: 0 } };
  const performance = { now: () => clock };
  const fire = (who, t, e) => { for (const f of [...(L[who][t] || [])]) f(e); };
  return { window, document, screen, performance, fire, tick: (ms) => { clock += ms; }, L };
}
function script(w, out) {
  const mark = (s) => out.push(s);
  mark('pointer');
  w.fire('window', 'pointermove', { clientX: 300, clientY: 200, pointerType: 'mouse' });
  w.fire('window', 'pointermove', { clientX: 900, clientY: 700, pointerType: 'touch' });
  w.fire('window', 'pointermove', { clientX: 1000, clientY: 0, pointerType: 'pen' });
  w.fire('document', 'mouseleave', {});
  mark('gyro-zero');
  w.fire('window', 'devicemotion', { rotationRate: { alpha: 0, beta: 0, gamma: 0 } });
  w.fire('window', 'devicemotion', { rotationRate: null });
  mark('gyro');
  const rates = [[20, -35], [22, -30], [18, -12], [0.3, 0.4], [-60, 90], [-80, 120], [0.2, -0.1], [5, 5], [300, -400], [300, -400]];
  rates.forEach(([b, g], i) => { w.fire('window', 'devicemotion', { rotationRate: { alpha: 1, beta: b, gamma: g } }); w.tick(i % 3 === 0 ? 16 : i % 3 === 1 ? 33 : 250); });
  mark('gyro-landscape');
  w.screen.orientation.angle = 90;
  w.fire('window', 'devicemotion', { rotationRate: { alpha: 0, beta: 12, gamma: -7 } }); w.tick(16);
  w.screen.orientation.angle = 270;
  w.fire('window', 'devicemotion', { rotationRate: { alpha: 0, beta: 12, gamma: -7 } }); w.tick(16);
  w.screen.orientation.angle = 0;
  mark('pointer-after-gyro');
  w.fire('window', 'pointermove', { clientX: 100, clientY: 100, pointerType: 'mouse' });
  w.fire('document', 'mouseleave', {});
  mark('orient-ignored-after-gyro');
  w.fire('window', 'deviceorientation', { beta: 40, gamma: 5 });
}
function script2(w, out) {
  out.push('gravity');
  for (const [b, g, ms] of [[40, 5, 0], [45, 12, 50], [50, 20, 70], [50, 20, 900], [88, -30, 16], [null, 3, 16]]) { w.tick(ms); w.fire('window', 'deviceorientation', { beta: b, gamma: g }); }
  out.push('pointer-after-gravity');
  w.fire('window', 'pointermove', { clientX: 100, clientY: 100, pointerType: 'mouse' });
}
const r = (v) => (typeof v === 'number' ? Number(v.toFixed(12)) : v);
let seq = 0;
async function run(sc) {
  const w = world(), out = [];
  for (const k of ['window', 'document', 'screen', 'performance']) Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
  const { watchTilt } = await import(pathToFileURL(join(here, 'tilt.js')).href + '?n=' + (++seq));
  const stop = watchTilt((x, y) => out.push([r(x), r(y)]));
  sc(w, out);
  stop();
  const left = Object.values(w.L).flatMap((bag) => Object.values(bag)).flat().length;
  return { out, left };
}

const EXPECT_GYRO = [
  "pointer",
  [-0.4,-0.5],
  [1,-1],
  [0,0],
  "gyro-zero",
  "gyro",
  [-0.043341487326,0.031792963068],
  [-0.078207613074,0.084519394397],
  [-0.075268115387,0.081344731097],
  [0.055102002963,-0.005712537061],
  [0.388406330067,-0.237962924382],
  [0.375194460627,-0.22930855382],
  [0.379318290139,-0.221087444369],
  [-0.658770251707,0.582795150151],
  [-0.986614298151,0.986614298151],
  "gyro-landscape",
  [0.986614298151,-0.986474822553],
  [-0.986614298151,0.986334772613],
  "pointer-after-gyro",
  "orient-ignored-after-gyro",
];
const EXPECT_GRAVITY = [
  "gravity",
  [0,0],
  [0.325105718662,0.450725628348],
  [0.565306102493,0.756243157893],
  [0.549101298748,0.740304829854],
  [-0.08024414164,0.999004855231],
  "pointer-after-gravity",
];

test('指针与陀螺仪：触摸指针不算、角速度有死区、偏移漏回中心并软限幅、横屏换轴；陀螺仪发过数后指针与重力兜底都让位', async () => {
  const { out, left } = await run(script);
  assert.deepEqual(out, EXPECT_GYRO);
  assert.equal(left, 0, '停止后不留监听');
});

test('没有陀螺仪：按重力向量算，中心缓慢跟随当前握姿；之后鼠标指针不再生效', async () => {
  const { out, left } = await run(script2);
  assert.deepEqual(out, EXPECT_GRAVITY);
  assert.equal(left, 0);
});
