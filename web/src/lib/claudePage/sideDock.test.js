// Claude 侧栏入口收进标题行的纯计算：座位怎么排、图标走哪条路。
import test from 'node:test';
import assert from 'node:assert/strict';
import { seatPlan, needShelf, shelfPlan, dockTrack, dockProgress, dockPoint, labelFade, dockSpans, clamp01 } from './sideDock.js';

const ROWS = ['home', 'chat', 'search', 'project', 'temp', 'clock'];
const geo = (left, right) => ({ left, right, size: 28, pitch: 30 });

test('座位：默认宽度放三枚，贴右往左排，行的先后就是左右', () => {
  const s = seatPlan(ROWS, geo(144.6, 249));
  assert.deepEqual(Object.keys(s), ['home', 'chat', 'temp']);
  assert.equal(s.temp, 235);
  assert.equal(s.chat, 205);
  assert.equal(s.home, 175);
});

test('座位：宽了多一枚搜索，窄了先让临时对话、再让主页，新对话留到最后', () => {
  assert.deepEqual(Object.keys(seatPlan(ROWS, geo(144.6, 300))), ['home', 'chat', 'search', 'temp']);
  assert.deepEqual(Object.keys(seatPlan(ROWS, geo(144.6, 220))), ['home', 'chat']);
  assert.deepEqual(Object.keys(seatPlan(ROWS, geo(144.6, 180))), ['chat']);
  assert.deepEqual(seatPlan(ROWS, geo(144.6, 170)), {});
});

test('座位：再宽也只收那四枚；侧栏里没有的入口不占座', () => {
  assert.deepEqual(Object.keys(seatPlan(ROWS, geo(0, 900))), ['home', 'chat', 'search', 'temp']);
  // 单页模式没有「主页」行
  assert.deepEqual(Object.keys(seatPlan(ROWS.filter((k) => k !== 'home'), geo(144.6, 249))), ['chat', 'search', 'temp']);
});

test('进度：行顶碰到标题行下沿时起步，再滚 range 到头，两头夹住', () => {
  assert.equal(dockProgress(0, 33, 40), 0);
  assert.equal(dockProgress(33, 33, 40), 0);
  assert.equal(dockProgress(53, 33, 40), 0.5);
  assert.equal(dockProgress(500, 33, 40), 1);
  assert.equal(dockProgress(50, 33, 0), 0);
});

test('路线：竖直方向跟滚动一比一，横向在前一半走完', () => {
  const g = { x0: 26, cx: 205, y0: 70.6, range: 39.6 };
  assert.deepEqual(dockPoint(0, g), { x: 26, y: 70.6 });
  const mid = dockPoint(0.5, g);
  assert.equal(mid.x, 205);
  assert.ok(Math.abs(mid.y - (70.6 - 19.8)) < 1e-9);
  const end = dockPoint(1, g);
  assert.equal(end.x, 205);
  assert.ok(Math.abs(end.y - 31) < 1e-9);
  // 起步那一小段几乎不横移（慢起），不会一出发就甩出去
  assert.ok(dockPoint(0.05, g).x - 26 < 1);
});

test('架子：标题行坐不下三枚才用；入口本来就不到三枚时以实际有的为准', () => {
  assert.equal(needShelf(ROWS, seatPlan(ROWS, geo(144.6, 249))), false);   // 三枚
  assert.equal(needShelf(ROWS, seatPlan(ROWS, geo(144.6, 220))), true);    // 两枚
  assert.equal(needShelf(ROWS, {}), true);
  assert.equal(needShelf(['chat', 'temp'], { chat: 1, temp: 2 }), false);
  assert.equal(needShelf(['chat', 'temp'], { chat: 1 }), true);
});

test('架子：从图标那一列起向右一枚一格，四枚全收；头一枚就在原来那一列', () => {
  // 折叠屏展开：侧栏 290、触屏钮 36、间距 40
  const s = shelfPlan(ROWS, { x0: 26, right: 281, size: 36, pitch: 40 });
  assert.deepEqual(s, { home: 26, chat: 66, search: 106, temp: 146 });
  // 侧栏拉到最窄 200 也放得下四枚
  assert.equal(Object.keys(shelfPlan(ROWS, { x0: 26, right: 191, size: 36, pitch: 40 })).length, 4);
  // 真放不下时按同一份先后留
  assert.deepEqual(Object.keys(shelfPlan(ROWS, { x0: 26, right: 90, size: 36, pitch: 40 })), ['home', 'chat']);
});

