// node --test web/src/look/leaf.test.js —— 扇面变成额度：两头对得上，中间没有坏数，百分数和别处加得起来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ARC, HOLE, SWEEP, blade, fill } from './fan.js';
import { between, draw, leftPct, onFan, rib, win } from './leaf.js';

const nums = (d) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => +m[0]), box = (d) => { const p = []; for (const m of d.replace(/A\S+ \S+ 0 0 0 /g, 'L').matchAll(/[MLQ ](-?[\d.]+) (-?[\d.]+)/g)) p.push([+m[1], +m[2]]); return { l: Math.min(...p.map((x) => x[0])), r: Math.max(...p.map((x) => x[0])), t: Math.min(...p.map((x) => x[1])), b: Math.max(...p.map((x) => x[1])) }; };
const R = 187, off = (Math.PI - SWEEP) / 2, one = SWEEP / 5, bay = (i) => ({ from: off + one * i, till: off + one * (i + 1), mid: off + one * (i + .5), out: 0, m: 1, cx: 196, R, g: 1.8, G: 4.4, rA: R * ARC, r0: R * HOLE, u: 1 });
const stand = { x: 36, y: 292, q: Math.PI / 2, w: 32, h: 112, k: 0, fan: 0, cut: 5, ga: 0, gb: 0, gi: -.4, o: 3.5, i: 0 };

test('刚接过来的那一刻和扇子上画的是同一片：角、斜切、缝都对得上', () => {
  for (const i of [0, 2, 4]) for (const s of [0, 1]) for (const v of [1, .4]) {
    const b = bay(i), a0 = s ? b.mid : b.from, a1 = s ? b.till : b.mid, r1 = b.rA + b.g / 2, mine = nums(draw(onFan(b, s, 226), 1, v)), fan = nums(blade(196, 226, a0, a1, r1, fill(v, r1, R), s ? [b.g, b.G] : [b.G, b.g], { o: 4, i: 2.4, cut: true }));
    assert.equal(mine.length, fan.length); assert.ok(mine.every((n, k) => Math.abs(n - fan[k]) < .6), `${i} ${s} ${v}`);
  }
});
test('立直以后：底边平、两边竖直、底在水面线上，填几成就高几成', () => {
  const b = box(draw(stand, 2, 1)); assert.ok(Math.abs(b.l - 20) < .3 && Math.abs(b.r - 52) < .3 && Math.abs(b.b - 292) < .3 && Math.abs(b.t - 180) < .3, JSON.stringify(b));
  const h = box(draw(stand, 1, .5)); assert.ok(Math.abs(292 - h.t - 56) < .5); assert.equal(rib(stand, 1, 28, 2, 0), '');
});
test('中间每一步都没有坏数，左右不翻面', () => {
  for (const i of [0, 1, 2, 3, 4]) for (const s of [0, 1]) for (let t = 0; t <= 1.0001; t += .05) for (const v of [0, .004, .3, 1]) {
    const S = between(onFan(bay(i), s, 226), stand, t, win(t, .02, .8)); for (const d of [draw(S, 1, v), draw(S, 3, v), rib(S, 2, 28, 1.8, 1 - t)]) assert.ok(!/NaN|Infinity|undefined/.test(d));
  }
});
test('还剩百分之几：和用掉的加起来是 100；没用光的不写 0，用过一点点不写成没用过之外的数', () => {
  for (const [left, want] of [[1, 100], [0, 0], [.004, 1], [.855, 85], [.86, 86], [.9999, 100], [1.02, 100]]) assert.equal(leftPct(left), want, String(left));
});
