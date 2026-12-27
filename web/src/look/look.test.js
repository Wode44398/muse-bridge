// node --test web/src/look/look.test.js —— 画图用的纯函数：石头、水纹、桥怎么排、引出线、用量曲线、状态表、选项。
import test from 'node:test';
import assert from 'node:assert/strict';
import { circles, grain, cuts, density, fisheye, flat, latency, reading, ripples, road, row, runs, slot, stones, vault } from './geom.js';
import { LADDER, along, camber, plan, poles, stoneFor, weave } from './bridge.js';
import { blend, coarse, tide } from './tide.js';
import { STATE, WRITES, conflictAsk, drawn, outcome, toneOf } from './states.js';
import { openLayer } from './layers.js';
import { fitsSegment, norm, stop } from './options.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('石缝：龙门石居中，两边对称；不足一块的是没有石缝的一圈；从左脚起的那种最后一块画短', () => {
  for (const n of [3, 6, 7.4, 12]) {
    const J = cuts(n), k = (J.length - 2) / 2;
    near(J[0], 0); near(J.at(-1), Math.PI);
    near((J[k] + J[k + 1]) / 2, Math.PI / 2);
    J.forEach((a, i) => near(a + J[J.length - 1 - i], Math.PI));
  }
  assert.equal(cuts(1).length, 2);   // 只有一整圈，没有石缝
  assert.equal(row(7).length, 8);
  const r = row(6.5); near(r[7] - r[6], (r[1] - r[0]) / 2, 1e-3);
});

test('按时间码石头：两脚轮流往拱顶，每格恰好一次，龙门石最后', () => {
  const N = 11, seen = Array.from({ length: N }, (_, j) => slot(j, N));
  assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: N }, (_, i) => i));
  assert.equal(seen.at(-1), 5);
  assert.deepEqual(seen.slice(0, 4), [0, 10, 1, 9]);
  const J = cuts(7), paths = (laid) => stones(0, 0, 40, 50, J, { laid }).split('M').length - 1;
  assert.equal(paths(0), 0); assert.equal(paths(3), 3); assert.equal(paths(J.length - 1), J.length - 1);
});

test('平拱：半圆是它的特例；压扁以后拱顶高度不变、两脚还在原处', () => {
  assert.deepEqual(flat(50, 50), { r: 50, e: 0, a0: 0, t: 0, h: 50 });
  const F = flat(200, 60); near(F.r - F.e, 60); near(Math.sqrt(F.r ** 2 - (F.e + F.t) ** 2), 200, 1e-6);
});

test('水纹：几成就有几道，最后一道按零头缩短；水浅时道数变少，交界处两套合起来仍是一套的浓度', () => {
  assert.equal(ripples(0, 0, 100, 0).length, 0);
  assert.equal(ripples(0, 0, 100, .5).length, 5);
  assert.equal(ripples(0, 0, 100, .53).length, 6);
  assert.equal(ripples(0, 0, 100, 1).length, 10);
  for (const h of [8, 14.6, 20, 31, 90]) near(density(h).reduce((n, d) => n + d[1], 0), 1, .02);
  assert.deepEqual(density(90).map((d) => d[0]), [10]); assert.deepEqual(density(20).map((d) => d[0]), [5]); assert.deepEqual(density(8).map((d) => d[0]), [3]);
});

test('孔里的读数：半径不到 36（手机 26）完全不写，字号封在 12 到 52', () => {
  assert.equal(reading(34, false).on, 0); assert.equal(reading(36, false).on, 1);
  assert.equal(reading(24, true).on, 0); assert.equal(reading(26, true).on, 1);
  assert.equal(reading(20).size, 12); assert.equal(reading(300).size, 52); near(reading(100).size, 38);
});

test('桥面盖得住每一孔，两岸也不沉到水里', () => {
  const arcs = [{ c: 60, r: 40 }, { c: 260, r: 125, h: 180 }, { c: 520, r: 30 }], y = 318, D = road(vault(arcs, 13, 24, 0, 600), arcs, y, 13);
  for (const a of arcs) assert.ok(D.yAt(a.c) <= y - a.r - 12.9, `${a.c}`);
  for (let x = 0; x <= 600; x += 20) assert.ok(D.yAt(x) < y - 1);
  assert.equal(D.path(5, 5.2), '');
});

test('滑桥放大：指下那一点不动，次序不乱', () => {
  near(fisheye(.4, .4, 2), .4); near(fisheye(0, .4, 2), 0); near(fisheye(1, .4, 2), 1);
  const L = Array.from({ length: 21 }, (_, i) => fisheye(i / 20, .4, 3)); L.reduce((a, b) => { assert.ok(b > a); return b; });
});

