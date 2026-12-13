// 即时回执算哈希之前核对盘上这份的修改时刻（复核四）：工具写完到回执收下之间别人改过，别人的内容不能钉到回执方头上。
// 事件的年龄按内核的钟（测试里是假时钟），文件的年龄按真实的 Date.now()（修改时刻在操作系统的钟上）——所以这里用 utimesSync
// 把文件的修改时刻往回拨来模拟「这一版是多久以前写下的」。另有停机期间变化（offline）的迟到补记，它要两边的钟对齐。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, setSpace, setSpaceMemory } from '../spaces.mjs';
import { noteWrites, touchDir, ledgerForDir, _setJournalDeps, _resetJournal, _tickJournal, _journalInflight, _notePending, FILE_FRESH_MS, AFTER_EVENT_SLACK_MS } from './journal.mjs';
import { _reloadLedgers, _resetLedgers } from './ledger.mjs';
import { readEditor } from './stamp.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-clock-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
const ctx = { kind: 'admin', key: 'k-clock', dataDir: path.join(tmp, 'data'), cwd: tmp, configDir: path.join(tmp, 'cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
const P = path.join(tmp, 'ws');
const M = path.join(P, 'memory');
mkdirSync(M, { recursive: true });
setSpace(ctx, { path: P, on: true });
setSpaceMemory(ctx, P, { memoryDir: M, memorySource: 'workspace' });

let clock = Date.now();
const deps = () => _setJournalDeps({ now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => P });
deps();
test.after(async () => { _resetJournal(); await Promise.allSettled(_journalInflight()); _resetLedgers(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const fileOf = (rel) => path.join(M, ...rel.split('/'));
const note = (name, by) => `---\nname: ${name}\ndescription: d\nmetadata:\n  type: project\n  last_edited_by: ${by}\n---\n\n正文 ${Math.random()}\n`;
const write = (rel, by) => { const t = note(rel.replace(/\.md$/, ''), by); writeFileSync(fileOf(rel), t); return t; };
const age = (rel, ms) => { const t = new Date(Date.now() - ms); utimesSync(fileOf(rel), t, t); };
const text = (rel) => readFileSync(fileOf(rel), 'utf8');
// 进程内的回执（agy、Codex）不带事件时刻；跨进程的（dimensio）带
const tool = (agent, sid, rel, at) => noteWrites(ctx, { agent, sid, files: [at === undefined ? fileOf(rel) : { path: fileOf(rel), at }], via: 'tool' });
const later = async (ms = 3000) => { clock += ms; await _tickJournal(); };
const entriesOf = (rel) => ledgerForDir(ctx, M).log.filter((e) => e.file === rel);

test('准备', async () => {
  writeFileSync(fileOf('MEMORY.md'), '# 索引\n');
  touchDir(ctx, M, P);
  await _tickJournal();
  assert.equal(ledgerForDir(ctx, M).log.length, 0);
});

// —— 正常的照样钉住 ——

test('正常：进程内的 tool 回执（不带事件时刻）、文件刚写 → 钉住、确定、盖章', async () => {
  write('ok1.md', 'claude');
  tool('agy', 'g1', 'ok1.md');
  await later();
  const [e] = entriesOf('ok1.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['agy', true, true]);
  assert.equal(readEditor(text('ok1.md')), 'agy');
});

test('正常：跨进程的 tool 回执 0.3 秒送到（文件也是 0.3 秒前写的）→ 钉住、确定、盖章', async () => {
  write('ok2.md', 'agy');
  age('ok2.md', 300);
  tool('dimensio', 'd1', 'ok2.md', clock - 300);
  await later();
  const [e] = entriesOf('ok2.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['dimensio', true, true]);
  assert.equal(readEditor(text('ok2.md')), 'dimensio');
});

test('正常：Claude 钩子回执、文件刚写 → 钉住、确定', async () => {
  write('ok3.md', 'agy');
  noteWrites(ctx, { agent: 'claude', sid: 'c1', files: [fileOf('ok3.md')], via: 'hook', at: clock });
  await later();
  const [e] = entriesOf('ok3.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['claude', true, true]);
});

// —— 三种表现：都变成不确定、文件不动 ——

test('表现 1：dimensio 工具 T0 写完，2 秒后 Codex 用命令行改并署名 codex，回执 3 秒时送到（事件时刻 T0）→ 不确定，codex 不被改', async () => {
  const t = write('x1.md', 'codex');
  age('x1.md', 1000);                       // 盘上这份是 1 秒前（Codex）写的
  tool('dimensio', 'd2', 'x1.md', clock - 3000);
  await later();
  const [e] = entriesOf('x1.md');
  assert.deepEqual([e.sure, e.stamped], [false, undefined]);
  assert.equal(text('x1.md'), t);
});

test('表现 2：agy 的完成事件晚到 60 秒（进程内、不带时刻），中间 Codex 用命令行改过 → 不确定，codex 不被改', async () => {
  const t = write('x2.md', 'codex');
  age('x2.md', 30_000);                     // Codex 30 秒前改的
  tool('agy', 'g2', 'x2.md');
  await later();
  const [e] = entriesOf('x2.md');
  assert.deepEqual([e.by, e.sure, e.stamped], ['codex', false, undefined]);
  assert.equal(text('x2.md'), t);
});

test('表现 3：agy 的回放尾巴——别人 6 秒前改了一篇（已按外部定下），这时来一条 agy 对这篇的旧 fs 帧 → 不补记、不盖章', async () => {
  const t = write('x3.md', 'kimi');
  _notePending(ctx, M, 'x3.md');
  await later();
  await later();
  assert.deepEqual(entriesOf('x3.md').map((e) => [e.by, e.sure]), [[null, false]]);
  age('x3.md', 6000);
  tool('agy', 'g3', 'x3.md');
  await later();
  const list = entriesOf('x3.md');
  assert.deepEqual([list.length, list[0].contested], [1, undefined]);
  assert.equal(text('x3.md'), t);
});

// —— 边界 ——

const pinned = async (rel, setup) => {
  write(rel, 'claude');
  setup(rel);
  await later();
  const [e] = entriesOf(rel);
  return e.sure === true;
};

test(`边界：文件 ${FILE_FRESH_MS / 1000} 秒以内写下的算（4.9 秒），以外的不算（5.1 秒）`, async () => {
  assert.equal(await pinned('b1.md', (r) => { age(r, FILE_FRESH_MS - 100); tool('agy', 'gb1', r); }), true);
  assert.equal(await pinned('b2.md', (r) => { age(r, FILE_FRESH_MS + 100); tool('agy', 'gb2', r); }), false);
});

test(`边界：文件比事件时刻晚 ${AFTER_EVENT_SLACK_MS / 1000} 秒以内写下的算（0.9 秒），以外的不算（1.1 秒）`, async () => {
  // 事件 2 秒前；文件 1.1 秒前写 → 比事件晚 0.9 秒；文件 0.9 秒前写 → 比事件晚 1.1 秒
  assert.equal(await pinned('b3.md', (r) => { age(r, 2000 - AFTER_EVENT_SLACK_MS + 100); tool('dimensio', 'db3', r, clock - 2000); }), true);
  assert.equal(await pinned('b4.md', (r) => { age(r, 2000 - AFTER_EVENT_SLACK_MS - 100); tool('dimensio', 'db4', r, clock - 2000); }), false);
});

// —— 停机期间的变化 ——

test('停机期间的变化（offline）启动后 30 分钟内认：事件时刻对得上文件修改时刻的 tool 回执 → 补记确定并盖章', async () => {
  write('off.md', 'claude');
  noteWrites(ctx, { agent: 'claude', sid: 'coff', files: [fileOf('off.md')], via: 'hook', at: clock });
  await later();
  _reloadLedgers();
  write('off.md', 'claude');                // 停机期间改的
  age('off.md', 2000);
  _resetJournal(); deps(); touchDir(ctx, M, P); await _tickJournal();
  const off = entriesOf('off.md').at(-1);
  assert.deepEqual([off.via, off.by, off.sure], ['offline', null, false]);
  clock = Date.now();                       // offline 条目的变化时刻是文件的修改时刻（真实的钟）：这一段让两边的钟对齐
  tool('dimensio', 'doff', 'off.md', clock - 1000);
  await later();
  const last = entriesOf('off.md').at(-1);
  assert.deepEqual([last.by, last.sure, last.fixes, last.stamped], ['dimensio', true, off.seq, true]);
});
