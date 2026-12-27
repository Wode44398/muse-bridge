import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLoc, parseLoc, toAddress } from './loc.js';

test('位置转成地址再转回来不变，参数里带各种分隔符和中文也一样', () => {
  const args = ['a:b', 'c# projects', 'D:\\工作\\项目', '/home/x/y@z', '甲@乙#丙:丁/戊', '100%', '%23', 'a b', "it's (1)!*", '?q=1&x', '\n\t', '😀'];
  for (const arg of args) {
    for (const extra of [{}, { tab: 'usage' }, { row: 'notify.sound' }, { tab: 'usage', row: 'dimensio.collab.inbound' }]) {
      const loc = { page: 'shared/collab-space', arg, ...extra };
      const s = formatLoc(loc);
      assert.deepEqual(parseLoc(s), loc, s);
      assert.match(s, /^[\x21-\x7e]+$/, '地址里只有可见的 ASCII，能放进链接');
    }
  }
});

test('写法', () => {
  assert.equal(formatLoc({ page: 'device/notify', row: 'notify.sound' }), 'device/notify@notify.sound');
  assert.equal(formatLoc({ page: 'me/account', tab: 'usage' }), 'me/account#usage');
  assert.equal(formatLoc({ page: 'me/device', arg: 'x:1' }), 'me/device:x%3A1');
  assert.deepEqual(parseLoc('me/device:x%3A1#t@a.b'), { page: 'me/device', arg: 'x:1', tab: 't', row: 'a.b' });
});

test('旧分区名和乱写的不是地址', () => {
  for (const s of ['', 'general', 'ag-claude#dispatch', 'collab:sp:a/b', 'connect#changelog', '/x', 'a/', 'A/b', 'a/b c', 'me/device:%E0%A4%A', null, undefined, 3, {}]) assert.equal(parseLoc(s), null, String(s));
});

test('openSettings 收的几种写法', () => {
  assert.equal(toAddress('general'), 'general');
  assert.equal(toAddress({ page: 'device/notify', row: 'notify.on' }), 'device/notify@notify.on');
  for (const x of [null, undefined, '', {}, 5, { page: 3 }]) assert.equal(toAddress(x), null);
});
