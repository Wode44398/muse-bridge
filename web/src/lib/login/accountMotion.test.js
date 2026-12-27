// 账户胶囊长成菜单（lib/login/accountMotion.js）：一定停得下来、轨迹不随帧率变、里面的东西不露到玻璃外面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountMotion, layout, sizes, HOLD, MENU, MENU_H, PILL } from './accountMotion.js';

const Z = sizes({ nameW: 49, serverNameW: 40, n: 3, room: 361, vw: 393 });
const settle = (m, dt = 1 / 60, max = 3) => { let t = 0; while (m.step(dt)) { t += dt; assert.ok(t < max, '停不下来'); } return t; };
const make = (n = 3) => { const m = accountMotion(); m.setCount(n); return m; };

test('展开、收起各自停稳，收完就是原来那枚胶囊', () => {
  const m = make();
  assert.equal(m.resting, true);
  m.set(true);
  assert.ok(settle(m) < 1.4);
  assert.deepEqual([m.A, m.B, m.resting], [1, 1, false]);
  assert.ok(m.cells.every((c) => Math.abs(c.show.x - 1) < 0.01 && Math.abs(c.act.x) < 0.01));
  m.set(false);
  assert.ok(settle(m) < 1.2);
  assert.equal(m.resting, true);
  assert.equal(layout(m.A, m.B, Z).w, Z.pillW);
});

test('第一次回调和触发在同一时刻（时间差 0）：不会被当成已经停稳', () => {
  const m = make();
  m.set(true); assert.equal(m.step(0), true);
  settle(m);
  m.set(false); assert.equal(m.step(0), true);
});

test('轨迹不随帧率变；忽长忽短的帧也一样', () => {
  const at = (frames) => { const m = make(); m.set(true); for (const f of frames) m.step(f); return [m.A, m.B]; };
  const a = at(Array(24).fill(1 / 120)), b = at(Array(6).fill(1 / 30)), c = at([1 / 20, 1 / 60, 1 / 15, 1 / 60, 1 / 20]);
  for (const x of [b, c]) x.forEach((v, i) => assert.ok(Math.abs(v - a[i]) < 1e-6, `${v} ≠ ${a[i]}`));
});

test('途中掉头：从当前的形状接着走，不跳', () => {
  const m = make();
  m.set(true); m.step(0.13);
  const before = layout(m.A, m.B, Z);
  m.set(false); m.step(1 / 240);
  const after = layout(m.A, m.B, Z);
  assert.ok(Math.abs(after.w - before.w) < 6 && Math.abs(after.h - before.h) < 6);
  settle(m); assert.equal(m.resting, true);
});

test('格子看得见的时候，标签的下沿始终在玻璃里面', () => {
  const m = make(4);
  const check = () => m.cells.forEach((c) => {
    const L = layout(m.A, m.B, Z), seen = Math.min(1, c.show.x * 1.25, L.gate);
    const labelBottom = MENU.head + 71 + L.drop - (1 - c.show.x) * 8;       // 9 上边距 + 42 图标 + 4 + 16 标签
    if (seen > 0.05) assert.ok(labelBottom < L.h - 2, `露出去 ${(labelBottom - L.h).toFixed(1)}`);
  });
  m.set(true); for (let i = 0; i < 90; i++) { m.step(1 / 60); check(); }
  m.set(false); for (let i = 0; i < 60; i++) { m.step(1 / 60); check(); }
});

test('名字与服务器名显出来时不相叠；长名字、窄屏幕都放得下', () => {
  for (const o of [{ nameW: 49, serverNameW: 40, n: 3 }, { nameW: 156, serverNameW: 121, n: 3 }, { nameW: 300, serverNameW: 400, serverExtra: 25, n: 4 }, { nameW: 28, serverNameW: 0, n: 2 }]) for (const vw of [320, 393, 1081]) {
    const z = sizes({ ...o, room: vw - 32, vw }), L = layout(1, 1, z);
    assert.ok(z.menuW <= vw - 32 && z.pillW <= vw * 0.5 + 1 && z.menuW >= z.pillW, JSON.stringify(z));
    assert.ok(L.nameX + L.nameW + MENU.gap + z.serverW + MENU.pad <= z.menuW + 0.5, `${vw} ${JSON.stringify(o)}`);
    assert.ok(L.nameW > 40 || L.nameW === o.nameW, '名字至少留得下几个字');
    assert.equal(L.h, MENU_H); assert.equal(layout(0, 0, z).h, PILL.h);
  }
  // 限宽只管名字本身：色点和箭头另算，放得下的名字不会被当成截断
  assert.equal(sizes({ nameW: 49, serverNameW: 140, serverExtra: 25, n: 3, room: 361, vw: 393 }).serverCut, false);
  assert.equal(sizes({ nameW: 49, serverNameW: 151, n: 3, room: 361, vw: 393 }).serverCut, true);
});

test('按住一格：底显出来、图标动到底，松手退回；不演动效时直接到位', () => {
  const m = make();
  m.set(true); m.snap();
  assert.deepEqual([m.A, m.B, m.cells[0].show.x], [1, 1, 1]);
  assert.equal(m.hold(0, HOLD.down), true); assert.equal(m.hold(0, HOLD.down), false);
  settle(m); assert.equal(m.cells[0].wash, 1); assert.ok(Math.abs(m.cells[0].act.x - 1) < 0.01);
  m.hold(0, HOLD.none); settle(m); assert.equal(m.cells[0].wash, 0);
  m.set(false); m.snap(); assert.equal(m.resting, true);
});
