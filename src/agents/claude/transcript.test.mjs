import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastRealUserUuid } from './transcript.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const make = (rows, end = '\n') => { const f = path.join(dir, `${n++}.jsonl`); fs.writeFileSync(f, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + end); return f; };
const user = (uuid, content, more) => ({ type: 'user', uuid, message: { role: 'user', content }, ...more });
const text = (t) => [{ type: 'text', text: t }];
const result = (uuid, t = 'ok') => user(uuid, [{ type: 'tool_result', tool_use_id: 'x', content: t }]);
const asst = (uuid) => ({ type: 'assistant', uuid, message: { content: text('答') } });

test('返回 Promise；取最后一条真实用户消息', async () => {
  const p = lastRealUserUuid(make([user('a', '一'), asst('b'), user('c', text('二')), asst('d')]));
  assert.ok(p instanceof Promise);
  assert.equal(await p, 'c');
});

test('不是用户说的话一律跳过', async () => {
  const noise = [
    result('r'),
    user('mix', [...text('夹着文字'), { type: 'tool_result', tool_use_id: 'x', content: '' }]),
    user('meta', '元信息', { isMeta: true }),
    user('side', '子 agent', { isSidechain: true }),
    user(undefined, '没有 uuid'),
    user('blank', '  '),
    user('img', [{ type: 'image' }]),
    user('t', '<task-notification>完成</task-notification>'),
    user('g', text(' <agent-notification>完成')),
    user('h', '<bash-notification>完成'),
    user('i', text('[Request interrupted by user for tool use]')),
    asst('z'), '{坏行', '',
  ];
  assert.equal(await lastRealUserUuid(make([user('want', '真的'), ...noise])), 'want');
  assert.equal(await lastRealUserUuid(make(noise)), null);
});

test('正文里引用到 "type":"tool_result" 的用户消息不会被误跳', async () => {
  assert.equal(await lastRealUserUuid(make([user('a', '早'), user('b', '看这段 {"type":"tool_result"} 是什么')])), 'b');
});

test('末行没换行、末尾是半行、文件为空或不存在', async () => {
  const rows = [user('a', '一'), user('b', '二')];
  assert.equal(await lastRealUserUuid(make(rows, '')), 'b');
  assert.equal(await lastRealUserUuid(make(rows, '\n{"type":"user","uuid":"c","mess')), 'b');
  assert.equal(await lastRealUserUuid(make([], '')), null);
  assert.equal(await lastRealUserUuid(path.join(dir, '没有.jsonl')), null);
});

test('后面跟着几十 MB 工具结果、消息本身跨好几块，都找得到', async () => {
  const big = result('r', '图'.repeat(1 << 20));
  for (let pad = 0; pad < 4; pad++) assert.equal(await lastRealUserUuid(make([user('old', '旧'), user('want', '好'.repeat(200_000 + pad)), ...Array(8).fill(big), asst('z')])), 'want');
});
