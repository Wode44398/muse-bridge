// 变更日志与归属：回执认领、等会话收工、最晚的赢、推断、外部、用户、索引不盖章、改名、停机期间的变化、回声、账号隔离。
// 假时钟、假在跑表、假会话状态；监听关掉（真监听在 watch.test.mjs）；全在临时目录里。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, unlinkSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, setSpace, setSpaceMemory } from '../spaces.mjs';
import { busTap, busPublish } from '../../runtime/bus.mjs';
import { noteWrites, noteUserWrite, noteUnknownWrite, touchDir, ledgerForDir, changesAfter, syncWatches, _setJournalDeps, _resetJournal, _tickJournal, _journalInflight, _journalStates, _notePending, MEMORY_EVENT } from './journal.mjs';
import { _reloadLedgers, _resetLedgers } from './ledger.mjs';
import { readEditor } from './stamp.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-journal-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
const ctx = { kind: 'admin', key: 'k-journal', dataDir: path.join(tmp, 'data'), cwd: tmp, configDir: path.join(tmp, 'cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
const other = { kind: 'admin', key: 'k-other', dataDir: path.join(tmp, 'data2'), cwd: tmp, agents: ['claude'] };
const P = path.join(tmp, 'ws');
const M = path.join(P, 'memory');
mkdirSync(M, { recursive: true });
mkdirSync(path.join(tmp, 'outside'), { recursive: true });
setSpace(ctx, { path: P, on: true });
setSpaceMemory(ctx, P, { memoryDir: M, memorySource: 'workspace' });

let clock = Date.parse('2026-12-06T00:00:00Z');
let runs = [];
const sessState = new Map();
const events = [];
const untap = busTap((key, obj) => { if (key === ctx.key && obj && obj.type === MEMORY_EVENT) events.push(obj); });
function deps() {
  _setJournalDeps({
    now: () => clock, watch: false,
    liveRuns: () => runs,
    sessionState: (_c, agent, sid) => sessState.get(`${agent}:${sid}`) || 'idle',
    sessionCwd: () => P,
  });
}
deps();
test.after(async () => { untap(); _resetJournal(); await Promise.allSettled(_journalInflight()); _resetLedgers(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const note = (name, by = 'codex') => `---\nname: ${name}\ndescription: d\nmetadata:\n  type: project\n  last_edited_by: ${by}\n  modified: 2026-12-06T00:00:00.000Z\n---\n\n正文 ${Math.random()}\n`;
const fileOf = (rel) => path.join(M, ...rel.split('/'));
const later = async (ms = 3000) => { clock += ms; await _tickJournal(); };
const lastEntry = () => { const l = ledgerForDir(ctx, M).log; return l[l.length - 1]; };

test('第一次对账只建清单、不记日志', async () => {
  writeFileSync(fileOf('MEMORY.md'), '# 索引\n');
  writeFileSync(fileOf('seed.md'), note('seed'));
  touchDir(ctx, M, P);
  await _tickJournal();
  const led = ledgerForDir(ctx, M);
  assert.deepEqual(Object.keys(led.files).sort(), ['MEMORY.md', 'seed.md']);
  assert.equal(led.log.length, 0);
});

test('Claude 钩子回执：会话还在干活时不定下；收工后记 claude、sure，并把写错的 last_edited_by 改正（只改两行）', async () => {
  writeFileSync(fileOf('a.md'), note('a', 'codex'));
  sessState.set('claude:s1', 'working');
  assert.equal(noteWrites(ctx, { agent: 'claude', sid: 's1', files: [fileOf('a.md')], via: 'hook', at: clock, origin: 'user' }), 1);
  await later();
  assert.equal(ledgerForDir(ctx, M).log.length, 0, '还在干活');
  sessState.set('claude:s1', 'idle');
  await later();
  const e = lastEntry();
  assert.deepEqual([e.file, e.op, e.by, e.session, e.via, e.sure, e.origin, e.claimed, e.stamped], ['a.md', 'create', 'claude', 'claude:s1', 'hook', true, 'user', 'codex', true]);
  const text = readFileSync(fileOf('a.md'), 'utf8');
  assert.equal(readEditor(text), 'claude');
  assert.match(text, /modified: 2026-12-06T00:00:0\d\.000Z/);
  assert.equal(ledgerForDir(ctx, M).files['a.md'].claimed, 'claude', '清单跟上改后的内容');
  const ev = events[events.length - 1];
  assert.equal(ev.dir, M);
  assert.deepEqual(ev.changes, [{ file: 'a.md', op: 'create', by: 'claude', sure: true }]);
  // 回声：监听报了这次盖章写的变化 → 不出新日志
  const n = ledgerForDir(ctx, M).log.length;
  _notePending(ctx, M, 'a.md');
  await later();
  assert.equal(ledgerForDir(ctx, M).log.length, n);
});

test('两家的轮末回执都可能是最后一版：不确定、不盖章，by 按文件自称（在回执方之内），候选两家', async () => {
  const src = note('b', 'agy');
  writeFileSync(fileOf('b.md'), src);
  noteWrites(ctx, { agent: 'codex', sid: 'x1', files: [{ path: fileOf('b.md'), op: 'create' }], via: 'turn', at: clock - 100 });
  noteWrites(ctx, { agent: 'agy', sid: 'g1', files: [fileOf('b.md')], via: 'turn', at: clock });
  await later();
  const e = lastEntry();
  assert.deepEqual([e.by, e.session, e.sure, [...e.candidates].sort()], ['agy', 'agy:g1', false, ['agy:g1', 'codex:x1']]);
  assert.equal(e.stamped, undefined, '不确定：不盖章');
  assert.equal(readFileSync(fileOf('b.md'), 'utf8'), src);
});

test('没有回执：空间里有轮在跑就等；收尾后恰好一个 → 推断（sure:false、不盖章）', async () => {
  const src = note('c', 'codex');
  writeFileSync(fileOf('c.md'), src);
  runs = [{ agent: 'claude', sessionId: 's9', cwd: path.join(P, 'sub'), state: 'running' }];
  _notePending(ctx, M, 'c.md');
  await later();
  assert.notEqual(lastEntry().file, 'c.md', '有轮在跑：等它的轮末回执');
  runs = [];
  busPublish(ctx.key, { type: 'run.end', sessionId: 's9' });
  await later();
  const e = lastEntry();
  assert.deepEqual([e.file, e.by, e.session, e.sure, e.via], ['c.md', 'claude', 'claude:s9', false, 'watch']);
  assert.equal(readFileSync(fileOf('c.md'), 'utf8'), src, '推断的不盖章');
});

test('两个轮都可能 → by:null + candidates；没人在跑 → 外部', async () => {
  writeFileSync(fileOf('d.md'), note('d'));
  busPublish(ctx.key, { type: 'agy.run', sessionId: 'g7', live: false });
  busPublish(ctx.key, { type: 'codex.run', sessionId: 'x7', live: false });
  _notePending(ctx, M, 'd.md');
  await later();
  const e = lastEntry();
  assert.equal(e.by, null);
  assert.ok(e.candidates.includes('agy:g7') && e.candidates.includes('codex:x7'));
  clock += 120_000;   // 「刚收尾」过期
  writeFileSync(fileOf('d.md'), note('d') + 'x');
  _notePending(ctx, M, 'd.md');
  await later();
  const f = lastEntry();
  assert.deepEqual([f.op, f.by, f.sure, f.candidates], ['modify', null, false, undefined]);
});

test('推断按「文件变化的那一刻」：A 在跑、B 50 秒前收工 → A；没人在跑、B 10 秒前收工 → 外部；A、B 都在跑 → 候选两个；写完 1 秒内 A 收工、事件随后才到 → 仍是 A', async () => {
  const A = { agent: 'claude', sessionId: 'sA', cwd: P, state: 'running' };
  const B = { agent: 'agy', sessionId: 'sB', cwd: path.join(P, 'sub'), state: 'running' };
  const end = (r) => busPublish(ctx.key, r.agent === 'claude' ? { type: 'run.end', sessionId: r.sessionId } : { type: 'agy.run', sessionId: r.sessionId, live: false });
  const wrote = (name) => { writeFileSync(fileOf(name), note(name.replace('.md', ''))); _notePending(ctx, M, name); };
  // ① B 50 秒前收工，A 在跑时文件变了；之后 A 收工才定下（那时 A 也成了「刚收尾」——不影响）
  clock += 60_000;
  end(B);
  clock += 50_000;
  runs = [A];
  wrote('p1.md');
  await later();
  assert.notEqual(lastEntry().file, 'p1.md', 'A 还在跑：等它的轮末回执');
  runs = []; end(A);
  await later();
  assert.deepEqual([lastEntry().file, lastEntry().by, lastEntry().session, lastEntry().sure, lastEntry().via, lastEntry().candidates], ['p1.md', 'claude', 'claude:sA', false, 'watch', undefined]);
  // ② 没人在跑，B 10 秒前收工 → 外部
  clock += 60_000;
  end(B);
  clock += 10_000;
  wrote('p2.md');
  await later();
  assert.deepEqual([lastEntry().file, lastEntry().by, lastEntry().candidates], ['p2.md', null, undefined]);
  // ③ A、B 都在跑
  clock += 60_000;
  runs = [A, B];
  wrote('p3.md');
  runs = []; end(A); end(B);
  await later();
  assert.equal(lastEntry().file, 'p3.md');
  assert.equal(lastEntry().by, null);
  assert.deepEqual([...lastEntry().candidates].sort(), ['agy:sB', 'claude:sA']);
  // ④ A 写完、1 秒内收工，事件随后才到
  clock += 60_000;
  runs = [A];
  writeFileSync(fileOf('p4.md'), note('p4'));
  runs = []; end(A);
  clock += 1000;
  _notePending(ctx, M, 'p4.md');
  await later();
  assert.deepEqual([lastEntry().file, lastEntry().by, lastEntry().session, lastEntry().sure], ['p4.md', 'claude', 'claude:sA', false]);
});

test('用户保存：记 user、不盖章；索引文件：记了但不盖章', async () => {
  const src = note('e', 'codex');
  writeFileSync(fileOf('e.md'), src);
  assert.equal(noteUserWrite(ctx, [fileOf('e.md')]), 1);
  await later();
  assert.deepEqual([lastEntry().by, lastEntry().via, lastEntry().sure], ['user', 'save', true]);
  assert.equal(readFileSync(fileOf('e.md'), 'utf8'), src);
  writeFileSync(fileOf('MEMORY.md'), '# 索引\n- [甲](a.md) — 钩子\n');
  noteWrites(ctx, { agent: 'claude', sid: 's1', files: [fileOf('MEMORY.md')], via: 'hook', at: clock });
  await later();
  assert.deepEqual([lastEntry().file, lastEntry().by, lastEntry().claimed, lastEntry().stamped], ['MEMORY.md', 'claude', undefined, undefined]);
  assert.equal(readFileSync(fileOf('MEMORY.md'), 'utf8'), '# 索引\n- [甲](a.md) — 钩子\n');
});

test('一删一建同内容 → 改名；删除单记', async () => {
  renameSync(fileOf('e.md'), fileOf('e2.md'));
  noteWrites(ctx, { agent: 'codex', sid: 'x2', files: [fileOf('e.md'), fileOf('e2.md')], via: 'turn', at: clock });
  await later();
  const e = lastEntry();
  assert.deepEqual([e.op, e.file, e.from, e.by], ['rename', 'e2.md', 'e.md', 'codex']);
  assert.equal(ledgerForDir(ctx, M).files['e.md'], undefined);
  unlinkSync(fileOf('d.md'));
  noteWrites(ctx, { agent: 'agy', sid: 'g1', files: [fileOf('d.md')], via: 'turn', at: clock });
  await later();
  assert.deepEqual([lastEntry().op, lastEntry().file, lastEntry().by], ['delete', 'd.md', 'agy']);
});

test('认不出是谁的写入（noteUnknownWrite）：by:null、sure:false、via 照给、不盖章；它按哈希钉住最后一版时，覆盖时刻的轮末回执也翻不了案', async () => {
  const src = note('u', 'codex');
  writeFileSync(fileOf('u.md'), src);
  assert.equal(noteUnknownWrite(ctx, [fileOf('u.md')], { via: 'op' }), 1);
  await later();
  const e = lastEntry();
  assert.deepEqual([e.file, e.by, e.session, e.via, e.sure, e.stamped], ['u.md', null, undefined, 'op', false, undefined]);
  assert.equal(readFileSync(fileOf('u.md'), 'utf8'), src, '不盖章');
  writeFileSync(fileOf('u.md'), src + '再改\n');
  noteUnknownWrite(ctx, fileOf('u.md'));
  noteWrites(ctx, { agent: 'agy', sid: 'g5', files: [fileOf('u.md')], via: 'turn', at: clock + 1 });
  await later();
  const f = lastEntry();
  assert.deepEqual([f.by, f.sure, f.contested], [null, false, ['agy:g5']]);
  assert.equal(noteWrites(ctx, { agent: null, files: [fileOf('u.md')] }), 0, 'noteWrites 不认 agent:null（只有 noteUnknownWrite 能记「认不出」）');
});

test('只收本账号已钉住目录里的 .md；乱给参数不抛', () => {
  assert.equal(noteWrites(ctx, { agent: 'claude', sid: 's', files: [path.join(tmp, 'outside', 'x.md')] }), 0);
  assert.equal(noteWrites(ctx, { agent: 'claude', sid: 's', files: [fileOf('x.txt'), fileOf('.hidden.md'), 'rel.md'] }), 0);
  assert.equal(noteWrites(other, { agent: 'claude', sid: 's', files: [fileOf('a.md')] }), 0, '别的账号没钉这个目录');
  for (const bad of [undefined, null, {}, { agent: 'claude' }, { agent: 'claude', files: 'x' }, { agent: 3, files: [1, null, {}] }]) assert.equal(noteWrites(ctx, bad), 0);
  assert.equal(noteWrites(null, { agent: 'claude', files: [fileOf('a.md')] }), 0);
});

test('停机期间的变化：重启后对账记 offline；changesAfter 排除自己', async () => {
  _reloadLedgers();
  _resetJournal(); deps();
  writeFileSync(fileOf('seed.md'), note('seed', 'kimi'));
  writeFileSync(fileOf('new.md'), note('new'));
  touchDir(ctx, M, P);
  await _tickJournal();
  const led = ledgerForDir(ctx, M);
  const off = led.log.filter((e) => e.via === 'offline');
  assert.deepEqual(off.map((e) => `${e.op}:${e.file}`).sort(), ['create:new.md', 'modify:seed.md']);
  assert.equal(off.find((e) => e.file === 'seed.md').claimed, 'kimi');
  assert.ok(off.every((e) => e.at === clock && Number.isFinite(e.mtime)), 'at 用发现的时刻，文件自己的修改时刻另存');
  const all = changesAfter(ctx, M, { afterSeq: 0, limit: 100 });
  assert.equal(all.seq, led.seq);
  const notMine = changesAfter(ctx, M, { afterSeq: 0, excludeRef: 'claude:s1', limit: 100 });
  assert.ok(notMine.changes.every((c) => c.session !== 'claude:s1'));
  assert.ok(all.changes.length > notMine.changes.length);
});

test('监听被撤（超上限）之后再碰到这个目录：重新挂上并重扫一遍', async () => {
  const { unwatchDir, isWatching } = await import('./watch.mjs');
  _setJournalDeps({ watch: true });
  touchDir(ctx, M, P);
  const st = _journalStates().find((s) => s.dir === M);
  assert.ok(st && isWatching(st.id), '挂上了');
  unwatchDir(st.id);                                  // 监听层撤掉它（上层不知道）
  assert.equal(isWatching(st.id), false);
  touchDir(ctx, M, P);
  assert.ok(isWatching(st.id), '重新挂上');
  unwatchDir(st.id);
  _setJournalDeps({ watch: false });
});

test('syncWatches：空间关掉就撤掉这个目录', async () => {
  syncWatches(ctx);
  setSpace(ctx, { path: P, on: false });
  syncWatches(ctx);
  assert.equal(noteWrites(ctx, { agent: 'claude', sid: 's', files: [fileOf('a.md')] }), 0);
});
