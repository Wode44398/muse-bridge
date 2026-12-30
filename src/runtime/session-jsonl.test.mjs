import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lineStr, readJsonlBatches, readJsonlLines, readJsonlLinesBack } from './session-jsonl.mjs';

const MB = 1 << 20;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsonl-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const make = (content) => { const f = path.join(dir, `${n++}.jsonl`); fs.writeFileSync(f, content); return f; };

const forward = async (file, start = 0, opts) => {
  const lines = [];
  const done = await readJsonlLines(file, start, fs.statSync(file).size, (l) => { lines.push(lineStr(l)); }, opts);
  return { lines, done };
};
const back = async (file, opts) => { const lines = []; await readJsonlLinesBack(file, (l) => { lines.push(lineStr(l)); }, opts); return lines; };

test('正读：完整行逐个交出，位置停在最后一个完整行之后', async () => {
  const f = make('{"a":1}\n\n{"b":2}\r\n{"half":');
  const r = await forward(f);
  assert.deepEqual(r.lines, ['{"a":1}', '', '{"b":2}']);
  assert.equal(r.done, Buffer.byteLength('{"a":1}\n\n{"b":2}\r\n'));
});

test('正读：末行没换行但已是完整 JSON，照样算；之后追加从原位置接上', async () => {
  const f = make('{"a":1}\n{"b":"好"}');
  const r = await forward(f);
  assert.deepEqual(r.lines, ['{"a":1}', '{"b":"好"}']);
  assert.equal(r.done, fs.statSync(f).size);
  fs.appendFileSync(f, '\n{"c":3}\n');
  assert.deepEqual((await forward(f, r.done)).lines, ['', '{"c":3}']);
});

test('空文件、起点等于终点：一行都没有', async () => {
  const f = make('');
  assert.deepEqual(await forward(f), { lines: [], done: 0 });
  assert.deepEqual(await back(f), []);
});

test('块边界切在多字节字符中间、切在换行前后，正读倒读都不丢字', async () => {
  for (let shift = -4; shift <= 4; shift++) {
    // 让「好」的三个字节依次跨过 1MB 边界
    const head = JSON.stringify({ pad: 'x'.repeat(MB - 20 + shift) });
    const rows = [head, JSON.stringify({ t: '好好好' }), JSON.stringify({ t: '图'.repeat(MB) }), '{"z":1}'];
    const f = make(rows.join('\n') + '\n');
    assert.deepEqual((await forward(f)).lines, rows, `shift ${shift}`);
    assert.deepEqual(await back(f), [...rows].reverse(), `shift ${shift}`);
  }
});

test('倒读是正读的倒序，块取多小都一样', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => JSON.stringify({ i, t: '字'.repeat(i % 7), e: '😀' }));
  for (const end of ['\n', '', '\n{"half":"半']) {
    const f = make(rows.join('\n') + end);
    const want = [...(await forward(f)).lines].reverse();
    for (const chunk of [1, 2, 3, 7, 64, 1000, 1 << 18]) assert.deepEqual((await back(f, { chunk })).filter(Boolean), want, `结尾 ${JSON.stringify(end)} 块 ${chunk}`);
  }
});

test('倒读：叫停之后不再往前读', async () => {
  const f = make('x'.repeat(8 * MB) + '\n{"a":1}\n{"b":2}\n');
  const fh = await fsp.open(f, 'r');
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  const read = test.mock.method(proto, 'read');
  try {
    const seen = [];
    assert.equal(await readJsonlLinesBack(f, (l) => { seen.push(lineStr(l)); return l.includes('"a"'); }), true);
    assert.deepEqual(seen, ['{"b":2}', '{"a":1}']);
    assert.equal(read.mock.callCount(), 1);
  } finally { read.mock.restore(); }
});

test('正读按 signal 中途退出，抛它的 reason', async () => {
  const f = make(('{"t":"' + 'x'.repeat(1000) + '"}\n').repeat(6000));
  const ac = new AbortController();
  let batches = 0;
  await assert.rejects(async () => {
    for await (const _ of readJsonlBatches(f, 0, fs.statSync(f).size, { signal: ac.signal })) if (++batches === 2) ac.abort(new Error('停'));
  }, /停/);
  assert.equal(batches, 2);
});
