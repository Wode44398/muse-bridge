import test from 'node:test';
import assert from 'node:assert/strict';
import { noAccountView } from './noAccount.js';

const b = (o = {}) => ({ title: '服务器未提供 Claude 账号', message: '可在设置 › Claude Code › 账号中添加自己的账号，或改用模型服务中的模型。', go: 'add', key: true, ...o });
const look = (v) => [v.title, v.message, v.acts.map((a) => a.label)];

test('还没有自己的账号：只说一句，按钮直接带他去登录；允许填自己的 Key 才给模型中心', () => {
  const went = [], v = noAccountView('claude', b(), (to) => went.push(to));
  assert.deepEqual(look(v), ['尚未登录 Claude 账号', '', ['登录账号', '模型中心']]);
  for (const a of v.acts) a.run();
  assert.deepEqual(went, ['agents/claude/accounts', 'model-hub']);
  assert.deepEqual(look(noAccountView('codex', b({ key: undefined }), () => {})), ['尚未登录 Codex 账号', '', ['登录账号']]);
});

test('有自己的但都用不了、只能找管理员：照服务端说的写，后一种不给账号页的按钮', () => {
  assert.deepEqual(look(noAccountView('claude', b({ go: 'fix', title: '甲', message: '乙', key: false }), () => {})), ['甲', '乙', ['账号设置']]);
  assert.deepEqual(look(noAccountView('claude', b({ go: '', title: '甲', message: '乙', key: false }), () => {})), ['甲', '乙', []]);
});

test('这个窗口打不开设置：不给按钮，说明写全去哪', () => {
  assert.deepEqual(look(noAccountView('claude', b(), null)), [b().title, b().message, []]);
});
