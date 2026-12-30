import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findRetryAnchor, findRewindAnchors } from './claude-rewind.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const make = (rows, end = '\n') => { const f = path.join(dir, `${n++}.jsonl`); fs.writeFileSync(f, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + end); return f; };
const user = (uuid, parentUuid, content = '问', more) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content }, ...more });
const asst = (uuid, parentUuid, more) => ({ type: 'assistant', uuid, parentUuid, message: { model: 'claude', content: [{ type: 'text', text: '答' }] }, ...more });
const result = (uuid, parentUuid, t = 'ok') => user(uuid, parentUuid, [{ type: 'tool_result', content: t }]);

test('回滚锚点：目标之前最后一条 assistant；首条消息没有更早处', async () => {
  const f = make([user('u1', null), asst('a1', 'u1'), asst('side', 'a1', { isSidechain: true }), result('r', 'a1', '图'.repeat(1 << 20)), '{坏行', asst('a2', 'r'), user('u2', 'a2'), asst('a3', 'u2')]);
  const p = findRewindAnchors(f, 'u2');
  assert.ok(p instanceof Promise);
  assert.deepEqual(await p, { convAnchor: 'a2' });
  assert.deepEqual(await findRewindAnchors(f, 'u1'), { convAnchor: null });
});

test('回滚锚点：目标不是真实用户消息、找不到、读不了都回 null', async () => {
  const f = make([user('u1', null), asst('a1', 'u1'), user('m', 'a1', '元', { isMeta: true }), user('s', 'a1', '子', { isSidechain: true })]);
  for (const id of ['a1', 'm', 's', '没有', '', undefined]) assert.equal(await findRewindAnchors(f, id), null, String(id));
  assert.equal(await findRewindAnchors(make([], ''), 'u1'), null);
  assert.equal(await findRewindAnchors(path.join(dir, '没有.jsonl'), 'u1'), null);
});

test('回滚锚点：同一个 uuid 出现两次以后一次为准；末行没换行也算', async () => {
  assert.deepEqual(await findRewindAnchors(make([user('u', null), asst('a', 'u'), user('u', 'a')], ''), 'u'), { convAnchor: 'a' });
});

test('重发锚点：沿父链找真回答，不被文件里排在前面的废弃分支带偏', async () => {
  const rows = [
    user('u1', null), asst('a1', 'u1'),
    user('x', 'a1'), asst('bad', 'x', { isApiErrorMessage: true }),
    { type: 'attachment', uuid: 'att', parentUuid: 'a1' },
    asst('syn', 'att', { message: { model: '<synthetic>', content: [] } }),
    result('r', 'syn'), user('meta', 'r', '元', { isMeta: true }),
    asst('other', 'bad'), user('u2', 'meta'),
  ];
  const p = findRetryAnchor(make(rows), 'u2');
  assert.ok(p instanceof Promise);
  assert.equal(await p, 'a1');
});

test('重发锚点：先碰到别的用户消息、链断了、成环、目标不对、读不了都回 null', async () => {
  const f = make([user('u1', null), asst('a1', 'u1'), user('u2', 'a1'), user('u3', 'u2'), user('lost', '断'),
    user('l1', 'l2', '环', { isMeta: true }), user('l2', 'l1', '环', { isMeta: true }), user('first', null)]);
  for (const id of ['u3', 'lost', 'l1', 'first', 'a1', '没有']) assert.equal(await findRetryAnchor(f, id), null, id);
  assert.equal(await findRetryAnchor(path.join(dir, '没有.jsonl'), 'u1'), null);
});