test('线路圈：延迟越大圈越大，每十倍一大格', () => {
  const L = latency(false); near(L.of(1), 54); near(L.of(1000), 228); near(L.of(10) - L.of(1), L.of(100) - L.of(10)); near(L.share(1000), 1); assert.equal(L.of(5000), L.of(1000));
});
test('线路圈：延迟差不多的让开，次序不变，不出尺头；没有记录的格子连成段', () => {
  const m = circles([{ id: 'a', ms: 24 }, { id: 'b', ms: 25 }, { id: 'c', ms: 990 }, { id: 'd', ms: 1000 }, { id: 'e', ms: 4000 }], false), r = 'abcde'.split('').map((k) => m.get(k).r);
  near(r[0], latency(false).of(24)); for (let i = 1; i < r.length; i++) assert.ok(r[i] - r[i - 1] >= 10.99, r.join());
  assert.ok(r.at(-1) <= 228.001); near(m.get('e').share, 1);
  assert.deepEqual(runs(new Set([0, 1, 2, 46, 47]), 48), [[0, 3], [46, 48]]); assert.deepEqual(runs(new Set(), 48), []);
});

const make = (ws, st = 'running') => ws.map((w, i) => ({ id: 'm' + i, w, st }));
const lay = (list, total, o = {}) => plan(list, list.map((i) => i.id), 'w', total, { S: 1000, min: 18, weight: (i) => i.w, ...o });

test('桥怎么排：不足三个不并；三个起并成一孔；待处理的不并而是补到最小宽度', () => {
  const two = lay(make([60, 1, 1]), 100); assert.equal(two.rest, null);
  const L = make([60, 1, 1, 1, 1]), P = lay(L, 100);
  assert.equal(P.rest.ids.size, 4); assert.equal(P.rest.sum, 4); assert.equal(P.rest.run, 4); assert.equal(P.rest.solo, 1);
  const K = lay(L, 100, { keep: (i) => i.id === 'm1' });
  assert.equal(K.rest.ids.size, 3); assert.equal(K.at.get('m1').rest, false); near(K.at.get('m1').w, .018);
});

test('桥怎么排：各家之和超过总量时两岸之间就是各家之和，总量落在线上；没超时右边是空的', () => {
  const over = lay(make([40, 40, 40]), 100); assert.equal(over.L, 120); near(over.cap, 100 / 120); near(over.free, 1);
  const under = lay(make([20, 30]), 100); assert.equal(under.cap, null); near(under.free, .5); near(under.at.get('m1').x, .2);
  const many = lay(make(Array(300).fill(1)), 100, { keep: () => true }); let end = 0; for (const p of many.at.values()) end = Math.max(end, p.x + p.w); assert.ok(end <= 1 + 1e-9, String(end));
});

test('先后：最大的居中往两侧递减；加人时原有的不动；走掉的留在原处收窄', () => {
  const a = make([6, 4, 3, 2, 1]), s = camber(a); assert.equal(Math.abs(s.indexOf('m0') - 2) <= 1, true);
  const w = s.map((id) => a.find((i) => i.id === id).w), top = w.indexOf(6); for (let i = 1; i <= top; i++) assert.ok(w[i] >= w[i - 1]); for (let i = top + 1; i < w.length; i++) assert.ok(w[i] <= w[i - 1]);
  assert.deepEqual(camber([...a, { id: 'new', w: 2.5 }], s).filter((id) => id !== 'new'), s);
  assert.deepEqual(weave(['a', 'c'], ['a', 'b', 'c'], ['b']), ['a', 'b', 'c']);
  assert.deepEqual(weave(['c', 'd'], ['a', 'b', 'c'], ['a', 'b']), ['a', 'b', 'c', 'd']);
});

test('引出线：最要紧的先占地方，彼此不压，不出两岸，不压页头', () => {
  const list = Array.from({ length: 6 }, (_, i) => ({ id: 'n' + i, x: 100 + i * 60, rank: i === 3 ? 0 : 1, w: 130, wb: 150 })), out = poles(list, { yAt: () => 220, left: 28, right: 700, top: 126 });
  assert.ok(out.some((p) => p.id === 'n3')); assert.ok(out.length < list.length);
  for (const p of out) { assert.ok(p.l >= 28 && p.r <= 700 && p.top >= 126); for (const q of out) if (q !== p) assert.ok(p.l >= q.r || q.l >= p.r || p.top >= q.top + q.h || q.top >= p.top + p.h, p.id + ' 压着 ' + q.id); }
});

test('一块石头是多少：最大的一孔不超过 12 块', () => {
  assert.equal(stoneFor(6 * 1024, LADDER.mem), 512); assert.equal(stoneFor(20, LADDER.cpu), 2); assert.equal(stoneFor(9999, LADDER.sto), 500);
  assert.ok(along(60) > .08 && along(60) < .13); assert.ok(along(3600) > .6 && along(3600) < .8); assert.equal(along(0), 0);
});

