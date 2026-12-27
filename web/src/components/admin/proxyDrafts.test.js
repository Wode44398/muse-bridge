// node --test src/components/admin/proxyDrafts.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrafts, memberKey } from './proxyDrafts.js';

test('键用账号 id；老账号用名字；不与管理员本人相撞', () => {
  assert.equal(memberKey({ name: 'nina', id: 'nina-x1' }), memberKey({ name: 'nina2', id: 'nina-x1' }));
  assert.equal(memberKey({ name: 'old' }), 'u:old');
  assert.notEqual(memberKey({ name: 'admin' }), memberKey({ name: 'x', id: 'admin' }));
});

test('新目标为空，切回时恢复', () => {
  const d = createDrafts();
  d.put('u:a', null, '给甲的');
  assert.equal(d.take('u:b', null), '');
  assert.equal(d.take('u:a', null), '给甲的');
});

test('同一成员的不同会话分开存', () => {
  const d = createDrafts();
  d.put('u:a', 's1', '一');
  d.put('u:a', null, '新');
  assert.equal(d.take('u:a', 's2'), '');
  assert.equal(d.take('u:a', 's1'), '一');
  assert.equal(d.take('u:a', null), '新');
});

test('取出后移除；空白内容不存并清掉旧稿', () => {
  const d = createDrafts();
  d.put('u:a', 's1', '一');
  d.take('u:a', 's1');
  assert.equal(d.take('u:a', 's1'), '');
  d.put('u:a', 's1', '二');
  d.put('u:a', 's1', '  ');
  assert.equal(d.take('u:a', 's1'), '');
});

test('切回成员时只回到留有草稿的那个会话', () => {
  const d = createDrafts();
  assert.equal(d.resume('u:a'), null);
  d.put('u:a', 's1', '一');
  assert.equal(d.resume('u:a'), 's1');
  d.put('u:a', 's2', '');
  assert.equal(d.resume('u:a'), null);
});