test('行程：标题行座位从行顶碰到标题行下沿起步；架子上头一行从 0 起步、原地不动', () => {
  // 标题行座位：标题行高 54、行里图标中心离行顶 16.6、座位线 31 → 行程 39.6；头一行贴着标题行
  const a = dockTrack(54 + 16.6, 31, 39.6);
  assert.ok(Math.abs(a.st0) < 1e-9 && Math.abs(a.y0 - 70.6) < 1e-9);
  // 第三行（上面两行各 33.3）
  const b = dockTrack(54 + 66.6 + 16.6, 31, 39.6);
  assert.ok(Math.abs(b.st0 - 66.6) < 1e-9 && Math.abs(b.y0 - 70.6) < 1e-9);
  // 架子：座位线就是头一行图标的位置，行程一行高
  const seatY = 54 + 16.6, R = 33.2;
  const h = dockTrack(seatY, seatY, R);
  assert.deepEqual(h, { st0: 0, y0: seatY });
  const g = { x0: 26, cx: 26, y0: h.y0, range: R, seatY };
  assert.deepEqual(dockPoint(0.3, g), { x: 26, y: seatY });   // 一直在座位上
  // 第二行：它的上沿正好在架子下沿，差不多和头一行同时起步，滚一行高落座，落座后不再往上
  const c = dockTrack(seatY + 33.3, seatY, R);
  assert.ok(Math.abs(c.st0 - 0.1) < 1e-9);
  const g2 = { x0: 26, cx: 66, y0: c.y0, range: R, seatY };
  assert.equal(dockPoint(0.5, g2).x, 66);
  assert.ok(dockPoint(0.5, g2).y > seatY + 16);
  assert.deepEqual(dockPoint(1, g2), { x: 66, y: seatY });
  assert.deepEqual(dockPoint(1.4, g2), { x: 66, y: seatY });
});

test('名字先淡：图标走出两成多一点时名字已经让开', () => {
  assert.equal(labelFade(0), 1);
  assert.equal(labelFade(0.22), 0);
  assert.equal(labelFade(0.8), 0);
  assert.ok(labelFade(0.11) > 0.49 && labelFade(0.11) < 0.51);
});

test('滚动驱动的分段和逐点算的路线处处一致：任何滚动量下图标都骑在自己那一行上', () => {
  const lerp = (a, b, t) => a + (b - a) * t;
  const at = (span, st) => clamp01((st - span[0]) / (span[1] - span[0]));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  // 标题行座位：第三行（st0 66.6）；架子：头一行（原地不动）和第二行（升一行高就停）
  const seatY = 54 + 16.6, R = 33.2;
  const cases = [
    { ...dockTrack(54 + 66.6 + 16.6, 31, 39.6), range: 39.6, seatY: 31, x0: 26, cx: 205, iconY: 54 + 66.6 + 16.6 },
    { ...dockTrack(seatY, seatY, R), range: R, seatY, x0: 26, cx: 26, iconY: seatY },
    { ...dockTrack(seatY + 33.3, seatY, R), range: R, seatY, x0: 26, cx: 66, iconY: seatY + 33.3 },
  ];
  for (const c of cases) {
    const s = dockSpans(c);
    for (let st = 0; st <= 200; st += 0.7) {
      const p = dockProgress(st, c.st0, c.range);
      if (p === 0) continue;   // 还没起步：图标层这枚不显示，行里那枚照常在
      const want = dockPoint(p, c);
      assert.ok(Math.abs(lerp(s.yA, s.yB, at(s.y, st)) - want.y) < 1e-6, `y @${st}`);
      assert.ok(Math.abs(lerp(c.x0, c.cx, ease(at(s.x, st))) - want.x) < 1e-6, `x @${st}`);
      // 竖向就是这一行此刻的位置（到座位线为止）
      assert.ok(Math.abs(want.y - Math.max(c.seatY, c.iconY - st)) < 1e-6, `row @${st}`);
      if (st >= s.lab[1]) assert.equal(labelFade(p), 0);
    }
    assert.ok(s.show[1] - s.show[0] > 0 && s.x[1] > s.x[0] && s.y[1] > s.y[0]);
  }
});
