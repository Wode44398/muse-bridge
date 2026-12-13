// 工具栏液态玻璃的两段物理（搜索拉开、菜单倒出来）：不需要浏览器，逐帧推进后看形状与节奏。
// 钉住的是样稿阶段踩过的形状坑——静止时不许有平滑并集（会胀 k/4）、胶囊和菜单之间只许经颈子相连（平行边会结蹼）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchFx, SEARCH_H } from './fdLiquidSearch.js';
import { createPour, POUR_GAP } from './fdLiquidPour.js';

const DT = 1 / 120;
const run = (fx, secs, on) => { let busy = true, t = 0; while (t < secs && busy) { busy = fx.step(DT, on); t += DT; } return t; };

test('搜索：从头到尾是一条干净的胶囊（高 32、不带融合），到位只过冲一两像素', () => {
  const s = createSearchFx();
  const rest = s.prims(300, 16);
  assert.equal(rest.length, 1);
  assert.equal(rest[0].w, SEARCH_H); assert.equal(rest[0].h, SEARCH_H);
  s.expand(200);
  let maxW = 0;
  for (let t = 0; t < 1; t += DT) {
    s.step(DT); maxW = Math.max(maxW, s.width);
    const ps = s.prims(300, 16);
    // 拉开途中让左端鼓成水滴、身体变细，读起来像根骨头（12-07 维护者：「做的太怪了」）
    assert.equal(ps.length, 1); assert.equal(ps[0].h, SEARCH_H); assert.ok(!ps[0].k);
    assert.ok(Math.abs(ps[0].x + ps[0].w - 300) < 1e-9, '右端钉住');
  }
  assert.ok(Math.abs(s.width - 200) < .1);
  assert.ok(maxW > 200.5 && maxW < 205, `到位过冲一两像素（${maxW.toFixed(1)}）`);
  assert.ok(s.look().x > .99, '× 已经长出来');
});

test('搜索：收起时先等字和 × 回去，收成圆钮那一刻弹一下（只一次）', () => {
  const s = createSearchFx();
  s.expand(180); run(s, 2);
  assert.equal(s.collapse(), true);
  assert.equal(s.collapse(), false, '已经在收，再收不重来');
  s.step(.02);
  assert.ok(Math.abs(s.width - 180) < .5, '左端稍后才动');
  let pops = 0;
  run(s, 2, () => pops++);
  assert.equal(pops, 1);
  assert.ok(Math.abs(s.width - SEARCH_H) < .1);
  assert.equal(s.prims(300, 16).length, 1);
});

const HOST = { x: 700, y: 9, w: 66, h: 32 };
const mk = (o = {}) => createPour({ host: HOST, btnX: 717, w: 196, h: 208, barW: 860, ...o });

test('菜单：右半边的胶囊往左对齐、停在胶囊下面，不越出工具栏', () => {
  const p = mk();
  assert.equal(p.Mr.y, HOST.y + HOST.h + POUR_GAP);
  assert.ok(p.Mr.x + p.Mr.w <= 860 - 8 && p.Mr.x >= 8);
  assert.equal(p.Mr.x + p.Mr.w, HOST.x + HOST.w);
  const left = createPour({ host: { x: 60, y: 9, w: 32, h: 32 }, btnX: 76, w: 240, h: 200, barW: 860 });
  assert.equal(left.Mr.x, 60);
  const tall = mk({ h: 900, maxH: 300 });
  assert.ok(tall.Mr.tall && tall.Mr.h === 300);
});

test('菜单：颈子在 110–190ms 断开，断开前胶囊和本体只经颈子相连', () => {
  const p = mk();
  let brokeAt = -1, t = 0, checked = 0;
  while (t < .3) {
    p.step(DT, { onBreak: () => { brokeAt = t; } });
    t += DT;
    if (!p.broken) {
      const prims = p.prims(7);
      const hostBody = prims.find((q) => q.g === 7 && q.body);
      const v = p.view();
      // 液滴离开胶囊口以后，本体在胶囊那一组里不许再带融合半径（否则胶囊底边和菜单上沿之间结蹼）
      if (v.T > p.Cb + 1) { assert.ok(!(hostBody?.k > 0), `t=${t.toFixed(3)} 本体与胶囊直接平滑并集`); checked++; }
    }
  }
  assert.ok(checked > 3);
  assert.ok(brokeAt > .11 && brokeAt < .19, `断开在 ${(brokeAt * 1000).toFixed(0)}ms`);
  run(p, 2);
  const prims = p.prims(7);
  assert.equal(prims.length, 1, '停稳后只剩菜单本体');
  assert.ok(!prims[0].k);
  const v = p.view();
  assert.ok(v.live && v.settled);
  assert.ok(Math.abs(v.B - v.T - p.Mr.h) < .1 && Math.abs(v.R - v.L - p.Mr.w) < .1);
});

test('菜单：收起约 0.2 秒回流进胶囊；回流途中再点从当前形状掉头', () => {
  const p = mk();
  run(p, 2);
  p.close();
  let caught = 0;
  const dur = run(p, 1, { onCatch: () => caught++ });
  assert.equal(caught, 1);
  assert.ok(dur > .15 && dur < .25, `收起用了 ${(dur * 1000).toFixed(0)}ms`);
  assert.equal(p.prims(7).length, 0);

  const q = mk();
  run(q, 2);
  q.close();
  for (let i = 0; i < 8; i++) q.step(DT);
  const h0 = q.view().B - q.view().T;
  q.reopen();
  assert.equal(q.phase, 'open');
  q.step(DT);
  const h1 = q.view().B - q.view().T;
  // 带着回流的速度（约 1000px/s）续走一帧是 8px 上下；跳回终态会差上百像素
  assert.ok(Math.abs(h1 - h0) < 20, `掉头不跳（${(h1 - h0).toFixed(1)}）`);
  // 带着惯性再收几帧（约 30ms）就掉头往回长
  let lo = h1;
  for (let i = 0; i < 16; i++) { q.step(DT); lo = Math.min(lo, q.view().B - q.view().T); }
  assert.ok(lo > h0 - 25, `掉头前多收的一段很短（${(h0 - lo).toFixed(1)}）`);
  assert.ok(q.view().B - q.view().T > lo + 15, '随后往回长');
  run(q, 2);
  assert.ok(q.view().settled && !q.done);
});

test('减少动态效果：一步到位', () => {
  const p = mk({ reduce: true });
  p.step(DT);
  assert.ok(p.view().settled);
  const s = createSearchFx();
  s.expand(160, true);
  assert.equal(s.width, 160);
});
