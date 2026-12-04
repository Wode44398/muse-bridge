// 桌宠的地形（lib/clawdPet/terrain.js）：哪块能站、站在哪、从这块到那块怎么过去。
// 纯 JS，不起浏览器：node --test web/src/lib/clawdPet/terrain.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { BODY, spansOf, footing, plan, jumpPath, jumpClear, jumpTop, walkable, box, touching } from './terrain.js';

const g = { u: 2, W: 390, H: 844 };
const blk = (key, cat, plat, left, top, right, bottom, o = {}) => ({ key, cat, plat, left, top, right, bottom, pref: o.pref ?? 1, inset: o.inset ?? 0 });

// 手机上聊天页滚到底：芯片折成两行（第一行一颗「设备」，第二行「目录」和「分支」），下面是输入框
const moon = blk('moon', 'chips', true, 8, 724, 147, 749, { pref: 2 });
const dir = blk('dir', 'chips', true, 8, 755, 266, 780, { pref: 2 });
const branch = blk('branch', 'chips', true, 274, 755, 342, 780, { pref: 2 });
const desk = blk('desk', 'desk', true, 8, 793, 382, 891, { pref: 3, inset: 14 });
const phone = [moon, dir, branch, desk];

const feetOn = (P, x) => x - BODY.feet * g.u >= P.left + P.inset - 0.5 && x + BODY.feet * g.u <= P.right - P.inset + 0.5;

test('芯片折成两行：每颗芯片各算各的，脚底下都踩着真东西', () => {
  assert.deepEqual(spansOf(desk, phone, g), []);                       // 输入框上面整条都被第二行芯片挡着
  assert.deepEqual(spansOf(moon, phone, g), [[25, 131]]);
  assert.deepEqual(spansOf(dir, phone, g), [[177, 250]]);              // 左半截头顶压着「设备」那颗，只剩右半截
  assert.deepEqual(spansOf(branch, phone, g), [[290, 326]]);
  for (const P of phone) for (const [a, b] of spansOf(P, phone, g)) { assert.ok(feetOn(P, a), P.key + ' ' + a); assert.ok(feetOn(P, b), P.key + ' ' + b); }
  // 旧的毛病：第一行的上沿、第二行的宽度合成一块，站在「设备」右边的半空里
  assert.ok(!spansOf(moon, phone, g).some(([a, b]) => b > 147));
});

test('站的地方头顶身高范围内不能有别的块；一行字不能站，但要让开', () => {
  const note = blk('note', 'chips', false, 100, 755, 220, 780);
  const sp = spansOf(desk, [desk, note], g);
  assert.ok(sp.every(([a, b]) => b <= 100 - 24 - 6 || a >= 220 + 24 + 6), JSON.stringify(sp));
  assert.deepEqual(spansOf(note, [desk, note], g).length, 1);           // 本身的几何能算，但它不是能站的块（plat=false），规划时不会去
});

test('块比他的脚还窄：站不上去', () => {
  const tiny = blk('tiny', 'chips', true, 100, 700, 128, 724);
  assert.deepEqual(spansOf(tiny, [tiny], g), []);
});

test('跳的轨迹：两头对得上，最高点就是给的高度', () => {
  const p = jumpPath(100, 400, 160, 360, 330);
  assert.deepEqual(p(0), { x: 100, y: 400 });
  assert.ok(Math.abs(p(1).y - 360) < 1e-6 && Math.abs(p(1).x - 160) < 1e-6);
  let top = Infinity; for (let i = 0; i <= 1000; i++) top = Math.min(top, p(i / 1000).y);
  assert.ok(Math.abs(top - 330) < 0.5, String(top));
});

test('从下面正对着一块往上跳会撞进它；从它旁边起跳绕得上去', () => {
  const floor = blk('floor', 'desk', true, 0, 400, 390, 500), shelf = blk('shelf', 'chips', true, 100, 350, 200, 375);
  const bl = [floor, shelf];
  const up = (x0, x1) => jumpClear(jumpPath(x0, 400, x1, 350, jumpTop(400, 350, x1 - x0, g)), bl, g, null);
  assert.equal(up(150, 150), false);
  assert.equal(up(240, 180), true);
});

test('在同一块上走：身子蹭进头顶的块就走不过去', () => {
  assert.equal(walkable(desk, 40, 360, phone, g), false);
  const wide = blk('wide', 'desk', true, 0, 793, 390, 891);
  assert.equal(walkable(wide, 40, 360, [wide], g), true);
});

