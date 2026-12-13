import test from 'node:test';
import assert from 'node:assert/strict';
import { CONN_DEBUG_KEY, isConnDebugEnabled, classifyDockSseKind, createConnTracker } from './connDebug.js';

test('isConnDebugEnabled 默认关闭，仅 bridge.debug.conns==="1" 时开启', () => {
  const store = new Map();
  const fakeLs = { getItem: (k) => (store.has(k) ? store.get(k) : null) };
  assert.equal(isConnDebugEnabled(null), false);
  assert.equal(isConnDebugEnabled(fakeLs), false);
  store.set(CONN_DEBUG_KEY, '0');
  assert.equal(isConnDebugEnabled(fakeLs), false);
  store.set(CONN_DEBUG_KEY, 'true');
  assert.equal(isConnDebugEnabled(fakeLs), false);
  store.set(CONN_DEBUG_KEY, '1');
  assert.equal(isConnDebugEnabled(fakeLs), true);
  // getItem 抛错（隐私模式）时安静返回 false
  assert.equal(isConnDebugEnabled({ getItem() { throw new Error('denied'); } }), false);
});

test('classifyDockSseKind 准确区分终端流与浏览器流', () => {
  assert.equal(classifyDockSseKind('/api/claude/term/stream?ws=foo'), 'term');
  assert.equal(classifyDockSseKind('/api/devices/term/stream?id=dev1'), 'term');
  assert.equal(classifyDockSseKind('/api/claude/browser/stream?ws=foo&ack=1'), 'browser');
  assert.equal(classifyDockSseKind('/api/other/stream'), 'dock-sse');
});

test('createConnTracker：关闭调试时不打印日志但准确计数；开启后打印开关与耗时且 release 幂等', () => {
  let debugOn = false;
  let clock = 1000;
  const logs = [];
  const tr = createConnTracker({
    winId: 'page:claude#a1b2',
    isEnabled: () => debugOn,
    log: (line) => logs.push(line),
    now: () => clock,
  });

  const relBus = tr.open('bus', '/api/stream');
  assert.equal(logs.length, 0, '默认关闭不打日志');
  assert.deepEqual(tr.snapshot().byKind, { bus: 1 });
  assert.equal(tr.snapshot().total, 1);

  debugOn = true;
  clock = 1500;
  const relAtt = tr.open('attach', 'sess-1');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /\[conn:page:claude#a1b2\] \+open attach\(sess-1\) active=2 \{attach:1 bus:1\}/);

  clock = 2750;
  relAtt('done');
  relAtt('done-again'); // 幂等：重复释放不减成负、不重复打印
  assert.equal(logs.length, 2);
  assert.match(logs[1], /-close attach\(sess-1\) \[done\] dur=1250ms active=1 \{bus:1\}/);
  assert.equal(tr.snapshot().total, 1);
  assert.deepEqual(tr.snapshot().byKind, { bus: 1 });

  clock = 3000;
  relBus('stop');
  assert.equal(tr.snapshot().total, 0);
  assert.deepEqual(tr.snapshot().byKind, {});
  assert.match(logs[2], /-close bus\(\/api\/stream\) \[stop\] dur=2000ms active=0 \{none\}/);
});
