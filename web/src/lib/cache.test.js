// 离线缓存的键与上限：node 里没有 IndexedDB，这里给一个只够 cache.js 用的替身。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const rows = new Map();
const log = { opened: 0, rangeDeletes: [], failRangeDelete: false };

function inRange(k, r) {
  return (r.lowerOpen ? k > r.lower : k >= r.lower) && (r.upperOpen ? k < r.upper : k <= r.upper);
}

globalThis.IDBKeyRange = {
  bound: (lower, upper, lowerOpen = false, upperOpen = false) => ({ lower, upper, lowerOpen, upperOpen }),
};

function transaction() {
  const tx = {};
  const ops = [];
  const request = (run) => {
    const rq = {};
    ops.push(() => { rq.result = run(); rq.onsuccess?.(); });
    return rq;
  };
  tx.objectStore = () => ({
    put: (row) => request(() => { rows.set(row.k, structuredClone(row)); }),
    get: (k) => request(() => structuredClone(rows.get(k))),
    delete: (k) => {
      if (typeof k === 'string') return request(() => { rows.delete(k); });
      log.rangeDeletes.push(k);
      if (log.failRangeDelete) throw new Error('DataError');
      return request(() => { for (const key of [...rows.keys()]) if (inRange(key, k)) rows.delete(key); });
    },
    openCursor: () => {
      const keys = [...rows.keys()].sort();
      const rq = {};
      const step = (i) => ops.push(() => {
        rq.result = i < keys.length ? { value: structuredClone(rows.get(keys[i])), continue: () => step(i + 1) } : null;
        rq.onsuccess();
      });
      step(0);
      return rq;
    },
  });
  const pump = () => {
    if (ops.length) { ops.shift()(); queueMicrotask(pump); } else tx.oncomplete?.();
  };
  queueMicrotask(pump);
  return tx;
}

globalThis.indexedDB = {
  open() {
    log.opened++;
    const r = { result: { objectStoreNames: { contains: () => true }, transaction } };
    queueMicrotask(() => r.onsuccess());
    return r;
  },
};

// 清理是排到空闲时做的：收下回调，测试里自己决定什么时候跑
const idle = [];
globalThis.requestIdleCallback = (fn) => { idle.push(fn); };
const runIdle = async () => {
  while (idle.length) idle.shift()();
  await new Promise((r) => setTimeout(r, 20));
};

const row = (k, extra = {}) => ({ k, v: { old: true }, ts: 1, order: 1, bytes: 10, ...extra });
rows.set('agy:s1', row('agy:s1'));
rows.set('agy:s2', row('agy:s2'));
rows.set('msg:c1', row('msg:c1'));
rows.set('vmsg:v1', row('vmsg:v1'));
rows.set('sessions', row('sessions'));

const load = (tag) => import(`./cache.js?${tag}`);
const cache = await load('first');

test('打开库时把旧形状的 agy 行按键区间删掉，别的不动；新键存取照常', async () => {
  assert.equal(await cache.getCachedAgySessionMeta('s1'), null);
  assert.deepEqual([...rows.keys()].sort(), ['msg:c1', 'sessions', 'vmsg:v1']);
  assert.deepEqual(log.rangeDeletes, [{ lower: 'agy:', upper: 'agy;', lowerOpen: false, upperOpen: true }]);

  await cache.cacheAgySession('s1', { messages: [{ text: '新' }] }, 'agy2:abc.p80');
  assert.ok(rows.has('agy2:s1'));
  const hit = await cache.getCachedAgySessionMeta('s1');
  assert.equal(hit.v.messages[0].text, '新');
  assert.equal(hit.fp, 'agy2:abc.p80');
  assert.equal(rows.get('agy2:s1').bytes, JSON.stringify({ messages: [{ text: '新' }] }).length * 2);
  await cache.removeCachedAgySession('s1');
  assert.equal(rows.has('agy2:s1'), false);
});

test('再次打开：新键的行不会被当成旧行删掉', async () => {
  await cache.cacheAgySession('keep', { messages: [] });
  const again = await load('second');
  assert.ok((await again.getCachedAgySessionMeta('keep'))?.v);
});

test('旧行删不掉时库照样能用', async () => {
  log.failRangeDelete = true;
  const c = await load('third');
  await c.cacheMessages('c2', [{ role: 'user' }]);
  assert.deepEqual(await c.getCachedMessages('c2'), [{ role: 'user' }]);
  log.failRangeDelete = false;
});

test('超过 8M 字符的 agy 详情不写，之前那份也删掉（留着就是对不上的旧内容）；Claude 的照旧写', async () => {
  const big = { messages: [{ text: 'x'.repeat(8 * 1024 * 1024) }] };
  await cache.cacheAgySession('big', { messages: [] }, 'f1');
  assert.ok(rows.has('agy2:big'));
  await cache.cacheAgySession('big', big, 'f2');
  assert.equal(rows.has('agy2:big'), false);
  await cache.cacheMessages('big', big);
  assert.ok(rows.has('msg:big'));
  await cache.removeCachedMessages('big');
});

test('一次写入只序列化一遍', async () => {
  const { stringify } = JSON;
  let calls = 0;
  JSON.stringify = (...a) => { calls++; return stringify(...a); };
  try { await cache.cacheAgySession('once', { messages: [] }); } finally { JSON.stringify = stringify; }
  assert.equal(calls, 1);
});

test('按条数淘汰最早写入的 agy 行，别的来源不受影响', async () => {
  rows.clear();
  rows.set('msg:c1', row('msg:c1'));
  for (let i = 0; i < 101; i++) rows.set(`agy2:n${i}`, row(`agy2:n${i}`, { order: i + 1 }));
  delete rows.get('agy2:n100').bytes;   // 早先写的行没有记大小
  await cache.cacheAgySession('last', { messages: [] });
  await runIdle();
  const kept = [...rows.keys()].filter((k) => k.startsWith('agy2:'));
  assert.equal(kept.length, 100);
  assert.equal(rows.has('agy2:n0') || rows.has('agy2:n1'), false);
  assert.ok(rows.has('agy2:last') && rows.has('agy2:n100') && rows.has('msg:c1'));
});