test('芯片突然冒出来插在他身上：从里面蹦到芯片上面（先跳第二行，不会想一步跳上第一行）', () => {
  const inside = new Set(touching(box(195, 793, g), phone.filter((b) => b !== desk), null));
  assert.ok(inside.has(dir));
  const r = plan({ P: desk, x: 195, y: 793, inside }, new Set([dir]), phone, g, () => 0.5);
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].type, 'jump');
  assert.equal(r.steps[0].P, dir);
  assert.ok(r.steps[0].x >= 177 && r.steps[0].x <= 250);
  // 要上第一行：先跳上第二行，再跳上去
  const r2 = plan({ P: desk, x: 195, y: 793, inside }, new Set([moon]), phone, g, () => 0.5);
  const moves = r2.steps.filter((s) => s.type !== 'walk');
  assert.deepEqual(moves.map((s) => s.P.key), ['dir', 'moon']);
  assert.equal(moves[0].type, 'jump');
  assert.ok(['jump', 'climb'].includes(moves[1].type), moves[1].type);   // 第二行到第一行差 15 格：跳上去、或者站在「设备」那颗的墙根扒着爬上去，都行
});

test('桌面上：从输入框空着的地方跳上（或者扒着边沿爬上）旁边那排芯片', () => {
  const G = { u: 2, W: 1149, H: 900 };
  const chip1 = blk('c1', 'chips', true, 195, 758, 259, 782, { pref: 2 }), chip2 = blk('c2', 'chips', true, 265, 758, 408, 782, { pref: 2 });
  const comp = blk('desk', 'desk', true, 195, 792, 955, 890, { pref: 3, inset: 14 });
  const bl = [chip1, chip2, comp];
  const r = plan({ P: comp, x: 700, y: 792, inside: new Set() }, new Set([chip1, chip2]), bl, G, () => 0.5);
  const kinds = r.steps.map((s) => s.type);
  assert.ok(kinds.includes('jump') || kinds.includes('climb'), kinds.join());
  assert.ok(!kinds.includes('cloud'));
  const last = r.steps[r.steps.length - 1];
  assert.ok(spansOf(last.P, bl, G).some(([a, b]) => last.x >= a - 1 && last.x <= b + 1));
  // 起跳点不在芯片正下方
  const before = r.steps.length > 1 ? r.steps[r.steps.length - 2].x : 700;
  assert.ok(before > 408 + BODY.half * 2, String(before));
});

test('高出一截、跳不上去的台子：站到墙根扒着边沿爬上去', () => {
  const G = { u: 2, W: 600, H: 600 };
  const floor = blk('floor', 'desk', true, 0, 400, 600, 500), wall = blk('wall', 'chips', true, 200, 330, 320, 400, { pref: 2 });
  const r = plan({ P: floor, x: 500, y: 400, inside: new Set() }, new Set([wall]), [floor, wall], G, () => 0);
  const c = r.steps.find((s) => s.type === 'climb');
  assert.ok(c, r.steps.map((s) => s.type).join());
  assert.equal(c.side, 1);
  assert.equal(c.edge, 320);
  assert.ok(c.x < 320 && c.x > 200);
});

test('离得很远（输入框到用量卡）：驾云过去', () => {
  const G = { u: 2, W: 1149, H: 900 };
  const stats = blk('stats', 'stats', true, 195, 151, 675, 451, { inset: 6 }), comp = blk('desk', 'desk', true, 195, 792, 955, 890, { pref: 3, inset: 14 });
  const r = plan({ P: comp, x: 575, y: 792, inside: new Set() }, new Set([stats]), [stats, comp], G, () => 0.5);
  assert.deepEqual(r.steps.map((s) => s.type), ['cloud']);
  assert.equal(r.steps[0].P, stats);
});

test('已经站在目标上能站的地方：不用动；没有目标：null', () => {
  assert.deepEqual(plan({ P: branch, x: 300, y: 755, inside: new Set() }, new Set([branch]), phone, g), { cost: 0, steps: [] });
  assert.equal(plan({ P: branch, x: 300, y: 755, inside: new Set() }, new Set(), phone, g), null);
});

test('站的位置：脚的范围按块的圆角往里收', () => {
  assert.deepEqual(footing(desk, g), [8 + 14 + 16, 382 - 14 - 16]);
});
