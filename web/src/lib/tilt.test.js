// 视差输入（lib/tilt.js）：指针、陀螺仪角速度积分（轴向 / 方向 / 死区 / 漏回中心 / 软限幅 / 横屏换轴）、没有陀螺仪时的重力兜底。
// 2026-12-04 重写：旧版把 rotationRate 的 beta / gamma 当成绕 X / 绕 Y（那是 deviceorientation 的命名），左右转手机壁纸上下动。
// 这里按含义验，不钉逐项数值：左右转只动 x、上下翻只动 y、在屏幕平面里转不动、横屏换轴、方向和指针同一个约定。
// 跑法（web 目录）：node --test src/lib/tilt.test.js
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
const r = (v) => Number(v.toFixed(12));   // 顺带把 -0 归成 0
let seq = 0;
async function setup() {
  const w = world(), out = [];
  for (const k of ['window', 'document', 'screen', 'performance']) Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
  const mod = await import(pathToFileURL(join(here, 'tilt.js')).href + '?n=' + (++seq));
  const stop = mod.watchTilt((x, y) => out.push([r(x), r(y)]));
  const left = () => Object.values(w.L).flatMap((bag) => Object.values(bag)).flat().length;
  return { w, out, stop, left, mod, last: () => out[out.length - 1] };
}
// 按 60 帧喂一段匀速转动：rate = [绕 X, 绕 Y, 绕 Z]（度/秒，也就是 rotationRate 的 alpha, beta, gamma）
function spin(w, rate, ms) {
  for (let t = 0; t <= ms; t += 16) {
    w.fire('window', 'devicemotion', { rotationRate: { alpha: rate[0], beta: rate[1], gamma: rate[2] } });
    w.tick(16);
  }
}

test('鼠标指针：位置就是偏移；触摸不算；移出窗口回中', async () => {
  const { w, out, stop, left } = await setup();
  w.fire('window', 'pointermove', { clientX: 300, clientY: 200, pointerType: 'mouse' });
  w.fire('window', 'pointermove', { clientX: 900, clientY: 700, pointerType: 'touch' });
  w.fire('window', 'pointermove', { clientX: 1000, clientY: 0, pointerType: 'pen' });
  w.fire('document', 'mouseleave', {});
  assert.deepEqual(out, [[-0.4, -0.5], [1, -1], [0, 0]]);
  stop();
  assert.equal(left(), 0, '停止后不留监听');
});

test('竖拿左右转（绕机身 Y）：只动 x；往右转 = x 正（12-06 左右反过来）', async () => {
  const { w, last, stop } = await setup();
  spin(w, [0, 40, 0], 300);
  const [x, y] = last();
  assert.ok(x > 0.4, `往右转 0.3 秒，x 应明显为正，实际 ${x}`);
  assert.equal(y, 0, '左右转不该带动上下');
  spin(w, [0, -80, 0], 300);
  assert.ok(last()[0] < -0.2, '往回转过头，x 变负');
  assert.equal(last()[1], 0);
  stop();
});

test('上下翻（绕机身 X）：只动 y；上沿朝自己翻 = y 正（12-06 上下反过来）', async () => {
  const { w, last, stop } = await setup();
  spin(w, [40, 0, 0], 300);
  const [x, y] = last();
  assert.equal(x, 0, '上下翻不该带动左右');
  assert.ok(y > 0.4, `上沿朝自己翻，y 应明显为正，实际 ${y}`);
  stop();
});

test('在屏幕平面里转（绕 Z，像拧方向盘）：不动', async () => {
  const { w, last, stop } = await setup();
  spin(w, [0, 0, 90], 300);
  assert.deepEqual(last(), [0, 0]);
  stop();
});

test('横屏换轴：屏幕的左右、上下跟着屏幕走，不跟着机身走', async () => {
  // 逆时针横过来（angle 90）：屏幕竖轴 = 机身 +X，屏幕横轴 = 机身 -Y
  let s = await setup();
  s.w.screen.orientation.angle = 90;
  spin(s.w, [40, 0, 0], 300);
  assert.ok(s.last()[0] > 0.4 && s.last()[1] === 0, `angle 90 绕机身 X = 往右转：${s.last()}`);
  s.stop();
  s = await setup();
  s.w.screen.orientation.angle = 90;
  spin(s.w, [0, 40, 0], 300);
  assert.ok(s.last()[0] === 0 && s.last()[1] < -0.4, `angle 90 绕机身 Y = 上沿往后翻（y 负）：${s.last()}`);
  s.stop();
  // 顺时针横过来（270 / -90）方向相反；只有 window.orientation 的老浏览器也认
  for (const set of [(w) => { w.screen.orientation.angle = 270; }, (w) => { w.screen.orientation = null; w.window.orientation = -90; }]) {
    s = await setup();
    set(s.w);
    spin(s.w, [40, 0, 0], 300);
    assert.ok(s.last()[0] < -0.4 && s.last()[1] === 0, `顺时针横屏绕机身 X = 往左转：${s.last()}`);
    s.stop();
  }
});

