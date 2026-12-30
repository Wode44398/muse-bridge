import { test } from 'node:test';
import assert from 'node:assert/strict';
import { petMood, liveMood, petSnap, petEvents, MoodGate, moodKit, limitUntil, isLongTurn } from './detect.js';

const turn = (o = {}) => ({ key: 'k1', live: true, status: 'think', rows: [], answer: '', shown: 0, ...o });
const thread = (t, o = {}) => ({ id: 'th1', turns: t ? [t] : [], ask: null, running: false, ...o });

test('跑着时按最后一条工作记录定心情', () => {
  assert.equal(liveMood(turn()), 'thinking');
  assert.equal(liveMood(turn({ rows: [{ kind: 'think' }] })), 'thinking');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'cmd', status: 'run' }] })), 'command');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'cmd', status: 'ok' }] })), 'thinking');   // 跑完了、下一步还没出来
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'edit', status: 'run' }] })), 'edit');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'edit', status: 'ok' }] })), 'edit');   // 刚改完也算
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'explore', status: 'run' }] })), 'search');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'web', status: 'run' }] })), 'search');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'compact', status: 'run' }] })), 'compact');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'compact', status: 'ok' }] })), 'thinking');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'say', text: '我先看看' }] })), 'reply');
  assert.equal(liveMood(turn({ status: 'exec', rows: [{ kind: 'cmd', status: 'run' }, { kind: 'note', code: 'switch' }] })), 'command');   // 提醒不算
  assert.equal(liveMood(turn({ status: 'write' })), 'reply');
  assert.equal(liveMood(turn({ status: 'ask' })), 'ask');
});

test('线程 → 心情：等你、在跑、额度用完、空闲', () => {
  assert.equal(petMood(null), 'idle');
  assert.equal(petMood(thread(null)), 'idle');
  assert.equal(petMood(thread(turn(), { ask: { qid: 'q' } })), 'ask');
  assert.equal(petMood(thread(turn({ live: false, status: 'done' }))), 'idle');
  assert.equal(petMood(thread(turn({ live: false, status: 'done' }), { running: true })), 'thinking');
  const now = 1_800_000_000_000;
  const lim = (until) => thread(turn({ live: false, status: 'error', error: { message: 'x', limit: { until } } }));
  assert.equal(petMood(lim(null), now), 'limit');
  assert.equal(petMood(lim(now / 1000 + 60), now), 'limit');        // 秒
  assert.equal(petMood(lim(now - 1000), now), 'idle');              // 已经恢复
  assert.equal(petMood(thread(turn({ live: false, status: 'error', error: { message: 'x' } }))), 'idle');
  assert.equal(limitUntil({ until: '2027-01-01T00:00:00Z' }), Date.parse('2027-01-01T00:00:00Z'));
});

test('大活：一分钟以上，或者六步以上', () => {
  assert.equal(isLongTurn(turn({ startedAt: 0, endedAt: 59000 })), false);
  assert.equal(isLongTurn(turn({ startedAt: 0, endedAt: 61000 })), true);
  assert.equal(isLongTurn(turn({ rows: Array.from({ length: 6 }, () => ({ kind: 'cmd' })) })), true);
});

