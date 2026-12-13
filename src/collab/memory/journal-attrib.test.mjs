// 归属判定的场景（12-06 复核三换成新模型：「确定」只来自内容哈希对得上的即时回执，只有这种才改署名）。
// 审查给的场景表、tool 回执、迟到投递、迟到回执的时间界、改名 / 移动不盖章，加上卡着用户的会话、无头轮的在跑表、挂起、联接、
// 文件夹级回执、待定项重启还原、大小写、两个空间钉同一个目录、目录后出现。
// 假时钟、假在跑表、假会话状态；监听关着（用 _notePending 模拟原始事件）；全在临时目录里。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, symlinkSync, existsSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, setSpace, setSpaceMemory } from '../spaces.mjs';
import { busTap, busPublish } from '../../runtime/bus.mjs';
import { noteWrites, noteUserWrite, noteSessionWorking, touchDir, adoptFile, ledgerForDir, changesAfter, _setJournalDeps, _resetJournal, _tickJournal, _journalInflight, _notePending, MEMORY_EVENT, CHURN_MAX_MS, WAIT_CAP_MS, decide } from './journal.mjs';
import { _reloadLedgers, _resetLedgers } from './ledger.mjs';
import { readEditor } from './stamp.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-attrib-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
const ctx = { kind: 'admin', key: 'k-attrib', dataDir: path.join(tmp, 'data'), cwd: tmp, configDir: path.join(tmp, 'cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
const P = path.join(tmp, 'ws');
const M = path.join(P, 'memory');
mkdirSync(M, { recursive: true });
setSpace(ctx, { path: P, on: true });
setSpaceMemory(ctx, P, { memoryDir: M, memorySource: 'workspace' });

let clock = Date.parse('2026-12-06T00:00:00Z');
let runs = [];
const sess = new Map();
const events = [];
const untap = busTap((key, obj) => { if (key === ctx.key && obj && obj.type === MEMORY_EVENT) events.push(obj); });
const deps = () => _setJournalDeps({ now: () => clock, watch: false, liveRuns: () => runs, sessionState: (_c, a, s) => sess.get(`${a}:${s}`) || 'idle', sessionCwd: () => P });
deps();
test.after(async () => { untap(); _resetJournal(); await Promise.allSettled(_journalInflight()); _resetLedgers(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const fileOf = (rel) => path.join(M, ...rel.split('/'));
const note = (name, by) => `---\nname: ${name}\ndescription: d\nmetadata:\n  type: project\n  last_edited_by: ${by}\n  modified: ${new Date(clock).toISOString()}\n---\n\n正文 ${Math.random()}\n`;
const write = (rel, by) => { const t = note(rel.replace(/\.md$/, '').replace(/\//g, '-'), by); writeFileSync(fileOf(rel), t); return t; };
const raw = (rel) => _notePending(ctx, M, rel);
const hook = (agent, sid, rel) => noteWrites(ctx, { agent, sid, files: [fileOf(rel)], via: 'hook', at: clock });
// 别家扩展在工具完成那一刻报的（每篇带自己的事件时刻；不给就是现在）
const tool = (agent, sid, rel, at = clock) => noteWrites(ctx, { agent, sid, files: [{ path: fileOf(rel), at }], via: 'tool', at: clock });
const turnEnd = (agent, sid, rel) => noteWrites(ctx, { agent, sid, files: [fileOf(rel)], via: 'turn', at: clock });
const run = (agent, sid, state = 'running', cwd = P) => ({ agent, sessionId: sid, cwd, state });
const later = async (ms = 3000) => { clock += ms; await _tickJournal(); };
const entriesOf = (rel) => ledgerForDir(ctx, M).log.filter((e) => e.file === rel);
const text = (rel) => readFileSync(fileOf(rel), 'utf8');
// 文件的修改时刻在操作系统的钟上（内核按真实的 Date.now() 算文件的年龄）：要模拟「这一版是 ms 毫秒以前写下的」就把修改时刻往回拨
const age = (rel, ms) => { const t = new Date(Date.now() - ms); utimesSync(fileOf(rel), t, t); };
const restart = async () => { _reloadLedgers(); _resetJournal(); deps(); touchDir(ctx, M, P); await _tickJournal(); };

test('准备：建状态、第一次对账', async () => {
  writeFileSync(fileOf('MEMORY.md'), '# 索引\n');
  touchDir(ctx, M, P);
  await _tickJournal();
  assert.equal(ledgerForDir(ctx, M).log.length, 0);
});

// —— 哈希钉住：唯一的「确定」，可以改署名 ——

test('tool 回执（agy）钉住、署名还是上一版的 claude（没更新）→ agy 确定，署名改正', async () => {
  write('ta.md', 'claude'); hook('claude', 'ca0', 'ta.md'); await later();
  write('ta.md', 'claude');
  tool('agy', 'ga', 'ta.md');
  await later();
  const e = entriesOf('ta.md')[1];
  assert.deepEqual([e.by, e.session, e.sure, e.via, e.stamped], ['agy', 'agy:ga', true, 'tool', true]);
  assert.equal(readEditor(text('ta.md')), 'agy');
});

test('tool 回执（codex）钉住、这一段新写了错的署名 dimensio → codex 确定，署名改正', async () => {
  write('tb.md', 'dimensio');
  tool('codex', 'xb', 'tb.md');
  await later();
  const [e] = entriesOf('tb.md');
  assert.deepEqual([e.by, e.sure, e.claimed, e.stamped], ['codex', true, 'dimensio', true]);
  assert.equal(readEditor(text('tb.md')), 'codex');
});

test('tool 回执（dimensio）钉住、没写署名 → dimensio 确定，补上署名', async () => {
  writeFileSync(fileOf('tc.md'), '---\nname: tc\ndescription: d\nmetadata:\n  type: project\n---\n正文\n');
  tool('dimensio', 'db', 'tc.md');
  await later();
  const [e] = entriesOf('tc.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['dimensio', true, true]);
  assert.equal(readEditor(text('tc.md')), 'dimensio');
});

test('迟到投递的即时回执（收下时比事件时刻晚 5 秒以上）不带哈希：只作参考，不确定、不盖章', async () => {
  const t = write('td.md', 'agy');
  tool('agy', 'gd', 'td.md', clock - 6000);
  await later();
  const [e] = entriesOf('td.md');
  assert.deepEqual([e.by, e.session, e.sure, e.stamped], ['agy', 'agy:gd', false, undefined]);
  assert.equal(text('td.md'), t, '文件一个字节都没动');
});

test('事件时刻比这边的钟还快（另一个进程报来的、两边的钟有出入）：按收下的时刻算，照常定下、照常钉住', async () => {
  // 每篇自己的时刻快 30 秒；整条回执的时刻快 12 小时——两种都不能让这一篇卡在「未来」定不下
  write('te.md', 'claude');
  tool('dimensio', 'de', 'te.md', clock + 30_000);
  write('tf.md', 'claude');
  noteWrites(ctx, { agent: 'codex', sid: 'xf', files: [fileOf('tf.md')], via: 'tool', at: clock + 12 * 3600_000 });
  await later();
  const [e] = entriesOf('te.md');
  assert.deepEqual([e && e.by, e && e.sure, e && e.via, e && e.stamped], ['dimensio', true, 'tool', true]);
  assert.ok(e.at <= clock, '条目的时刻不在未来');
  const [f] = entriesOf('tf.md');
  assert.deepEqual([f && f.by, f && f.sure, f && f.stamped], ['codex', true, true]);
  assert.equal(readEditor(text('te.md')), 'dimensio');
  assert.equal(readEditor(text('tf.md')), 'codex');
});

// —— 审查给的场景 ——

test('b Claude 钩子 → agy 再改（只有轮末回执）→ Claude 先收工 → agy 轮末回执：agy、不确定，Claude 记成也改过，文件不动', async () => {
  runs = [run('agy', 'g1')];
  write('b.md', 'claude');
  sess.set('claude:c1', 'working');
  hook('claude', 'c1', 'b.md');
  clock += 20_000;
  const agyText = write('b.md', 'agy');
  raw('b.md');
  sess.set('claude:c1', 'idle');
  await later();
  assert.equal(entriesOf('b.md').length, 0, 'agy 还在跑（最后一次变化那一刻在跑）：等它');
  runs = [];
  clock += 60_000;
  turnEnd('agy', 'g1', 'b.md');
  await later();
  const [e] = entriesOf('b.md');
  assert.deepEqual([e.by, e.session, e.sure, e.contested, e.stamped], ['agy', 'agy:g1', false, ['claude:c1'], undefined]);
  assert.equal(text('b.md'), agyText, '文件一个字节都没动');
});

test('c agy 写 → Claude 改（钩子）→ agy 轮末回执（时刻更晚）：Claude 确定，文件里的 claude 不被改，agy 记成也改过', async () => {
  runs = [run('agy', 'g2')];
  write('c.md', 'agy');
  raw('c.md');
  clock += 60_000;
  const claudeText = write('c.md', 'claude');
  hook('claude', 'c2', 'c.md');
  clock += 4 * 60_000;
  runs = [];
  turnEnd('agy', 'g2', 'c.md');
  await later();
  const [e] = entriesOf('c.md');
  assert.deepEqual([e.by, e.session, e.sure, e.contested], ['claude', 'claude:c2', true, ['agy:g2']]);
  assert.equal(text('c.md'), claudeText);
});

test('d agy 与 Codex 的轮重叠、都只有轮末回执：不确定、不盖章；自称在两家之内按自称，否则空；候选两家', async () => {
  const t1 = write('d1.md', 'codex');
  turnEnd('agy', 'g3', 'd1.md');
  turnEnd('codex', 'x3', 'd1.md');
  const t2 = write('d2.md', 'claude');
  turnEnd('agy', 'g3', 'd2.md');
  turnEnd('codex', 'x3', 'd2.md');
  await later();
  const [e1] = entriesOf('d1.md');
  const [e2] = entriesOf('d2.md');
  assert.deepEqual([e1.by, e1.sure, [...e1.candidates].sort(), e1.stamped], ['codex', false, ['agy:g3', 'codex:x3'], undefined]);
  assert.deepEqual([e2.by, e2.sure, [...e2.candidates].sort()], [null, false, ['agy:g3', 'codex:x3']]);
  assert.equal(text('d1.md'), t1);
  assert.equal(text('d2.md'), t2);
});

test('e 只有一条即时回执、之后没人再改：那一家确定（署名写错就改正）', async () => {
  write('e.md', 'agy');
  hook('claude', 'c3', 'e.md');
  await later();
  const [e] = entriesOf('e.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['claude', true, true]);
  assert.equal(readEditor(text('e.md')), 'claude');
});

test('f 没有任何回执：照推断（变化那一刻只有一个在跑 → 那一家、不确定）', async () => {
  runs = [run('dimensio', 'dm1')];
  write('f.md', 'dimensio');
  raw('f.md');
  runs = [];
  busPublish(ctx.key, { type: 'dimensio.run', sessionId: 'dm1', live: false });
  await later();
  const [e] = entriesOf('f.md');
  assert.deepEqual([e.by, e.session, e.sure, e.via], ['dimensio', 'dimensio:dm1', false, 'watch']);
});

test('g 迟到的轮末回执指向一个已经确定是别家的条目、它也不在原条的候选里：什么都不记', async () => {
  const t = write('g.md', 'claude');
  hook('claude', 'c4', 'g.md');
  await later();
  const [e] = entriesOf('g.md');
  assert.equal(e.by, 'claude');
  const after = text('g.md');
  turnEnd('agy', 'g9', 'g.md');
  await later();
  const list = entriesOf('g.md');
  assert.equal(list.length, 1, '没有补记');
  assert.equal(list[0].contested, undefined);
  assert.equal(text('g.md'), after, '不重盖');
  assert.ok(t);
});

test('审查场景 1：上一版是 codex；Claude 钩子写过一版；codex 用命令行改在最后、署名没变 → 不确定，codex 的署名不被改', async () => {
  write('s1.md', 'codex'); tool('codex', 'xs1', 's1.md'); await later();
  runs = [run('claude', 'cs1'), run('codex', 'xs1')];
  write('s1.md', 'codex'); hook('claude', 'cs1', 's1.md');      // Claude 写了一版（署名没动）
  clock += 10_000;
  const t = write('s1.md', 'codex'); raw('s1.md');              // codex 命令行改在最后，没回执
  runs = [];
  await later();
  const e = entriesOf('s1.md')[1];
  assert.deepEqual([e.by, e.sure, e.stamped, e.contested], ['codex', false, undefined, ['claude:cs1']]);
  assert.equal(text('s1.md'), t, 'codex 的署名不被改');
});

test('审查场景 1 的 Claude Bash 变体：Claude 只有轮末回执、codex 命令行改在最后、署名没变 → by claude、不确定，codex 的署名不被改', async () => {
  write('s1b.md', 'codex'); tool('codex', 'xs1b', 's1b.md'); await later();
  runs = [run('claude', 'cb1'), run('codex', 'xs1b')];
  write('s1b.md', 'codex'); raw('s1b.md');                      // Claude 用 Bash 改（没有钩子回执）
  clock += 10_000;
  const t = write('s1b.md', 'codex'); raw('s1b.md');            // codex 命令行改在最后
  runs = [];
  turnEnd('claude', 'cb1', 's1b.md');                            // Claude 的轮末回执
  await later();
  const e = entriesOf('s1b.md')[1];
  assert.deepEqual([e.by, e.sure, e.stamped], ['claude', false, undefined]);
  assert.equal(text('s1b.md'), t, 'codex 的署名不被改');
});

test('h 一直在变的文件（每 1.5 秒一次）：2 分钟内定下一次', async () => {
  const first = clock;
  write('h.md', 'agy');
  raw('h.md');
  let settledAt = 0;
  while (clock - first < CHURN_MAX_MS + 10_000) {
    clock += 1500;
    write('h.md', 'agy');
    raw('h.md');
    await _tickJournal();
    if (!settledAt && entriesOf('h.md').length) settledAt = clock;
  }
  assert.ok(settledAt, '定下过');
  assert.ok(settledAt - first <= CHURN_MAX_MS + 3000, `从第一次变化起 ${settledAt - first}ms 才定下`);
});

test('卡着用户的会话（needs-you）不算在跑、不进候选；无头轮经 noteSessionWorking 报的算在跑', async () => {
  runs = [run('agy', 'n1', 'needs-you')];
  write('n.md', 'agy');
  raw('n.md');
  await later();
  const [e] = entriesOf('n.md');
  assert.deepEqual([e.by, e.candidates], [null, undefined], '卡着用户的不进候选，也不用等它');
  runs = [];
  noteSessionWorking(ctx, 'claude:hl1', true, { cwd: P });
  write('hl.md', 'claude');
  raw('hl.md');
  await later();
  assert.equal(entriesOf('hl.md').length, 0, '无头轮在跑：等它');
  noteSessionWorking(ctx, 'claude:hl1', false);
  await later();
  const [h] = entriesOf('hl.md');
  assert.deepEqual([h.by, h.session, h.sure], ['claude', 'claude:hl1', false]);
  noteSessionWorking(ctx, 'bad ref', true);   // 不抛
  noteSessionWorking(null, 'claude:x', true);
});

test('记忆目录暂时不在：不落删除、清单照留；回来之后按哈希对账，没变的不出条目', async () => {
  const before = ledgerForDir(ctx, M).log.length;
  const files = Object.keys(ledgerForDir(ctx, M).files).length;
  const away = M + '-away';
  renameSync(M, away);
  _notePending(ctx, M, null);
  await later();
  await later();
  assert.equal(ledgerForDir(ctx, M).log.length, before, '没记删除');
  assert.equal(Object.keys(ledgerForDir(ctx, M).files).length, files, '清单照留');
  renameSync(away, M);
  _notePending(ctx, M, null);
  await later();
  await later();
  assert.equal(ledgerForDir(ctx, M).log.length, before, '回来之后没变的不出条目');
});

test('路径上有联接：不读、不盖章，台账记一条说明', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const outside = path.join(tmp, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, 'x.md'), '---\nname: x\nmetadata:\n  last_edited_by: agy\n---\n');
  symlinkSync(outside, path.join(M, 'lnk'), 'junction');
  hook('claude', 'c5', 'lnk/x.md');
  await later();
  const [e] = entriesOf('lnk/x.md');
  assert.ok(e && /没读、没盖章/.test(e.note), JSON.stringify(e));
  assert.equal(readEditor(readFileSync(path.join(outside, 'x.md'), 'utf8')), 'agy', '记忆目录外的文件没被改');
  rmSync(path.join(M, 'lnk'), { recursive: false, force: true });
});

// —— 改名 / 移动：台账记谁动的，文件不动 ——

test('文件夹级操作（用户改文件夹名）：底下的 .md 都按用户记，配成改名；文件不动', async () => {
  mkdirSync(fileOf('sub'), { recursive: true });
  write('sub/one.md', 'agy');
  write('sub/two.md', 'agy');
  hook('agy', 'g4', 'sub/one.md');
  hook('agy', 'g4', 'sub/two.md');
  await later();
  const before = [text('sub/one.md'), text('sub/two.md')];
  renameSync(fileOf('sub'), fileOf('sub2'));
  assert.equal(noteUserWrite(ctx, [fileOf('sub'), fileOf('sub2')]), 4);
  await later();
  const r = ledgerForDir(ctx, M).log.filter((e) => e.op === 'rename' && e.file.startsWith('sub2/'));
  assert.equal(r.length, 2);
  assert.ok(r.every((e) => e.by === 'user' && e.sure && e.from.startsWith('sub/') && !e.stamped));
  assert.deepEqual([text('sub2/one.md'), text('sub2/two.md')], before);
});

test('文件夹级操作（agy 经文件路由改文件夹名，署名是别家）：按 agy 记、确定，但不盖章、文件不动', async () => {
  mkdirSync(fileOf('fold'), { recursive: true });
  write('fold/a.md', 'claude'); hook('claude', 'cf', 'fold/a.md'); await later();
  const before = text('fold/a.md');
  renameSync(fileOf('fold'), fileOf('fold2'));
  noteWrites(ctx, { agent: 'agy', sid: 'gf', files: [fileOf('fold'), fileOf('fold2')], via: 'op', at: clock });
  await later();
  const [e] = ledgerForDir(ctx, M).log.filter((x) => x.op === 'rename' && x.file === 'fold2/a.md');
  assert.deepEqual([e.by, e.sure, e.from, e.stamped], ['agy', true, 'fold/a.md', undefined]);
  assert.equal(text('fold2/a.md'), before, '署名还是 claude，文件一个字节都没动');
});

test('移动一篇（agy 的 tool 回执带新旧两个路径）：改名条目记 agy（移动不改修改时刻、盘上这份是很久以前写的 → 回执不带哈希，不确定）；不盖章、文件不动', async () => {
  write('mv.md', 'claude'); hook('claude', 'cmv', 'mv.md'); await later();
  const before = text('mv.md');
  mkdirSync(fileOf('moved'), { recursive: true });
  renameSync(fileOf('mv.md'), fileOf('moved/mv.md'));
  age('moved/mv.md', 60 * 60_000);
  noteWrites(ctx, { agent: 'agy', sid: 'gmv', files: [{ path: fileOf('mv.md'), at: clock }, { path: fileOf('moved/mv.md'), at: clock }], via: 'tool', at: clock });
  await later();
  const [e] = entriesOf('moved/mv.md');
  assert.deepEqual([e.op, e.from, e.by, e.sure, e.stamped], ['rename', 'mv.md', 'agy', false, undefined]);
  assert.equal(text('moved/mv.md'), before);
});

test('Windows：只改大小写的改名出一条改名（没有回执 → by 空）', { skip: process.platform !== 'win32' && '只在 Windows 上' }, async () => {
  write('lower.md', 'claude'); hook('claude', 'cl', 'lower.md'); await later();
  renameSync(fileOf('lower.md'), fileOf('LOWER.md'));
  raw('LOWER.md');
  await later();
  const e = ledgerForDir(ctx, M).log.filter((x) => x.op === 'rename' && x.from === 'lower.md');
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].file, e[0].by, e[0].sure], ['LOWER.md', null, false]);
});

test('Windows：只改大小写的改名，有钉住这一版的即时回执（用户在文件路由里改名）→ 记用户、确定；文件不动', { skip: process.platform !== 'win32' && '只在 Windows 上' }, async () => {
  write('cap.md', 'claude'); hook('claude', 'ccap', 'cap.md'); await later();
  const before = text('cap.md');
  renameSync(fileOf('cap.md'), fileOf('CAP.md'));
  noteUserWrite(ctx, [fileOf('CAP.md')], { via: 'op' });
  raw('CAP.md');
  await later();
  const e = ledgerForDir(ctx, M).log.filter((x) => x.op === 'rename' && x.from === 'cap.md');
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].file, e[0].by, e[0].sure, e[0].stamped], ['CAP.md', 'user', true, undefined]);
  assert.equal(text('CAP.md'), before);
});

test('带回执的待定项重启后还原，仍等那个会话收工（轮末回执：定下时不确定）', async () => {
  write('r.md', 'codex');
  sess.set('codex:x9', 'working');
  noteWrites(ctx, { agent: 'codex', sid: 'x9', files: [fileOf('r.md')], via: 'turn', at: clock });
  _reloadLedgers();          // 落盘（含待定项）+ 清内存
  _resetJournal(); deps();   // 模拟重启
  touchDir(ctx, M, P);
  await later();
  assert.equal(entriesOf('r.md').length, 0, 'Codex 还在干活：还原出来的回执照样等');
  sess.set('codex:x9', 'idle');
  await later();
  const [e] = entriesOf('r.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['codex', false, undefined]);
});

test('Windows：回执路径大小写和盘上不同，同一次写入只记一条，记盘上的写法', { skip: process.platform !== 'win32' && '只在 Windows 上' }, async () => {
  write('Case.md', 'claude');
  hook('claude', 'c6', 'CASE.MD');
  raw('case.md');
  await later();
  const list = ledgerForDir(ctx, M).log.filter((e) => e.file.toLowerCase() === 'case.md');
  assert.equal(list.length, 1);
  assert.equal(list[0].file, 'Case.md');
});

test('两个空间钉同一个目录：变化对两个空间都发', async () => {
  const P2 = path.join(tmp, 'ws2');
  mkdirSync(P2, { recursive: true });
  setSpace(ctx, { path: P2, on: true });
  setSpaceMemory(ctx, P2, { memoryDir: M, memorySource: 'pinned' });
  touchDir(ctx, M, P2);
  events.length = 0;
  write('two.md', 'claude');
  hook('claude', 'c7', 'two.md');
  await later();
  const ws = events.filter((e) => e.changes.some((c) => c.file === 'two.md')).map((e) => e.ws).sort();
  assert.equal(ws.length, 2);
  setSpace(ctx, { path: P2, on: false });
});

test('decide（纯函数）：没钉住最后一版的即时回执只记「也改过」；只有认不出是谁的钉住 → 不确定', () => {
  const d1 = decide({ H: 'h2', lastAt: 10, instant: [{ agent: 'claude', sid: 'a', at: 5, via: 'hook', hash: 'h1' }], turn: [], cands: ['agy:b'], claimed: '' });
  assert.deepEqual([d1.by, d1.sure, d1.contested], ['agy', false, ['claude:a']]);
  const d2 = decide({ H: 'h', lastAt: 10, instant: [{ agent: null, sid: null, at: 10, via: 'op', hash: 'h' }], turn: [], cands: [], claimed: '' });
  assert.deepEqual([d2.by, d2.sure, d2.via], [null, false, 'op']);
  assert.ok(!existsSync(path.join(tmp, 'never')));
});

// —— 复核后定稿、新模型下仍成立的：场景 i–s ——

test('i 有即时回执、那个会话干活 5 分钟、文件没再变：5 分钟时还没定下、没盖章；收工后才定', async () => {
  write('i.md', 'agy');
  sess.set('claude:ci', 'working');
  hook('claude', 'ci', 'i.md');
  clock += 5 * 60_000;
  await later();
  assert.equal(entriesOf('i.md').length, 0);
  assert.equal(readEditor(text('i.md')), 'agy', '没盖章');
  sess.set('claude:ci', 'idle');
  await later();
  assert.deepEqual([entriesOf('i.md')[0].by, entriesOf('i.md')[0].sure, entriesOf('i.md')[0].stamped], ['claude', true, true]);
});

test('j agy 用工具改（轮末）→ Codex 随后用命令行改并署名 codex（没回执）→ 两轮先后结束：不确定、by codex、候选有 agy；文件里的 codex 不被改', async () => {
  write('j.md', 'agy'); hook('agy', 'gj0', 'j.md'); await later();
  runs = [run('agy', 'gj'), run('codex', 'xj')];
  write('j.md', 'agy'); raw('j.md');
  clock += 30_000;
  const t = write('j.md', 'codex'); raw('j.md');
  clock += 10_000;
  runs = [run('codex', 'xj')];
  turnEnd('agy', 'gj', 'j.md');
  await later();
  assert.equal(entriesOf('j.md').length, 1, 'Codex 还在跑：等它');
  runs = [];
  await later();
  const e = entriesOf('j.md')[1];
  assert.deepEqual([e.by, e.sure, e.claimed], ['codex', false, 'codex']);
  assert.ok(e.candidates.includes('agy:gj'));
  assert.equal(text('j.md'), t);
});

test('k 同 j，但 Codex 有轮末回执、轮更长：agy 的回执先到也不定下；Codex 回执到后两家都覆盖 → 不确定、by codex；不盖章', async () => {
  write('k.md', 'agy'); hook('agy', 'gk0', 'k.md'); await later();
  runs = [run('agy', 'gk'), run('codex', 'xk')];
  write('k.md', 'agy'); raw('k.md');
  clock += 30_000;
  const t = write('k.md', 'codex'); raw('k.md');
  clock += 10_000;
  runs = [run('codex', 'xk')];
  turnEnd('agy', 'gk', 'k.md');
  await later();
  assert.equal(entriesOf('k.md').length, 1, '等 Codex');
  clock += 5 * 60_000;
  runs = [];
  turnEnd('codex', 'xk', 'k.md');
  await later();
  const e = entriesOf('k.md')[1];
  assert.deepEqual([e.by, e.sure, [...e.candidates].sort(), e.stamped], ['codex', false, ['agy:gk', 'codex:xk'], undefined]);
  assert.equal(text('k.md'), t);
});

test('l Codex 的轮里，外部工具在它之后改了一次并署名 kimi：不确定、by 空、claimed kimi；kimi 不被改', async () => {
  write('l.md', 'codex'); hook('codex', 'xl0', 'l.md'); await later();
  runs = [run('codex', 'xl')];
  write('l.md', 'codex'); raw('l.md');
  clock += 20_000;
  const t = write('l.md', 'kimi'); raw('l.md');
  runs = [];
  turnEnd('codex', 'xl', 'l.md');
  await later();
  const e = entriesOf('l.md')[1];
  assert.deepEqual([e.by, e.sure, e.claimed], [null, false, 'kimi']);
  assert.equal(text('l.md'), t);
});

test('m agy 改了一篇、忘了更新署名（还是上一版的 claude），只有轮末回执：agy、不确定，不盖章（claude 留着）', async () => {
  write('m.md', 'claude'); hook('claude', 'cm0', 'm.md'); await later();
  const t = write('m.md', 'claude');
  turnEnd('agy', 'gm', 'm.md');
  await later();
  const e = entriesOf('m.md')[1];
  assert.deepEqual([e.by, e.sure, e.stamped], ['agy', false, undefined]);
  assert.equal(text('m.md'), t);
});

test('n agy 新建一篇、没写署名，只有轮末回执：agy、不确定，不补署名', async () => {
  const t = '---\nname: n2\ndescription: d\nmetadata:\n  type: project\n---\n正文\n';
  writeFileSync(fileOf('n2.md'), t);
  turnEnd('agy', 'gn', 'n2.md');
  await later();
  const [e] = entriesOf('n2.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['agy', false, undefined]);
  assert.equal(text('n2.md'), t);
});

test('o 用户在记忆卡里保存，同时空间里 Codex 的长轮在跑：静默期过后就记成用户、确定，不等 Codex', async () => {
  runs = [run('codex', 'xo')];
  write('o.md', 'claude');
  noteUserWrite(ctx, [fileOf('o.md')]);
  await later();
  const [e] = entriesOf('o.md');
  assert.deepEqual([e.by, e.sure, e.via], ['user', true, 'save']);
  runs = [];
});

test('p 轮末回执里带一个目录路径：目录被丢掉，目录下的笔记不受影响', async () => {
  mkdirSync(fileOf('pdir'), { recursive: true });
  write('pdir/note.md', 'claude');
  hook('claude', 'cp0', 'pdir/note.md');
  await later();
  const t = text('pdir/note.md');
  const before = ledgerForDir(ctx, M).log.length;
  assert.equal(noteWrites(ctx, { agent: 'agy', sid: 'gp', files: [fileOf('pdir'), M], via: 'turn', at: clock }), 0);
  assert.equal(noteWrites(ctx, { agent: 'claude', sid: 'cp', files: [fileOf('pdir')], via: 'hook', at: clock }), 0);
  await later();
  assert.equal(ledgerForDir(ctx, M).log.length, before);
  assert.equal(text('pdir/note.md'), t);
});

test('r 认不出是谁的即时回执钉住最后一版，同时有一条覆盖时刻的轮末回执：by 空、不确定', async () => {
  write('r2.md', 'agy');
  noteWrites(ctx, { agent: null, unknown: true, files: [fileOf('r2.md')], via: 'op', at: clock });
  turnEnd('agy', 'gr', 'r2.md');
  await later();
  const [e] = entriesOf('r2.md');
  assert.deepEqual([e.by, e.sure], [null, false]);
});

test('s 上限到了仍有没给回执的会话在干活：不确定，候选列上它，日志说明里记「等到上限」', async () => {
  write('s.md', 'agy'); hook('agy', 'gs0', 's.md'); await later();
  runs = [run('agy', 'gs'), run('codex', 'xs')];
  write('s.md', 'agy'); raw('s.md');
  runs = [run('codex', 'xs')];
  turnEnd('agy', 'gs', 's.md');
  clock += WAIT_CAP_MS;
  await later();
  const e = entriesOf('s.md')[1];
  assert.deepEqual([e.by, e.sure], ['agy', false]);
  assert.ok(e.candidates.includes('codex:xs'));
  assert.match(e.note || '', /上限/);
  runs = [];
});

// —— 迟到的回执 ——

test('真迟到的回执：外部写入先按推断定下，随后 3 秒内到的 tool 回执（事件时刻对得上）→ 补记一条确定的（fixes）并补盖章', async () => {
  const T = clock;
  write('lt.md', 'claude'); raw('lt.md');
  await later();
  const [e1] = entriesOf('lt.md');
  assert.deepEqual([e1.by, e1.sure], [null, false]);
  age('lt.md', 3000);                                  // 这一版是 3 秒前（T）写下的
  tool('codex', 'xlt', 'lt.md', T + 500);
  await later();
  const list = entriesOf('lt.md');
  assert.equal(list.length, 2);
  assert.deepEqual([list[1].by, list[1].session, list[1].sure, list[1].fixes, list[1].stamped], ['codex', 'codex:xlt', true, e1.seq, true]);
  assert.equal(readEditor(text('lt.md')), 'codex');
});

test('迟到 1：一篇外部写的笔记，三天后某一轮「碰了一下」（轮末回执 / 当下的 tool 回执）：什么都不记、不改署名', async () => {
  const t = write('l1.md', 'kimi'); raw('l1.md');
  await later();
  assert.equal(entriesOf('l1.md').length, 1);
  clock += 3 * 24 * 60 * 60_000;
  turnEnd('agy', 'gl1', 'l1.md');
  tool('codex', 'xl1', 'l1.md');
  await later();
  const list = entriesOf('l1.md');
  assert.equal(list.length, 1, '没有补记');
  assert.equal(list[0].contested, undefined);
  assert.equal(text('l1.md'), t);
});

test('迟到 2：tool 回执及时投递、但事件时刻离那次变化 20 秒：什么都不记', async () => {
  const T = clock;
  const t = write('l2.md', 'claude'); raw('l2.md');
  await later();
  clock = T + 23_000;
  tool('agy', 'gl2', 'l2.md', T + 20_000);
  await later();
  const list = entriesOf('l2.md');
  assert.deepEqual([list.length, list[0].contested], [1, undefined]);
  assert.equal(text('l2.md'), t);
});

test('迟到 3：迟到投递的 tool 回执（没哈希）、会话不在原条的候选里：从不重判，什么都不记', async () => {
  const T = clock;
  const t = write('l3.md', 'claude'); raw('l3.md');
  await later();
  tool('agy', 'gl3', 'l3.md', T - 4000);   // 收下时比事件时刻晚 7 秒
  await later();
  const list = entriesOf('l3.md');
  assert.deepEqual([list.length, list[0].contested], [1, undefined]);
  assert.equal(text('l3.md'), t);
});

test('迟到 4：轮末回执只在会话是原条的候选、且判定材料还在（30 分钟内）时记「也改过」；过了 30 分钟（同一个进程里定下的）不复活', async () => {
  runs = [run('agy', 'g44'), run('codex', 'x44')];
  write('l4a.md', 'claude'); raw('l4a.md');
  write('l4b.md', 'claude'); raw('l4b.md');
  runs = [];
  await later();
  assert.deepEqual([...entriesOf('l4a.md')[0].candidates].sort(), ['agy:g44', 'codex:x44']);
  turnEnd('codex', 'x44', 'l4a.md');
  turnEnd('claude', 'zz', 'l4a.md');        // 不在候选里：丢
  await later();
  assert.deepEqual(entriesOf('l4a.md').map((e) => e.contested), [['codex:x44']]);
  clock += 31 * 60_000;
  turnEnd('codex', 'x44', 'l4b.md');
  await later();
  assert.deepEqual(entriesOf('l4b.md').map((e) => [e.contested, e.sure]), [[undefined, false]], '材料过期、条目是这个进程里定下的：不走回退');
});

test('q 重启夹在「按推断定下」与「真迟到的 tool 回执」之间：重启后回执到了仍能补记成确定（回退到清单 + 最后一条日志）', async () => {
  runs = [];
  const T = clock;
  write('q.md', 'claude'); raw('q.md');
  await later();
  const [e1] = entriesOf('q.md');
  assert.deepEqual([e1.by, e1.sure], [null, false]);
  await restart();
  age('q.md', 3000);
  tool('codex', 'xq', 'q.md', T + 500);
  await later();
  const list = entriesOf('q.md');
  assert.equal(list.length, 2);
  assert.deepEqual([list[1].by, list[1].sure, list[1].fixes, list[1].stamped], ['codex', true, e1.seq, true]);
});

test('盖章后紧接着到的回执（盖章写盘的监听事件同时到）：不被自写标记吞成别的东西，也不补记、不重盖', async () => {
  write('t.md', 'agy');
  hook('claude', 'ct', 't.md');
  await later();
  const [e] = entriesOf('t.md');
  assert.equal(e.stamped, true);
  const stamped = text('t.md');
  // 事件时刻对得上那次变化的 tool 回执：盘上这份是盖章时（事件 3 秒之后）写下的 → 不带哈希；agy 也不在原条的候选里 → 什么都不记
  tool('agy', 'gt', 't.md', clock - 3000);
  raw('t.md');
  await later();
  assert.equal(entriesOf('t.md').length, 1);
  assert.equal(entriesOf('t.md')[0].contested, undefined);
  assert.equal(text('t.md'), stamped);
});

test('迟到 5：外部（kimi）写完 5 秒时 Claude 一次空写入（内容相同）：事件时刻离那次变化超过 2 秒，不补记、署名不被改', async () => {
  const T = clock;
  const t = write('l5.md', 'kimi'); raw('l5.md');
  await later();
  clock = T + 5000;
  writeFileSync(fileOf('l5.md'), t);                   // 空写入：内容一样，修改时刻是现在
  hook('claude', 'cl5', 'l5.md');
  await later();
  const list = entriesOf('l5.md');
  assert.deepEqual([list.length, list[0].by, list[0].contested], [1, null, undefined]);
  assert.equal(text('l5.md'), t);
});

test('changesAfter：同一次写入先推断、后补记（fixes）只报后一条', async () => {
  const seq0 = ledgerForDir(ctx, M).seq;
  const T = clock;
  write('fx.md', 'codex'); raw('fx.md');
  await later();
  age('fx.md', 3000);
  tool('codex', 'xf', 'fx.md', T);
  await later();
  const c = changesAfter(ctx, M, { afterSeq: seq0, limit: 10 }).changes.filter((x) => x.file === 'fx.md');
  assert.equal(c.length, 1);
  assert.equal(c[0].sure, true);
  // 游标比现在的序号还大（台账重来过）：从头报
  assert.ok(changesAfter(ctx, M, { afterSeq: ledgerForDir(ctx, M).seq + 5000, limit: 500 }).changes.length > 0);
});

// —— 成员、联接、上限 ——

test('成员：钉住之后把记忆目录换成指到外面的联接 → 不读、不盖章（台账记说明），外面的文件不被改', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const root = path.join(tmp, 'users', 'mia');
  const S = path.join(root, 'proj');
  const MM = path.join(S, 'memory');
  const outside = path.join(tmp, 'mia-outside');
  for (const d of [MM, outside, path.join(root, '.bridge')]) mkdirSync(d, { recursive: true });
  const mctx = { kind: 'user', key: 'u:mia', user: 'mia', sandbox: true, dataDir: path.join(root, '.bridge'), cwd: root, agents: ['claude', 'agy'] };
  setSpace(mctx, { path: S, on: true, memoryDir: MM });
  touchDir(mctx, MM, S);
  await _tickJournal();
  rmSync(MM, { recursive: true, force: true });
  symlinkSync(outside, MM, 'junction');
  const t = '---\nname: x\ndescription: d\nmetadata:\n  last_edited_by: agy\n---\n';
  writeFileSync(path.join(outside, 'x.md'), t);
  noteWrites(mctx, { agent: 'claude', sid: 'cm', files: [path.join(MM, 'x.md')], via: 'hook', at: clock });
  await later();
  assert.equal(readFileSync(path.join(outside, 'x.md'), 'utf8'), t, '外面的文件没被改');
  const led = ledgerForDir(mctx, MM);
  assert.ok(!led.log.some((e) => e.file === 'x.md' && e.stamped), '没盖章');
  rmSync(MM, { force: true, recursive: false });
  setSpace(mctx, { path: S, on: false });
});

test('「没读、没盖章」的说明有上限：一个目录 30 分钟最多 20 条', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const outside = path.join(tmp, 'many-outside');
  mkdirSync(outside, { recursive: true });
  const before = ledgerForDir(ctx, M).log.filter((e) => e.note && /没读/.test(e.note)).length;
  for (let i = 0; i < 30; i++) {
    const d = path.join(M, `j${i}`);
    symlinkSync(outside, d, 'junction');
    writeFileSync(path.join(outside, `f${i}.md`), 'x');
    hook('claude', 'cu', `j${i}/f${i}.md`);
  }
  await later();
  const after = ledgerForDir(ctx, M).log.filter((e) => e.note && /没读/.test(e.note)).length;
  assert.ok(after - before <= 20, `记了 ${after - before} 条`);
  for (let i = 0; i < 30; i++) rmSync(path.join(M, `j${i}`), { force: true, recursive: false });
});

// —— 目录后出现（端到端实测撞到的）——

test('记忆目录建状态时还不在、之后才出现：第一次查（挂上监听）时对一次账——外部建的那篇进台账（外部、不确定），骨架不出条目', async () => {
  runs = [];
  const P3 = path.join(tmp, 'ws3');
  const M3 = path.join(P3, 'memory');
  mkdirSync(P3, { recursive: true });
  setSpace(ctx, { path: P3, on: true });
  setSpaceMemory(ctx, P3, { memoryDir: M3, memorySource: 'workspace' });
  touchDir(ctx, M3, P3);                        // 打开记忆卡：建出状态，目录不在
  await Promise.allSettled(_journalInflight());  // 只等第一次对账跑完（不查：生产上没有待定项时不会去查，挂起只能由对账记下）
  clock += 3000;
  assert.equal(ledgerForDir(ctx, M3).log.length, 0);
  mkdirSync(M3, { recursive: true });           // bridge 建骨架（直接写进清单）
  writeFileSync(path.join(M3, 'MEMORY.md'), '# 索引\n');
  adoptFile(ctx, M3, P3, 'MEMORY.md');
  writeFileSync(path.join(M3, 'ext.md'), '---\nname: ext\ndescription: d\n---\n外部工具写的\n');   // bridge 之外的工具写进一篇
  touchDir(ctx, M3, P3);                        // 再拉视图
  await later();                                // 这一次查：目录回来了 → 对账（把盘上与清单有出入的放进待定）
  await later();
  await later();                                // 静默期过后定下
  const log = ledgerForDir(ctx, M3).log;
  const ext = log.filter((e) => e.file === 'ext.md');
  assert.equal(ext.length, 1, JSON.stringify(log));
  assert.deepEqual([ext[0].op, ext[0].by, ext[0].sure, ext[0].candidates], ['create', null, false, undefined]);
  assert.equal(log.filter((e) => e.file === 'MEMORY.md').length, 0, '骨架不出条目');
  assert.ok(ledgerForDir(ctx, M3).files['ext.md'], '进了清单');
  setSpace(ctx, { path: P3, on: false });
});
