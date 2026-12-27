// 几处同时在读同一份数据：只采用最后发出的那一次
import test from 'node:test';
import assert from 'node:assert/strict';
import { latestRead } from './latestRead.js';

const later = () => { let done, fail; const p = new Promise((a, b) => { done = a; fail = b; }); return { p, done, fail }; };

test('写之前发出、晚到的那次不采用；等它的人拿到的是后一次的结果', async () => {
  const read = latestRead(), seen = [], put = (r) => { seen.push(r); return '采用 ' + r; }, no = () => '失败';
  const a = later(), b = later(), first = read(() => a.p, put, no), second = read(() => b.p, put, no);
  b.done(['新']); assert.equal(await second, '采用 新');
  a.done(['旧']); assert.equal(await first, '采用 新');
  assert.deepEqual(seen, [['新']]);
});

test('先发的先到也不采用：后一次马上就来，画面不闪一下旧的', async () => {
  const read = latestRead(), seen = [], put = (r) => seen.push(r), a = later(), b = later();
  const first = read(() => a.p, put, () => 0); read(() => b.p, put, () => 0);
  a.done(['旧']); await new Promise((r) => setTimeout(r)); assert.deepEqual(seen, []);
  b.done(['新']); await first; assert.deepEqual(seen, [['新']]);
});

test('没读到的只有最后一次才算；收下时出错（回包不像样）也算没读到', async () => {
  const read = latestRead(), a = later(), b = later(), bad = [];
  const first = read(() => a.p, (r) => r, (e) => { bad.push(e.message); return false; }), second = read(() => b.p, (r) => r, (e) => { bad.push(e.message); return false; });
  a.fail(new Error('先发的断了')); b.done(['好']); assert.deepEqual(await first, ['好']); assert.deepEqual(await second, ['好']); assert.deepEqual(bad, []);
  assert.equal(await read(async () => null, (r) => r.items, (e) => { bad.push(e.name); return false; }), false); assert.deepEqual(bad, ['TypeError']);
  assert.equal(await read(async () => '<html>请登录</html>', () => '画成空的', (e) => e.code), 'invalid', '代理页、登录页也是 200');
});

test('屏幕上什么都没有时，后发的断了就用先读到的，不画成读取失败；画着东西的不用，它可能是写入之前的', async () => {
  for (const bare of [true, false]) {
    const read = latestRead(), seen = [], bad = [], a = later(), b = later(), args = [(r) => seen.push(r), (e) => bad.push(e), () => bare];
    const one = read(() => a.p, ...args), two = read(() => b.p, ...args);
    a.done(['先']); await new Promise((r) => setTimeout(r)); assert.deepEqual(seen, []);
    b.fail(new Error('断开')); await Promise.all([one, two]);
    assert.deepEqual([seen, bad.length], bare ? [[['先']], 0] : [[], 1]);
  }
});

test('留着的只用更新的那份；没权限了、收下时出错的照样算没读到', async () => {
  const run = async (order, err, put = (r, seen) => seen.push(r)) => {
    const read = latestRead(), seen = [], bad = [], L = [later(), later(), later()];
    const all = L.map((x) => read(() => x.p, (r) => put(r, seen), (e) => bad.push(e), () => true));
    for (const k of order) { L[k].done([k]); await new Promise((r) => setTimeout(r)); }
    L[2].fail(err); await Promise.all(all);
    return [seen, bad.length];
  };
  assert.deepEqual(await run([1, 0], new Error('断开')), [[[1]], 0]);
  assert.deepEqual(await run([0, 1], Object.assign(new Error('没权限'), { status: 403 })), [[], 1]);
  assert.deepEqual(await run([0, 1], new Error('断开'), () => { throw new Error('收不下'); }), [[], 1]);
});

test('一直没有回音：30 秒算没读到，之后还能再读', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const read = latestRead(), bad = [], p = read(() => new Promise(() => {}), () => 'ok', (e) => { bad.push(e.code); return 'no'; });
  t.mock.timers.tick(30_000);
  assert.equal(await p, 'no'); assert.deepEqual(bad, ['timeout']);
  assert.equal(await read(async () => ({}), () => 'ok', () => 'no'), 'ok');
});
