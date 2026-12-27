import test from 'node:test';
import assert from 'node:assert/strict';
import { listed } from './options.js';
import { unread } from './unread.js';

test('没有值又没读到的才算没读到；旧数据、确实给了空的、没有这一项的都不算', () => {
  const c = (load, value) => ({ load, value, state: 'ok' });
  assert.deepEqual(['idle', 'loading', 'failed', 'ready', 'stale'].map((l) => unread(c(l))), ['loading', 'loading', 'failed', '', '']);
  assert.deepEqual([unread(c('failed', false)), unread(c('loading', null)), unread(null), unread(undefined)], ['', '', '', '']);
});

test('现在的值不在选项里：补上它自己，不停在第一项；在选项里的原样', () => {
  const o = [{ value: 'UTC', label: 'UTC' }, { value: 'Asia/Tokyo', label: '东京' }];
  assert.equal(listed(o, 'UTC'), o);
  assert.deepEqual(listed(o, 'Asia/Example')[0], { value: 'Asia/Example', label: 'Asia/Example' });
  assert.equal(listed(o, null, '跟随默认')[0].label, '跟随默认');
  assert.equal(listed(o, undefined)[0].label, '—');
});
