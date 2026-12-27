// node --test src/components/admin/policyForm.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { formOf, isDirty, mergeForm } from './policyForm.js';

const policy = (over = {}) => ({ quota: { dayTurns: 20, weekTurns: 0 }, maxUserTurns: 0, maxParallelPerUser: 2, timezone: 'Asia/Shanghai', ...over });

test('服务端的值转成表单：未设置与并发 0 显示为空', () => {
  const f = formOf(policy());
  assert.equal(f.dayTurns, 20);
  assert.equal(f.weekTurns, 0);
  assert.equal(f.dayVideo, '');
  assert.equal(f.maxUserTurns, '');
  assert.equal(f.maxParallelPerUser, 2);
});

test('只提交开关：改过的数字保留，没改过的跟随服务端', () => {
  const base = formOf(policy());
  const form = { ...base, dayTurns: 35 };
  const next = formOf(policy({ maxParallelPerUser: 4 }));
  const out = mergeForm(form, base, next);
  assert.equal(out.dayTurns, 35);
  assert.equal(out.maxParallelPerUser, 4);
  assert.equal(isDirty(out, next), true);
});

test('保存成功：提交过的字段采用服务端归整后的值，不再算未保存', () => {
  const base = formOf(policy());
  const sent = { ...base, maxUserTurns: 0, timezone: '', dayTurns: 35 };
  const next = formOf(policy({ quota: { dayTurns: 35, weekTurns: 0 } }));
  const out = mergeForm({ ...sent }, base, next, sent);
  assert.deepEqual(out, next);
  assert.equal(isDirty(out, next), false);
});

test('保存途中又改的字段仍保留', () => {
  const base = formOf(policy());
  const sent = { ...base, dayTurns: 35 };
  const next = formOf(policy({ quota: { dayTurns: 35, weekTurns: 0 } }));
  const out = mergeForm({ ...sent, dayTurns: 40, dayMedia: 5 }, base, next, sent);
  assert.equal(out.dayTurns, 40);
  assert.equal(out.dayMedia, 5);
});

test('清空后的 null 与空字符串同义；清空已有的值算改动', () => {
  const base = formOf(policy());
  assert.equal(isDirty({ ...base, dayVideo: null }, base), false);
  assert.equal(isDirty({ ...base, dayTurns: null }, base), true);
  assert.equal(mergeForm({ ...base, dayTurns: null }, base, base).dayTurns, null);
});
