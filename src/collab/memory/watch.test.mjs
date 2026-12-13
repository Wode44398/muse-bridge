// 监听：relOk 的过滤；真的 fs.watch 接到日志（外部改的记成 by:null）；撤掉后不再收；进程能自己退出（persistent:false）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { relOk, toRel, watchDir, unwatchDir, isWatching, _resetWatches, _setWatchDebounce } from './watch.mjs';
import { _setPluginStoreFile, setSpace, setSpaceMemory } from '../spaces.mjs';
import { touchDir, ledgerForDir, _setJournalDeps, _resetJournal, _tickJournal, _journalStates, _journalInflight } from './journal.mjs';
import { _resetLedgers } from './ledger.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-watch-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
test.after(async () => { _resetJournal(); _resetWatches(); await Promise.allSettled(_journalInflight()); _resetLedgers(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('relOk：只收 .md、不收点开头与 node_modules、最多三层', () => {
  assert.ok(relOk('a.md') && relOk('sub/b.MD') && relOk('x\\y\\c.md'));
  for (const bad of ['a.txt', '.hidden.md', '.git/x.md', 'node_modules/a.md', 'a/b/c/d.md', '']) assert.ok(!relOk(bad), bad);
  assert.equal(toRel('x\\y\\c.md'), 'x/y/c.md');
});

test('watchDir：目录不存在 → false；同 id 重复调不另开；撤掉', () => {
  assert.equal(watchDir('w0', path.join(tmp, 'nope'), () => {}), false);
  const d = path.join(tmp, 'w1');
  mkdirSync(d);
  assert.equal(watchDir('w1', d, () => {}), true);
  assert.equal(watchDir('w1', d, () => {}), true);
  assert.ok(isWatching('w1'));
  unwatchDir('w1');
  assert.ok(!isWatching('w1'));
});

test('被监听的目录本身被删：关掉监听、报一次重扫，不空转（Windows 下 fs.watch 会无限连发事件）', async () => {
  _setWatchDebounce(10);
  const d = path.join(tmp, 'gone-soon');
  mkdirSync(d);
  writeFileSync(path.join(d, 'a.md'), 'x');
  const seen = [];
  assert.equal(watchDir('wg', d, (rel) => seen.push(rel)), true);
  await wait(50);
  rmSync(d, { recursive: true, force: true });
  await wait(300);
  const before = process.cpuUsage();
  await wait(500);
  const used = process.cpuUsage(before);
  assert.ok((used.user + used.system) / 1000 < 250, `删掉之后还在空转：${(used.user + used.system) / 1000}ms CPU / 500ms`);
  assert.ok(seen.includes(null), '报了重扫');
  unwatchDir('wg');
  _setWatchDebounce(300);
});

test('真监听接到变更日志：没人在跑 → 外部（by:null）', async () => {
  _setWatchDebounce(20);
  let clock = Date.now();
  _setJournalDeps({ now: () => clock, watch: true, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
  const ctx = { kind: 'admin', key: 'k-watch', dataDir: path.join(tmp, 'data'), cwd: tmp, agents: ['claude'] };
  const P = path.join(tmp, 'ws');
  const M = path.join(P, 'memory');
  mkdirSync(M, { recursive: true });
  writeFileSync(path.join(M, 'MEMORY.md'), '# 索引\n');
  setSpace(ctx, { path: P, on: true });
  setSpaceMemory(ctx, P, { memoryDir: M, memorySource: 'workspace' });
  touchDir(ctx, M, P);
  await _tickJournal();
  await wait(100);
  writeFileSync(path.join(M, 'ext.md'), '---\nname: ext\nmetadata:\n  last_edited_by: kimi\n---\n');
  const st = _journalStates()[0];
  for (let i = 0; i < 60 && !st.pending.has('ext.md'); i++) await wait(50);
  assert.ok(st.pending.has('ext.md'), '监听收到了');
  clock += 3000;
  await _tickJournal();
  const e = ledgerForDir(ctx, M).log.find((x) => x.file === 'ext.md');
  assert.ok(e);
  assert.deepEqual([e.op, e.by, e.via, e.sure, e.claimed], ['create', null, 'watch', false, 'kimi']);
  _setWatchDebounce(300);
});