test('用量曲线：停着是 0、没有记录是断开、还没读到是切断，三种不一样', () => {
  const v = Array.from({ length: 289 }, (_, i) => (i < 100 ? .5 : i < 150 ? null : i < 200 ? 0 : .8)), H = { d: { v, p: v, step: 1 / 12 }, w: { v: Array(169).fill(.5), p: Array(169).fill(.6), step: 1 }, m: { v: Array(181).fill(.5), p: Array(181).fill(.6), step: 4 } };
  const val = (h) => blend(H, h, coarse(24));
  assert.equal(val(24 - 120 / 12), null); assert.equal(val(24 - 170 / 12).v, 0); near(val(0).v, .8);
  const T = tide({ x0: 0, x1: 240, y: 100, amp: 50, span: 24, val }); assert.equal(T.gaps.length, 1); near(T.gaps[0][0], 100 / 12 * 10, 1.5); assert.equal(T.ink, null);
  const cut = tide({ x0: 0, x1: 240, y: 100, amp: 50, span: 24, edge: 3, val }); assert.ok(!/L240 /.test(cut.all)); assert.ok(tide({ x0: 0, x1: 240, y: 100, amp: 50, span: 24, cursor: 20, val }).ink);
  assert.deepEqual(coarse(24), [0, 0]); assert.deepEqual(coarse(168), [1, 0]); assert.deepEqual(coarse(720), [1, 1]);
});

test('十二种状态各画各的；抬起来的都带颜色；读不到的不画石缝', () => {
  assert.equal(Object.keys(STATE).length, 12);
  const looks = Object.keys(STATE).map((s) => JSON.stringify(drawn(s)));
  // 已休眠与已停止、已暂停与已归档本来就画得一样，靠字分开
  assert.equal(new Set(looks).size, 10);
  for (const s of Object.values(STATE)) if (s.lift) assert.ok(s.key);
  assert.equal(drawn('unknown').seams, false); assert.equal(drawn('running', { stale: true }).solid, 0);
});

test('写操作的结果：没落实的空心，不确定的虚线，能重试的给动作；半秒内办完的不出字', () => {
  for (const s of ['saving', 'waiting', 'rejected', 'reverted', 'unverified']) assert.ok(WRITES.includes(s), s);   // runUserChange() 的几种结果
  assert.equal(outcome('saved'), null); assert.equal(outcome(''), null);
  assert.deepEqual([outcome('saving').hollow, outcome('saving').delay, outcome('waiting').delay], [true, 400, 0]);
  assert.equal(outcome('rejected', '整机内存不足').text, '保存失败，已还原：整机内存不足'); assert.equal(outcome('rejected').act, 'retry');
  assert.deepEqual([outcome('unverified').dashed, outcome('unverified').act], [true, 'recheck']);
  const got = []; const a = conflictAsk({ label: '内存', mine: '6 GB', theirs: '4 GB', onpick: (x) => got.push(x) }); a.fn(0); a.fn(1); assert.deepEqual(got, [false, true]); assert.equal(a.opts[0].d, '4 GB');
});

test('选项：短的直接摆成分段；一组单选只占一个 Tab 位', () => {
  assert.equal(fitsSegment(['关闭', '仅查看', '可操作']), true); assert.equal(fitsSegment(['手动', '接受编辑', '绕过权限模式']), false); assert.equal(fitsSegment(['Off', 'View', 'Control']), true); assert.equal(fitsSegment(['a', 'b', 'c', 'd']), false); assert.equal(fitsSegment([{ value: 1, label: '低', desc: '说明' }, { value: 2, label: '高' }]), false);
  const L = norm(['a', 'b', 'c']); assert.deepEqual(L.map((_, i) => stop(L, 'b', i)), [-1, 0, -1]); assert.deepEqual(L.map((_, i) => stop(L, 'x', i)), [0, -1, -1]);
});

test('待处理的记号：平台给的 sev 和自己写的 tone 都认', () => {
  assert.deepEqual([{ sev: 'critical' }, { sev: 'warning' }, { sev: 'info' }, { tone: 'err' }, { tone: 'warn' }, {}].map(toneOf), ['err', 'warn', 'warn', 'err', 'warn', 'warn']);
});

test('开着的几层：Esc 只关最上面那一层，给没给返回层都一样；没有层时不碰 Esc', () => {
  const doc = new EventTarget(), was = globalThis.document, got = [], shell = []; globalThis.document = doc;
  const esc = (o = {}) => { const e = Object.assign(new Event('keydown', { cancelable: true, bubbles: true }), { key: 'Escape', ...o }); doc.dispatchEvent(e); return e.defaultPrevented; };
  try {
    const lk = { layer: (close) => { shell.push(close); return () => shell.splice(shell.indexOf(close), 1); } }, a = openLayer({}, () => got.push('a')), b = openLayer(lk, () => got.push('b')); assert.equal(shell.length, 1);
    assert.equal(esc(), true); b(); b(); assert.equal(shell.length, 0); esc({ isComposing: true }); esc({ key: 'Enter' }); esc(); a(); assert.equal(esc(), false); assert.deepEqual(got, ['b', 'a']);
  } finally { globalThis.document = was; }
});

test('份数太多时一块当几份，一孔不超过 24 块', () => { for (const [n, k] of [[1, 1], [17, 17], [24, 24], [25, 12.5], [60, 12], [480, 24]]) assert.equal(grain(n), k); });