test('死区、回中、软限幅', async () => {
  const { w, out, last, stop } = await setup();
  spin(w, [0.3, -0.4, 0.2], 300);
  assert.ok(out.every(([x, y]) => x === 0 && y === 0), '拿稳时的噪声（<0.5°/s）不动');
  spin(w, [0, 400, 0], 2000);
  assert.ok(last()[0] < 1 && last()[0] > 0.97, `一直转也只逼近满偏，不顶死：${last()}`);
  spin(w, [0, 0, 0], 3000);
  const mid = last()[0];
  assert.ok(mid > 0.3 && mid < 0.97, `停住 3 秒还在往回走（回中的时间常数 2.6 秒）：${mid}`);
  spin(w, [0, 0, 0], 8000);
  assert.ok(Math.abs(last()[0]) < 0.1, `停住十来秒回到中间：${last()}`);
  stop();
});

test('只发恒 0 的陀螺仪不抢重力路；陀螺仪真发过数之后，指针和重力都让位', async () => {
  let s = await setup();
  s.w.fire('window', 'devicemotion', { rotationRate: { alpha: 0, beta: 0, gamma: 0 } });
  s.w.fire('window', 'devicemotion', { rotationRate: null });
  s.w.fire('window', 'deviceorientation', { beta: 0, gamma: 0 });
  assert.equal(s.out.length, 1, '重力路照常出数');
  s.stop();
  s = await setup();
  spin(s.w, [0, 40, 0], 100);
  const n = s.out.length;
  s.w.fire('window', 'pointermove', { clientX: 100, clientY: 100, pointerType: 'mouse' });
  s.w.fire('document', 'mouseleave', {});
  s.w.fire('window', 'deviceorientation', { beta: 40, gamma: 5 });
  assert.equal(s.out.length, n, '指针、移出、重力都不再出数');
  s.stop();
});

test('没有陀螺仪：按重力算，和陀螺仪同一个方向约定；中心慢慢跟上当前握姿', async () => {
  const { w, out, last, stop } = await setup();
  const ori = (b, g, ms) => { w.tick(ms); w.fire('window', 'deviceorientation', { beta: b, gamma: g }); };
  ori(0, 0, 0);                    // 平放
  assert.deepEqual(last(), [0, 0]);
  ori(0, 10, 16);                  // 绕机身 Y 转 10°（右边沿往下）= 往右转
  assert.ok(last()[0] > 0.5 && Math.abs(last()[1]) < 1e-9, `往右转 x 正、y 不动：${last()}`);
  ori(10, 10, 16);                 // 再绕机身 X 转 10°（上沿抬起来朝自己）
  assert.ok(last()[1] > 0.3, `上沿朝自己 y 正：${last()}`);
  for (let i = 0; i < 700; i++) ori(10, 10, 16);
  assert.ok(Math.abs(last()[0]) < 0.05 && Math.abs(last()[1]) < 0.05, `停在新握姿十来秒后回中：${last()}`);
  w.fire('window', 'pointermove', { clientX: 100, clientY: 100, pointerType: 'mouse' });
  assert.ok(!out.some(([x, y]) => x === -0.8 && y === -0.75), '之后鼠标指针不再生效');
  stop();
});

test('screenAxes：四个朝向的屏幕横轴 / 竖轴都是单位向量、互相垂直', async () => {
  const { mod, stop } = await setup();
  for (const a of [0, 90, 180, 270, -90, 360]) {
    const { right, up } = mod.screenAxes(a);
    assert.equal(Math.hypot(...right), 1); assert.equal(Math.hypot(...up), 1);
    assert.equal(right[0] * up[0] + right[1] * up[1] + right[2] * up[2], 0);
    // 右 × 上 = 屏幕外法线（机身 +Z），横竖屏都一样
    assert.deepEqual([right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]].map(r), [0, 0, 1]);
  }
  stop();
});
