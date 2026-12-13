// 账号数据读写（runtime/system-store.mjs）的契约：
//   · 文件不存在（目录在）= 空表，能正常写；
//   · 文件在但 JSON 坏了 / 结构不对 = 读坏：写回被拒（StoreUnreadableError），磁盘上的原文件一个字节都不变；
//   · 读坏时有上一次读到的内容就先用它，修好文件后读一次即恢复写入；
//   · 目录都不见了（网络盘掉线）也算读坏，不当成新部署；
//   · 写入是临时文件 + 改名，不留临时文件。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStore, writeStore, storeReadOk, StoreUnreadableError, _resetStoreState } from './system-store.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-sysstore-'));
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const dirOf = () => mkdtempSync(path.join(tmp, 'd-'));

// 测试里会故意读坏文件，error 日志是预期的，收起来免得刷屏
const origError = console.error;
const errors = [];
beforeEach(() => { _resetStoreState(); errors.length = 0; console.error = (...a) => errors.push(a.join(' ')); });
process.on('exit', () => { console.error = origError; });

test('文件不存在：空表，写入正常、不留临时文件', () => {
  const dir = dirOf();
  const f = path.join(dir, 'users.json');
  assert.deepEqual(readStore(f, {}), {});
  assert.equal(storeReadOk(f), true);
  assert.deepEqual(readStore(path.join(dir, 'retired.json'), []), []);
  writeStore(f, { alice: { name: 'alice' } }, 2);
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { alice: { name: 'alice' } });
  assert.deepEqual(readdirSync(dir).filter((x) => x.endsWith('.tmp')), []);
  assert.equal(errors.length, 0);
});

test('JSON 坏了：写回被拒，原文件不变，记一条 error', () => {
  const dir = dirOf();
  const f = path.join(dir, 'users.json');
  const broken = '{"alice":{"name":"alice"},';
  writeFileSync(f, broken);
  assert.deepEqual(readStore(f, {}), {});
  assert.equal(storeReadOk(f), false);
  assert.throws(() => writeStore(f, { bob: { name: 'bob' } }), (e) => e instanceof StoreUnreadableError && e.status === 503);
  assert.equal(readFileSync(f, 'utf8'), broken);
  assert.ok(errors.some((s) => s.includes('读取失败') && s.includes('users.json')));
  // 读坏期间反复读，同一个文件不重复刷日志
  readStore(f, {}); readStore(f, {});
  assert.equal(errors.filter((s) => s.includes('读取失败')).length, 1);
});

test('本进程没读过就直接写：先读一遍，坏文件照样不覆盖', () => {
  const dir = dirOf();
  const f = path.join(dir, 'invites.json');
  writeFileSync(f, 'not json');
  assert.throws(() => writeStore(f, {}), StoreUnreadableError);
  assert.equal(readFileSync(f, 'utf8'), 'not json');
});

test('结构不对（该是对象却是数组 / null）也算读坏', () => {
  const dir = dirOf();
  const f = path.join(dir, 'usage.json');
  writeFileSync(f, '[1,2]');
  assert.deepEqual(readStore(f, {}), {});
  assert.equal(storeReadOk(f), false);
  const g = path.join(dir, 'retired.json');
  writeFileSync(g, 'null');
  assert.deepEqual(readStore(g, []), []);
  assert.equal(storeReadOk(g), false);
  assert.throws(() => writeStore(g, []), StoreUnreadableError);
  assert.equal(readFileSync(g, 'utf8'), 'null');
});

test('读坏时先用上一次读到的内容；修好后恢复写入', () => {
  const dir = dirOf();
  const f = path.join(dir, 'users.json');
  writeFileSync(f, JSON.stringify({ alice: { name: 'alice' } }));
  assert.deepEqual(readStore(f, {}), { alice: { name: 'alice' } });
  writeFileSync(f, '{oops');
  assert.deepEqual(readStore(f, {}), { alice: { name: 'alice' } }, '读坏时返回上一次的好内容，不是空表');
  assert.throws(() => writeStore(f, {}), StoreUnreadableError);
  assert.equal(readFileSync(f, 'utf8'), '{oops');
  writeFileSync(f, JSON.stringify({ alice: { name: 'alice' }, bob: { name: 'bob' } }));
  assert.equal(Object.keys(readStore(f, {})).length, 2);
  assert.equal(storeReadOk(f), true);
  writeStore(f, { carol: { name: 'carol' } });
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { carol: { name: 'carol' } });
});

test('所在目录不见了：算读坏，不在原处另起一份空账号库', () => {
  const dir = path.join(tmp, 'gone-' + Date.now());
  const f = path.join(dir, 'users.json');
  assert.deepEqual(readStore(f, {}), {});
  assert.equal(storeReadOk(f), false);
  assert.throws(() => writeStore(f, { a: 1 }), StoreUnreadableError);
  assert.equal(existsSync(dir), false);
});

test('BOM 开头的文件照常读', () => {
  const dir = dirOf();
  const f = path.join(dir, 'users.json');
  writeFileSync(f, '﻿' + JSON.stringify({ a: { name: 'a' } }));
  assert.deepEqual(readStore(f, {}), { a: { name: 'a' } });
  assert.equal(storeReadOk(f), true);
});
