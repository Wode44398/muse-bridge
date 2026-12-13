// i18n-ignore-file
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule } from './schedule.js';

test('常用写法', () => {
  assert.deepEqual(parseSchedule('每天 09:00'), { type: 'daily', hour: 9, minute: 0 });
  assert.deepEqual(parseSchedule('每天早上九点'), { type: 'daily', hour: 9, minute: 0 });
  assert.deepEqual(parseSchedule('工作日 9 点半'), { type: 'weekdays', hour: 9, minute: 30 });
  assert.deepEqual(parseSchedule('每周三下午三点'), { type: 'weekly', days: [3], hour: 15, minute: 0 });
  assert.deepEqual(parseSchedule('每周日 18:45'), { type: 'weekly', days: [0], hour: 18, minute: 45 });
  assert.deepEqual(parseSchedule('每小时'), { type: 'hourly', minute: 0 });
  assert.deepEqual(parseSchedule('晚上十点'), { type: 'daily', hour: 22, minute: 0 });
});
test('英文写法', () => {
  assert.deepEqual(parseSchedule('daily 09:00'), { type: 'daily', hour: 9, minute: 0 });
  assert.deepEqual(parseSchedule('weekdays 9:30'), { type: 'weekdays', hour: 9, minute: 30 });
  assert.deepEqual(parseSchedule('every monday 3:00 pm'), { type: 'weekly', days: [1], hour: 15, minute: 0 });
  assert.deepEqual(parseSchedule('hourly'), { type: 'hourly', minute: 0 });
});
test('认不出的回 null', () => {
  assert.equal(parseSchedule('跑一遍测试'), null);
  assert.equal(parseSchedule('25:00'), null);
  assert.equal(parseSchedule(''), null);
});
