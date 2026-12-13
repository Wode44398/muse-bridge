import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quoteFieldsOf, isQuotePath, attachmentNote } from './chat-quote.mjs';

const UP = process.platform === 'win32' ? 'C:\\u\\uploads\\' : '/u/uploads/';

test('kind:chat 照前端给的认：quoteAgent 只收四家，quoteId 截 80', () => {
  const p = UP + '1765000000000-chatref-claude~abc--方案.md';
  assert.deepEqual(quoteFieldsOf({ path: p, kind: 'chat', quoteId: 'x1', quoteAgent: 'agy' }), { quote: true, quoteId: 'x1', quoteAgent: 'agy' });
  // 不认的来源：退回存盘名里写的那一家
  assert.deepEqual(quoteFieldsOf({ path: p, kind: 'chat', quoteId: 'x1', quoteAgent: 'evil' }), { quote: true, quoteId: 'x1', quoteAgent: 'claude' });
  const long = 'a'.repeat(200);
  assert.equal(quoteFieldsOf({ path: UP + 'x.md', kind: 'chat', quoteId: long, quoteAgent: 'dimensio' }).quoteId.length, 80);
});

test('没写字段的按存盘名认回来：新格式带来源，旧「--」格式算 Codex，旧 Claude 格式算 Claude', () => {
  assert.deepEqual(quoteFieldsOf({ path: UP + '1765000000000-chatref-dimensio~s_9--标题.md' }), { quote: true, quoteId: 's_9', quoteAgent: 'dimensio' });
  assert.deepEqual(quoteFieldsOf({ path: UP + '1765000000000-chatref-01a21814-794f--旧线程.md', kind: 'text' }), { quote: true, quoteId: '01a21814-794f', quoteAgent: 'codex' });
  assert.deepEqual(quoteFieldsOf({ path: UP + '1765000000000-chatref-0d3c2b1a-1111-2222-3333-444455556666-会话.md' }),
    { quote: true, quoteId: '0d3c2b1a-1111-2222-3333-444455556666', quoteAgent: 'claude' });
});

test('普通文件、语音不是引用；kind:chat 却认不出会话 id 的不当引用', () => {
  assert.deepEqual(quoteFieldsOf({ path: UP + '1765000000000-report.md', kind: 'text' }), {});
  assert.deepEqual(quoteFieldsOf({ path: UP + 'v.wav', kind: 'voice' }), {});
  assert.deepEqual(quoteFieldsOf({ path: UP + 'x.md', kind: 'chat' }), {});
  assert.deepEqual(quoteFieldsOf(null), {});
});

test('附件说明：引用的对话行尾标注并补一句先读再答；没有引用时与原来逐字相同', () => {
  const plain = [UP + 'a.txt'];
  assert.equal(attachmentNote(plain), '本轮附件（只处理这些已授权路径）：\n- ' + UP + 'a.txt\n\n');
  assert.equal(attachmentNote([]), '');
  const q = UP + '1765000000000-chatref-agy~c1--讨论.md';
  const note = attachmentNote([UP + 'a.txt', q]);
  assert.match(note, /标注「引用的对话」的是用户从另一段对话拖过来的完整记录/);
  assert.ok(note.includes('- ' + q + '  ← 引用的对话'));
  assert.ok(note.includes('- ' + UP + 'a.txt\n'));
  assert.ok(isQuotePath(q));
  assert.ok(!isQuotePath(UP + 'a.txt'));
});
