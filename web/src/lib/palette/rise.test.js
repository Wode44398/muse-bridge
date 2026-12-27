// 电脑面板的几何（rise.js）：起点和 Dock 严丝合缝，途中面板不从搜索框两边漏出来，到位后不相叠、都在窗口里。
import test from 'node:test';
import assert from 'node:assert/strict';
import { RISE, places, seedOf, riseAt, sheetAt, peekAt, dusk } from './rise.js';
import { barAt } from './pull.js';
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const WIN = [[1081, 704], [1440, 900], [2560, 1440], [920, 620], [760, 560]];
const dockOf = (vw, vh) => ({ x: (vw - 480) / 2, y: vh - 90, w: 480, h: 68, r: 30 });

test('合着时搜索框正好是 Dock，面板整个藏在它背后', () => {
  for (const [vw, vh] of WIN) {
    const t = places({ vw, vh }), z = { dock: dockOf(vw, vh) }, b = barAt(0, z, t.bar);
    for (const k of ['x', 'y', 'w', 'h', 'r']) near(b[k], z.dock[k]);
    const a = riseAt(0, z, b, t.panel);
    const k = z.dock; assert.ok(a.y > k.y && a.y + a.h < k.y + k.h && a.x > k.x && a.x + a.w < k.x + k.w); assert.equal(a.tone, 0); assert.equal(a.lift, 0);
  }
});
test('到位后两块不相叠、对齐、都在窗口里；窗口窄时只有一栏', () => {
  for (const [vw, vh] of WIN) {
    const t = places({ vw, vh }), z = { dock: dockOf(vw, vh) }, b = barAt(1, z, t.bar), a = riseAt(1, z, b, t.panel);
    for (const k of ['x', 'y', 'w', 'h']) near(a[k], t.panel[k]);
    near(a.x, b.x); near(a.w, b.w); near(b.y - a.y - a.h, RISE.gap); assert.ok(a.y >= RISE.top - 0.01 && a.x >= RISE.side - 0.01 && b.y + b.h <= vh);
    assert.equal(t.two, vw >= RISE.two);
  }
});
test('分开之前面板不从搜索框两边漏出来；上沿一路往上不回头', () => {
  for (const [vw, vh] of WIN) for (const lag of [0, 0.1, 0.25]) for (const from of ['dock', 'seed']) {
    const t = places({ vw, vh }), z = { dock: from === 'dock' ? dockOf(vw, vh) : seedOf(t.bar) };
    let y = Infinity;
    for (let i = 0; i <= 200; i++) {
      const p = i / 200, b = barAt(Math.max(0, Math.min(1, p + 0.12 - lag)), z, t.bar), a = riseAt(p, z, b, t.panel);
      if (a.y + a.h > b.y + b.h * 0.6) assert.ok(a.x >= b.x - 0.01 && a.x + a.w <= b.x + b.w + 0.01, `${vw} ${from} p=${p}`);
      assert.ok(a.y <= y + 1e-6); y = a.y;
    }
  }
});
test('细看要等玻璃抽得够宽才显出来；到位时全都露全', () => {
  for (const f of [sheetAt, (p) => peekAt(p, 0), dusk]) { assert.equal(f(0), 0); assert.equal(f(1), 1); }
  const t = places({ vw: 1081, vh: 704 }), z = { dock: dockOf(1081, 704) };
  for (let i = 0; i <= 100; i++) { const p = i / 100, a = riseAt(p, z, barAt(1, z, t.bar), t.panel); if (peekAt(p, t.panel.w - a.w) > 0.02) assert.ok(a.w > t.panel.w - 34, `p=${p} 只有 ${a.w} 宽`); }
});
