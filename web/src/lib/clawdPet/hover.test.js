// 鼠标悬停的感知（lib/clawdPet/hover.js）：一串指针位置 → 发生了什么。
// 纯 JS，不起浏览器：node --test web/src/lib/clawdPet/hover.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hover } from './hover.js';

// 他：身体中线 x=300，脚底 y=400，一格 2 像素 → 身子占 x 276..324、y 368..400
const B = { x: 300, y: 400, u: 2 };
const types = (evs) => evs.map((e) => e.type + (e.dir ? (e.dir > 0 ? '+' : '-') : ''));
// 按固定间隔喂一串点，收集所有事件
function feed(h, pts, t0 = 0, step = 16) { const out = []; pts.forEach((p, i) => out.push(...h.move({ x: p[0], y: p[1] }, B, t0 + i * step))); return out; }

test('慢慢移上去、移开：只有进和出', () => {
  const h = new Hover();
  const evs = feed(h, [[240, 385], [250, 385], [260, 385], [270, 385], [280, 385], [290, 385], [330, 385]]);
  assert.deepEqual(types(evs).filter((t) => t !== 'near'), ['enter', 'leave']);
});

test('从侧面快速撞上来：往另一边推', () => {
  assert.deepEqual(types(feed(new Hover(), [[200, 385], [240, 385], [280, 385]])).filter((t) => t.startsWith('bump')), ['bump+']);
  assert.deepEqual(types(feed(new Hover(), [[400, 385], [360, 385], [320, 385]])).filter((t) => t.startsWith('bump')), ['bump-']);
});

test('快到两次采样之间直接跨过了他：照样算撞；从头顶上方掠过不算', () => {
  assert.deepEqual(types(feed(new Hover(), [[200, 385], [400, 385]])), ['bump+']);
  assert.deepEqual(types(feed(new Hover(), [[200, 300], [400, 300]])), []);
});

test('从上面快速敲下来', () => {
  assert.ok(types(feed(new Hover(), [[300, 300], [300, 340], [300, 380]])).includes('bonk'));
  assert.ok(!types(feed(new Hover(), [[300, 360], [300, 362], [300, 364], [300, 366], [300, 368], [300, 370]])).includes('bonk'));   // 慢慢落下来不算
});

test('从远处凑到跟前报一次，八秒内再凑不重复报', () => {
  const h = new Hover();
  assert.ok(types(feed(h, [[600, 392], [500, 392], [360, 392]])).includes('near'));
  assert.ok(!types(feed(h, [[600, 392], [500, 392], [360, 392]], 2000)).includes('near'));
  assert.ok(types(feed(h, [[600, 392], [500, 392], [360, 392]], 12000)).includes('near'));
});

test('绕着他转两圈：晕；转到一半掉头不算', () => {
  const ring = (turns, n = 40, dir = 1) => Array.from({ length: Math.round(turns * n) + 1 }, (_, i) => [300 + Math.cos((dir * i * Math.PI * 2) / n) * 70, 384 + Math.sin((dir * i * Math.PI * 2) / n) * 70]);
  assert.deepEqual(types(feed(new Hover(), ring(2))).filter((t) => t.startsWith('orbit')), ['orbit+']);
  assert.deepEqual(types(feed(new Hover(), ring(2, 40, -1))).filter((t) => t.startsWith('orbit')), ['orbit-']);
  assert.deepEqual(types(feed(new Hover(), ring(1.2))).filter((t) => t.startsWith('orbit')), []);
  const h = new Hover(), a = ring(1), back = ring(1, 40, -1);
  assert.deepEqual(types([...feed(h, a), ...feed(h, back, a.length * 16)]).filter((t) => t.startsWith('orbit')), []);
});

test('在他身上来回蹭：掉头三次报一次，接着蹭接着报', () => {
  const h = new Hover(), sweep = [];
  for (let k = 0; k < 6; k++) for (let i = 0; i <= 4; i++) sweep.push([290 + (k % 2 ? 20 - i * 5 : i * 5), 385]);
  const rubs = types(feed(h, sweep)).filter((t) => t === 'rub');
  assert.ok(rubs.length >= 2, '蹭了 ' + rubs.length + ' 次');
  assert.deepEqual(types(feed(new Hover(), [[290, 385], [292, 385], [290, 385], [292, 385], [290, 385], [292, 385], [290, 385]])).filter((t) => t === 'rub'), []);   // 手抖不算
});

test('悬在头顶不动：逗他，最多三次；动一下重新算', () => {
  const h = new Hover();
  h.move({ x: 300, y: 320 }, B, 0);                       // 头顶（y=368）上方 48 像素
  assert.equal(h.rest(B, 500), null);
  assert.deepEqual(h.rest(B, 1000), { type: 'tease', n: 1, h: 48 });
  assert.equal(h.rest(B, 1500), null);
  assert.equal(h.rest(B, 2700).n, 2);
  assert.equal(h.rest(B, 4400).n, 3);
  assert.equal(h.rest(B, 9000), null);
  h.move({ x: 310, y: 320 }, B, 9100);
  assert.equal(h.rest(B, 10100).n, 1);
});

test('停在他站的那条线上、离他有点远：过一会儿他过来看，二十秒内不再来', () => {
  const h = new Hover();
  h.move({ x: 420, y: 396 }, B, 0);
  assert.equal(h.rest(B, 2000), null);
  assert.deepEqual(h.rest(B, 3300), { type: 'beside', x: 420 });
  h.move({ x: 430, y: 396 }, B, 5000);
  assert.equal(h.rest(B, 9000), null);
  assert.equal(h.rest(B, 26000).type, 'beside');
  // 紧挨着他、或者在输入框里（脚底下方）不算
  const k = new Hover(); k.move({ x: 320, y: 396 }, B, 0); assert.equal(k.rest(B, 5000), null);
  const j = new Hover(); j.move({ x: 420, y: 440 }, B, 0); assert.equal(j.rest(B, 5000), null);
});

test('鼠标离开页面：位置忘掉', () => {
  const h = new Hover();
  h.move({ x: 300, y: 320 }, B, 0); h.reset();
  assert.equal(h.rest(B, 5000), null);
});
