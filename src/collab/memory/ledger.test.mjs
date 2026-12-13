// 台账：按数据目录隔离、seq 递增、封顶、去抖落盘、读回、查询。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { ledgerOf, ledgerFile, appendEntry, patchEntry, setFileMeta, queryLog, entriesAfter, flushLedgersNow, _reloadLedgers, _resetLedgers, _ledgerLimits, dirKey, LEDGER_DIR } from './ledger.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-ledger-'));
test.after(() => { _resetLedgers(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const a = { dataDir: path.join(tmp, 'a') };
const b = { dataDir: path.join(tmp, 'b') };
const dir = path.join(tmp, 'mem');

test('按账号一份、文件在 <dataDir>/collab-memory/<dirKey>.json', () => {
  const la = ledgerOf(a, dir), lb = ledgerOf(b, dir);
  assert.notEqual(la, lb);
  assert.equal(ledgerFile(a, dir), path.join(a.dataDir, LEDGER_DIR, dirKey(dir) + '.json'));
  assert.equal(dirKey(dir), dirKey(dir + path.sep), '尾斜杠不算');
  assert.equal(la.persisted, false);
  assert.equal(ledgerOf({}, dir), null, '没有数据目录 → null');
});

test('记一条、改一条、清单、查询、落盘读回', () => {
  const st = ledgerOf(a, dir);
  const e1 = appendEntry(st, { at: Date.now() - 20, file: 'x.md', op: 'create', by: 'claude', via: 'hook', sure: true, hash: 'h1', size: 3 });
  const e2 = appendEntry(st, { at: Date.now() - 10, file: 'y.md', op: 'modify', by: null, via: 'watch', sure: false, junk: 1 });
  assert.deepEqual([e1.seq, e2.seq], [1, 2]);
  assert.equal(e2.junk, undefined, '不认识的字段丢掉');
  assert.equal(appendEntry(st, { file: 'z.md', op: 'bogus' }), null);
  patchEntry(st, 1, { stamped: true });
  setFileMeta(st, 'x.md', { hash: 'h1', by: 'claude' });
  assert.deepEqual(queryLog(st, { limit: 1 }), { entries: [{ ...e2 }], more: true });
  assert.equal(queryLog(st, { file: 'x.md' }).entries[0].stamped, true);
  assert.deepEqual(entriesAfter(st, 1).map((e) => e.seq), [2]);
  assert.ok(!existsSync(ledgerFile(a, dir)), '去抖：还没写');
  flushLedgersNow();
  const disk = JSON.parse(readFileSync(ledgerFile(a, dir), 'utf8'));
  assert.equal(disk.seq, 2);
  _reloadLedgers();
  const again = ledgerOf(a, dir);
  assert.equal(again.persisted, true);
  assert.equal(again.log.length, 2);
  assert.deepEqual(again.files['x.md'], { hash: 'h1', by: 'claude' });
  // 重启后序号跳一段：上个进程没落盘就发出去的序号不会再被别的条目用
  assert.equal(appendEntry(again, { file: 'w.md', op: 'delete', by: null, via: 'watch', sure: false }).seq, 3 + _ledgerLimits.SEQ_JUMP);
});

test('封顶：超过上限丢最老的', () => {
  const st = ledgerOf(b, dir);
  for (let i = 0; i < _ledgerLimits.MAX_LOG + 5; i++) appendEntry(st, { at: Date.now(), file: `f${i}.md`, op: 'create', by: null, via: 'watch', sure: false });
  assert.equal(st.log.length, _ledgerLimits.MAX_LOG);
  assert.equal(st.log[0].file, 'f5.md');
  appendEntry(st, { at: 1, file: 'old.md', op: 'create', by: null, via: 'watch', sure: false });
  assert.ok(!st.log.some((e) => e.file === 'old.md'), '90 天以前的丢掉');
});

test('进程退出时同步落一次盘（去抖里还没写的不丢）；待定项一起存、读回', () => {
  const dd = path.join(tmp, 'exit-data');
  mkdirSync(dd, { recursive: true });
  const mod = pathToFileURL(path.resolve('src/collab/memory/ledger.mjs')).href;
  const code = `import { ledgerOf, appendEntry, touchLedger } from ${JSON.stringify(mod)};
const st = ledgerOf({ dataDir: ${JSON.stringify(dd)} }, ${JSON.stringify(dir)});
appendEntry(st, { at: Date.now(), file: 'x.md', op: 'create', by: null, via: 'watch', sure: false });
st.pending = { 'y.md': { rel: 'y.md', firstAt: 1, lastAt: 1, instant: [], turn: [{ agent: 'codex', sid: 's', at: 1, via: 'turn' }] } };
touchLedger(st);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const file = ledgerFile({ dataDir: dd }, dir);
  assert.ok(existsSync(file), '退出时写了');
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(disk.log.length, 1);
  assert.equal(disk.pending['y.md'].turn[0].agent, 'codex');
  _resetLedgers();
  assert.equal(ledgerOf({ dataDir: dd }, dir).pending['y.md'].rel, 'y.md');
});
