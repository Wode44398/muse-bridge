// 节奏（lib/petTempo.js）用在 Clawd 身上：Claude 一两秒换一个工具时，他手上换不换道具。用真的状态表（scenes.js 的 SCENES）。
// 纯 JS，不起浏览器：node --test web/src/lib/clawdPet/tempo.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Tempo, follow } from '../petTempo.js';
import { SCENES, kitOf } from './scenes.js';

// 按 Claude 的一串状态（[状态名, 持续毫秒]）走一遍，和引擎一样：状态一变就问一次，问的时候说了「过多久再问」就到点再问。
// 回他换过的道具：[{ at, to }]（同一件道具上改个状态名不算换）
function run(trace, step = 20) {
  const t = new Tempo(); let now = 0, want = 'idle', was = 'idle', t0 = 0, due = null;
  const log = [];
  const settle = () => {
    due = null;
    const { to, wait } = follow(t, SCENES, want, was, now - t0, now);
    if (wait) due = now + wait;
    if (to === was) return;
    if (kitOf(to) !== kitOf(was)) { t0 = now; log.push({ at: now, to }); }
    was = to;
  };
  for (const [s, d] of trace) {
    if (s !== want) {
      want = s;
      if (s === 'idle') t.reset(now); else if (SCENES[s].urgent) t.rest(now); else t.request(kitOf(s), s, SCENES[s].w, now);
      settle();
    }
    for (let e = 0; e < d; e += step, now += step) if (due != null && now >= due) settle();
  }
  return Object.assign(log, { end: now, doing: was });
}
const kits = (log) => log.map((x) => kitOf(x.to));
// 每件道具拿了多久（最后一件到结尾）
const holds = (log) => log.map((x, i) => ({ kit: kitOf(x.to), ms: (i + 1 < log.length ? log[i + 1].at : log.end) - x.at }));

// 一次典型的快手活：想一下、读一下、搜一下、写一句、改一下、跑一下……最后写回答
const BURST = [['think', 2000], ['read', 400], ['think', 1500], ['search', 600], ['think', 1200], ['read', 300], ['compose', 1200], ['think', 900],
  ['write', 3500], ['think', 1400], ['code', 2500], ['think', 1000], ['read', 300], ['think', 800], ['write', 2200], ['think', 1500], ['code', 6000],
  ['think', 2500], ['read', 500], ['think', 1000], ['write', 1800], ['compose', 6000]];

test('一串碎步：Claude 换了二十多回，他只换两回——开工想事情，改文件干上了拿出电脑，写回答时换成本子', () => {
  const log = run(BURST);
  assert.deepEqual(kits(log), ['think', 'computer', 'notebook']);
});

test('一两百毫秒的读和搜攒不够分：手上的不放下', () => {
  const log = run([['think', 3000], ['read', 300], ['think', 1000], ['search', 400], ['think', 1000], ['read', 250], ['think', 2000]]);
  assert.deepEqual(kits(log), ['think']);
});

test('随机的快手活（固定种子）：每分钟换道具不超过 6 回；除了想事情，每件至少拿 4 秒', () => {
  let seed = 7;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647, U = (a, b) => a + r() * (b - a);
  let n = 0, ms = 0;
  for (let k = 0; k < 30; k++) {
    const tr = [];
    for (let i = 0; i < 25; i++) {
      tr.push(['think', U(500, 3000)]);
      if (r() < 0.35) tr.push(['compose', U(500, 2000)]);
      const x = r();
      tr.push(x < 0.35 ? ['read', U(200, 900)] : x < 0.55 ? ['search', U(200, 1200)] : x < 0.8 ? ['write', U(800, 5000)] : ['code', U(400, 8000)]);
    }
    tr.push(['compose', U(3000, 10000)]);
    const log = run(tr);
    n += log.length - 1; ms += log.end;
    for (const h of holds(log).slice(0, -1)) if (h.kit !== 'think') assert.ok(h.ms >= 4000, `${h.kit} 只拿了 ${h.ms}ms`);
  }
  assert.ok(n / (ms / 60000) <= 6, `每分钟换了 ${(n / (ms / 60000)).toFixed(1)} 回`);
});

test('跑命令和改文件来回穿插：一直敲同一台电脑，不在笔记本电脑和台式机之间换', () => {
  const log = run([['code', 3000], ['think', 800], ['write', 2500], ['think', 600], ['code', 1500], ['write', 4000], ['think', 1000], ['code', 3000]]);
  assert.deepEqual(kits(log), ['computer']);
  assert.equal(log[0].to, 'code');                       // 先拿出来的是笔记本电脑，后面改文件也接着用它
});

test('本子上读和写：本子不收起来，状态名跟着最新的走', () => {
  const log = run([['read', 3000], ['compose', 2000], ['read', 1500], ['compose', 3000]]);
  assert.deepEqual(kits(log), ['notebook']);
  assert.equal(log.doing, 'compose');
});

test('干净地换活儿照样跟得上：想 8 秒再跑 20 秒命令，2 秒内拿出电脑；跑完命令想 30 秒，10 秒内放下', () => {
  const a = run([['think', 8000], ['code', 20000]]);
  assert.deepEqual(kits(a), ['think', 'computer']);
  assert.ok(a[1].at - 8000 <= 2000, `用了 ${a[1].at - 8000}ms`);
  const b = run([['code', 15000], ['think', 30000]]);
  assert.deepEqual(kits(b), ['computer', 'think']);
  assert.ok(b[1].at - 15000 <= 10000, `用了 ${b[1].at - 15000}ms`);
});

test('等你批准：马上换过去，批了马上回来干活；等得再久，等完也不会被「等你」的分顶回去', () => {
  const log = run([['code', 6000], ['blocked', 30000], ['code', 20000]]);
  assert.deepEqual(kits(log), ['computer', 'blocked', 'computer']);
  assert.equal(log[1].at, 6000);
  assert.equal(log[2].at, 36000);
});

test('收工马上收；下一轮从头攒，上一轮的分不带过来', () => {
  const log = run([['code', 20000], ['idle', 2000], ['read', 3000]]);
  assert.deepEqual(kits(log), ['computer', 'idle', 'notebook']);
  assert.equal(log[1].at, 20000);
  assert.equal(log[2].at, 22000);                         // 开工也是马上：从闲着到干活不看节奏
});

test('分的半衰期：一直干一件，攒到上限的一半要一个半衰期；不干了，过一个半衰期落一半', () => {
  const t = new Tempo({ half: 1000 }), tau = 1000 / Math.LN2;
  t.request('a', 'a', 1, 0);
  assert.ok(Math.abs(t.score('a', 1000) - tau / 2) < 1e-6);
  t.request('b', 'b', 1, 1000);
  assert.ok(Math.abs(t.score('a', 2000) - tau / 4) < 1e-6);
  t.rest(2000);
  const b = t.score('b', 2000);
  assert.ok(Math.abs(t.score('b', 3000) - b / 2) < 1e-6);
});
