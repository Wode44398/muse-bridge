// Claude 侧栏入口收进标题行的纯计算：座位怎么排、图标走哪条路。
import test from 'node:test';
import assert from 'node:assert/strict';
import { seatPlan, needShelf, shelfPlan, turnPoint, launchAt, releaseAt, mouthY, MOUTH, passUnder, inkAt, tripMs, springStep } from './sideDock.js';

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

test('路线：先沿自己那一行走，再拐上去，两头正好落在行里和座位上；途中没有直角也没有跳', () => {
  const g = { x0: 26, y0: 62, cx: 205, cy: 31 };
  assert.deepEqual(turnPoint(0, g), { x: 26, y: 62 });
  const end = turnPoint(1, g);
  assert.ok(Math.abs(end.x - 205) < 1e-9 && Math.abs(end.y - 31) < 1e-9);
  assert.equal(turnPoint(0.5, g).y, 62);
  let a = turnPoint(0, g), dir = 0, len = 0;
  for (let i = 1; i <= 400; i++) {
    const b = turnPoint(i / 400, g), d = Math.atan2(a.y - b.y, b.x - a.x);
    assert.ok(Math.abs(d - dir) < 0.05, `拐得太急 @${i}`);
    len = Math.max(len, Math.hypot(b.x - a.x, b.y - a.y)); a = b; dir = d;
  }
  assert.ok(len < 0.6);
  // 座位就在原地（架子上的头一行）
  assert.deepEqual(turnPoint(0.4, { x0: 26, y0: 70, cx: 26, cy: 70 }), { x: 26, y: 70 });
});

test('放手：头一行滚一点就走，停在放手点上手抖不会来回跳；原地那枚一动就换手', () => {
  assert.equal(launchAt(70.6, 54), 6);
  assert.ok(Math.abs(launchAt(70.6 + 66.6, 54) - 65.2) < 1e-9);
  assert.equal(launchAt(70.6, 90, true), 0.5);
  for (const st0 of [0.5, 6, 65]) assert.ok(releaseAt(st0) < st0 && releaseAt(st0) > 0);
});

test('换手：起步那一刻和行里那枚一样浓淡；行已经滚没了就从透明出来', () => {
  assert.equal(inkAt(0, 54 + 30, 54, 100), 1);
  assert.ok(Math.abs(inkAt(0, 54 + 12, 54, 100) - 0.5) < 1e-9);
  assert.equal(inkAt(0, 20, 54, 100), 0);
  assert.equal(inkAt(28, 20, 54, 100), 1);
});

test('弹簧：不过冲，帧间隔忽长忽短走出来的位置一样', () => {
  const run = (steps) => { const s = { p: 0, v: 0 }; let max = 0; for (const dt of steps) { springStep(s, 1, dt, 460); max = Math.max(max, s.p); } return { ...s, max }; };
  const even = run(Array(12).fill(1 / 60)), rough = run([3 / 60, 1 / 60, 5 / 60, 1 / 60, 2 / 60]);
  assert.ok(Math.abs(even.p - rough.p) < 1e-9);
  const done = run(Array(80).fill(1 / 60));
  assert.equal(done.p, 1); assert.equal(done.v, 0); assert.ok(done.max <= 1);
});

// 照 SideDock.svelte 的次序把整段滚动推一遍：三种布局 × 几种滚法，任何一刻两枚都不相压（18px 的框里笔画最宽约 14px，按 15 判）、也不碰字标，
// 停下后要么在座位上、要么在行里
const HEAD = 54, ROW = 33.3, RC = 16.6;
const LAYOUTS = {
  标题行: { edge: 54, cy: 31, gap: 64, items: [[0, 167], [1, 197], [4, 227]] },
  手机抽屉: { edge: 54, cy: 31, gap: 64, items: [[0, 167], [1, 207], [2, 247], [4, 287]] },
  架子: { edge: 90, cy: 70.6, gap: 90, items: [[0, 26], [1, 66], [2, 106], [4, 146]] },
};
const wheel = (n, from, dir) => (t) => { let s = from; for (let i = 0; i < n; i++) s += dir * 100 * (1 - (1 - Math.min(1, Math.max(0, (t - i * 190) / 150))) ** 3); return Math.max(0, s); };
const SCROLLS = {
  慢拖下: (t) => Math.min(220, t * 0.12), 慢拖上: (t) => Math.max(0, 220 - t * 0.12),
  滚轮下: wheel(3, 0, 1), 滚轮上: wheel(4, 300, -1), 滚轮上停在半路: wheel(1, 250, -1),
  甩下: (t) => 1400 * (1 - Math.exp(-t / 260)), 甩上: (t) => Math.max(0, 1400 - 1800 * (1 - Math.exp(-t / 260))),
  来回搓: (t) => (t < 2000 ? 90 + 90 * Math.sin(t / 110) : 90),
};
for (const [ln, m] of Object.entries(LAYOUTS)) for (const [sn, scroll] of Object.entries(SCROLLS)) for (const phase of [0, 5, 11]) test(`整段走一遍：${ln} · ${sn} · 帧相位 ${phase}`, () => {
  const x0 = 26, its = m.items.map(([row, cx]) => {
    const iconY = HEAD + RC + row * ROW, still = cx === x0, st0 = launchAt(iconY, m.edge, still), on = scroll(0) > st0 ? 1 : 0;
    return { cx, iconY, still, st0, p: on, v: 0, target: on, back: 0, dir: 0 };
  });
  const travel = SCROLLS[sn] !== SCROLLS.来回搓;
  let last = -1e9;
  for (let t = phase; t < 4200; t += 1000 / 60) {
    const st = scroll(t);
    const want = its.map((c) => (st <= 0.25 ? 0 : st > c.st0 ? 1 : st < releaseAt(c.st0) ? 0 : c.target));
    let i = its.findIndex((c, k) => want[k] && !c.target);
    its.forEach((c, k) => { if (!want[k] && c.target) i = k; });
    if (i >= 0 && (its[i].still || t - last >= (want[i] ? m.gap : 16))) { its[i].target = want[i]; if (!its[i].still) last = t; if (its[i].dir && its[i].dir !== want[i] * 2 - 1) its[i].back++; its[i].dir = want[i] * 2 - 1; }
    const ahead = [], seen = [];
    for (const c of its) {
      const live = c.iconY - st;
      springStep(c, c.target, 1 / 60, tripMs(c.target ? 460 : 380, c.cx - x0, m.edge + MOUTH - m.cy));
      if (!(c.p > 0 || c.target)) { if (live > m.edge + 9) seen.push({ x: x0, y: live }); continue; }
      const at = c.still ? { x: x0, y: Math.max(m.cy, live) } : passUnder(turnPoint(c.p, { x0, y0: mouthY(live, m.edge), cx: c.cx, cy: m.cy }), ahead);
      if (!c.still) ahead.push(at);
      if (c.still || inkAt(at.x - x0, live, m.edge, st) > 0.35) seen.push(at);
      if (!c.still) assert.ok(at.y - 9 > 38 || at.x - 9 > 126, `碰到字标 @${t | 0}ms`);
    }
    for (let a = 0; a < seen.length; a++) for (let b = a + 1; b < seen.length; b++) {
      const d = Math.hypot(seen[a].x - seen[b].x, seen[a].y - seen[b].y);
      assert.ok(d >= 15, `两枚相压 ${d.toFixed(1)} @${t | 0}ms`);
    }
  }
  for (const c of its) { assert.ok(c.p === 0 || c.p === 1); if (travel) assert.equal(c.back, 0, '只往一个方向滚，图标不该折返'); }
});