test('一下子的事：发出去、批准、吐字、跑完、出错、停下', () => {
  const t0 = thread(null, { id: '' });
  const live = thread(turn({ key: 'a' }), { id: '' });
  assert.deepEqual(petEvents(petSnap(t0), petSnap(live)), [{ name: 'sent' }]);
  // 新线程拿到 id：同一轮，不算换线程
  const withId = thread(turn({ key: 'a', shown: 3 }), { id: 'th9' });
  assert.deepEqual(petEvents(petSnap(live), petSnap(withId)), [{ name: 'token' }]);
  // 批准
  const asking = thread(turn({ key: 'a', status: 'ask' }), { id: 'th9', ask: { qid: 'q' } });
  const answered = thread(turn({ key: 'a', status: 'exec' }), { id: 'th9' });
  assert.deepEqual(petEvents(petSnap(asking), petSnap(answered)), [{ name: 'answered' }]);
  // 改动统计变多：演一小段改文件（加几行删几行）
  const diffed = thread(turn({ key: 'a', status: 'exec', diff: { a: 3, d: 1, files: [] } }), { id: 'th9' });
  assert.deepEqual(petEvents(petSnap(answered), petSnap(diffed)), [{ name: 'edited', a: 3, d: 1 }]);
  assert.deepEqual(petEvents(petSnap(diffed), petSnap(diffed)), []);
  // 跑完 / 停下 / 出错 / 额度用完不演出错
  const end = (o) => petEvents(petSnap(answered), petSnap(thread(turn({ key: 'a', live: false, ...o }), { id: 'th9' })));
  assert.deepEqual(end({ status: 'done' }), [{ name: 'done', long: false }]);
  assert.deepEqual(end({ status: 'done', startedAt: 0, endedAt: 90000 }), [{ name: 'done', long: true }]);
  assert.deepEqual(end({ status: 'stopped' }), [{ name: 'stopped' }]);
  assert.deepEqual(end({ status: 'error', error: { message: 'x' } }), [{ name: 'error' }]);
  assert.deepEqual(end({ status: 'error', error: { message: 'x', limit: { until: 0 } } }), []);
  // 切到别的线程：什么都不演
  const other = thread(turn({ key: 'z', live: false, status: 'done' }), { id: 'th2' });
  assert.deepEqual(petEvents(petSnap(answered), petSnap(other)), []);
  assert.deepEqual(petEvents(null, petSnap(other)), []);
});

// 按 Codex 的一串心情（[心情, 持续毫秒]）走一遍：和 Pet.svelte 一样，心情一变就问一次，说了「过多久再问」就到点再问。
// 回他换过的「那一件」：[{ at, mood }]（跑命令 ↔ 改文件是同一件，不算换）
function run(trace, step = 20) {
  const g = new MoodGate(); let now = 0, due = null, last = 'idle';
  const log = [];
  const ask = (want) => {
    due = null;
    const r = g.next(want, now);
    if (r.wait) due = now + r.wait;
    if (moodKit(r.mood) !== moodKit(last)) log.push({ at: now, mood: r.mood });
    last = r.mood;
  };
  for (const [m, d] of trace) {
    ask(m);
    for (let e = 0; e < d; e += step, now += step) if (due != null && now >= due) ask(m);
  }
  return Object.assign(log, { end: now, mood: last });
}
const kits = (log) => log.map((x) => moodKit(x.mood));

test('一串碎步：Codex 换了二十回，他只换两回——先想，跑命令打补丁时抱着电脑一直敲，写回答时换成点头', () => {
  const log = run([['thinking', 2000], ['search', 500], ['thinking', 1500], ['command', 700], ['thinking', 1200], ['search', 400], ['reply', 1000],
    ['thinking', 900], ['edit', 2500], ['thinking', 1400], ['command', 3000], ['thinking', 1000], ['search', 300], ['thinking', 800], ['edit', 2000],
    ['thinking', 1500], ['command', 5000], ['thinking', 2000], ['edit', 1500], ['reply', 7000], ['idle', 1000]]);
  assert.deepEqual(kits(log), ['thinking', 'computer', 'reply', 'idle']);
});

test('跑命令和改文件来回换：一直是同一台电脑，心情名跟着最新的走（冒 >_ 还是 + −）', () => {
  const log = run([['command', 3000], ['edit', 1500], ['command', 1200], ['edit', 2000]]);
  assert.deepEqual(kits(log), ['computer']);
  assert.equal(log.mood, 'edit');
});

test('等你批准、额度用完：马上换；批了马上回来；进出空闲也马上换', () => {
  const log = run([['command', 6000], ['ask', 20000], ['command', 5000], ['idle', 2000], ['thinking', 1000]]);
  assert.deepEqual(kits(log), ['computer', 'ask', 'computer', 'idle', 'thinking']);
  assert.deepEqual(log.map((x) => x.at), [0, 6000, 26000, 31000, 33000]);
});

test('干净地换活儿照样跟得上：想 8 秒再跑 20 秒命令，2 秒内抱起电脑', () => {
  const log = run([['thinking', 8000], ['command', 20000]]);
  assert.deepEqual(kits(log), ['thinking', 'computer']);
  assert.ok(log[1].at - 8000 <= 2000, `用了 ${log[1].at - 8000}ms`);
});
