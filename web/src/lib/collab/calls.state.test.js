// node --test web/src/lib/collab/calls.state.test.js
// 调用台账的小 store（lib/collab/calls.svelte.js）：盯一条会话时取一次、总线 collab.call 逐条并进来（认方向、按时刻排）、
// 重连重取、接口 401 / 403 / 404 当没有、注销后先留着（不留孤儿键）、首取在路上时到的事件不丢、
// 协作功能没开时不打接口、换了人清掉上一个身份的数据、hub 冻结时不碰真的总线与接口。
// 做法同 pages.state.test.js：真的 hub 与真的模块编成客户端代码，总线与接口换成桩（web/scripts/collab-qa/harness.mjs）；假时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { T0, sid, overview, AGENTS } from '../../../scripts/collab-qa/make.mjs';

const P = sid('p1'), M = sid('m1'), N = sid('m2');
const call = (id, at, state, to = { agent: 'codex', sid: M }, o = {}) => ({
  id, at: T0 + at, kind: 'spawn', state, receipt: false, turns: 0, endedAt: state === 'done' ? T0 + at + 5000 : 0,
  from: { agent: 'claude', sid: P, title: '为主页添加协作通览', name: 'planner' }, to: { title: '审查总览接口契约', name: 'review', ...to },
  title: '审查总览接口契约', result: state === 'done' ? '契约 2 处需修改' : '', userTouched: false, ...o,
});
const gets = (h) => h.api.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/collab/calls')).map((c) => c.path);
/** 起 store。connect = 起完就连上（hello，collabV 4）；不连就是「协作功能还没开」的样子。 */
async function start(t, ledger = [], { connect = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const h = await loadHub({ pages: true, overview: overview({ agents: AGENTS }) });
  t.after(h.dispose);
  const db = { list: ledger };
  // 接口照服务端的规矩答：只给和这条会话有关的，标上方向，新的在前
  h.api.ctl.calls = (session, agent) => db.list.filter((c) => (c.from.sid === session && c.from.agent === agent) || (c.to.sid === session && c.to.agent === agent))
    .sort((a, b) => b.at - a.at).map((c) => ({ ...c, dir: c.from.sid === session && c.from.agent === agent ? 'out' : 'in' }));
  if (connect) { h.emit({ type: 'hello', collabV: 4 }); await h.settle(); }
  return { h, C: h.calls, db, tick: (ms) => t.mock.timers.tick(ms) };
}
const brief = (list) => list.map((c) => `${c.id.slice(-2)}:${c.dir}:${c.state}`);
/** 已经连着的时候再来一次 hello：hub 两次拉总览之间至少隔 1 秒。 */
async function reconnect(h, tick, v = 4) { h.emit(v ? { type: 'hello', collabV: v } : { type: 'hello' }); for (let i = 0; i < 4; i++) { tick(400); await h.settle(); } }
/** 把接口那一下拖住：每次调用台账的请求都先拿到「发起那一刻」的答复，等 release() 才交出去。 */
function holdCalls(h) {
  const waiting = [];
  const orig = h.api.api.get;
  h.api.api.get = async (path) => {
    const r = await orig(path);
    if (path.startsWith('/api/collab/calls')) await new Promise((res) => waiting.push(res));
    return r;
  };
  return { release: () => { for (const res of waiting.splice(0)) res(); }, restore: () => { h.api.api.get = orig; } };
}

test('开始盯才取一次；发出的与收到的各标方向，新的在前；同一条会话几处在盯只取一次', async (t) => {
  const { h, C } = await start(t, [call('call_00000001', 1000, 'done'), call('call_00000002', 2000, 'running', { agent: 'agy', sid: N })]);
  assert.deepEqual(C.callsOf('claude', P), []);
  assert.deepEqual(gets(h), []);
  const off1 = C.useCalls('claude', P), off2 = C.useCalls('claude', P);
  await h.settle();
  assert.equal(gets(h).length, 1);
  assert.match(gets(h)[0], /session=p1000000-.*agent=claude.*limit=200/);
  assert.deepEqual(brief(C.callsOf('claude', P)), ['02:out:running', '01:out:done']);
  // 成员那一侧看到的是发给它的
  C.useCalls('codex', M);
  await h.settle();
  assert.deepEqual(brief(C.callsOf('codex', M)), ['01:in:done']);
  assert.deepEqual(C.callsOf('agy', M), [], '会话 id 在各家不是一个命名空间');
  assert.deepEqual(C.callsOf('claude', ''), []);
  assert.equal(C.callsOf('codex', N), C.callsOf('claude', 'nope'), '没有的回同一个空数组（不制造多余的更新）');
  assert.equal(typeof C.useCalls('claude', '')(), 'undefined', '没有会话 id：什么都不做');
  off1(); off1(); off2();
});

test('总线 collab.call：新调用插进去、同一条原地换、方向照这条会话认；和它无关的不动', async (t) => {
  const { h, C } = await start(t, [call('call_00000001', 1000, 'running')]);
  C.useCalls('claude', P);
  C.useCalls('codex', M);
  await h.settle();
  const before = C.callsOf('codex', N);
  // 规划者又派了一条给 Antigravity（会话 id 还在分配）
  h.emit({ type: 'collab.call', call: call('call_00000003', 3000, 'starting', { agent: 'agy', sid: null }) });
  assert.deepEqual(brief(C.callsOf('claude', P)), ['03:out:starting', '01:out:running']);
  assert.deepEqual(brief(C.callsOf('codex', M)), ['01:in:running'], '不是发给它的');
  // 那条拿到了会话 id、随后做完；Codex 那条也做完
  h.emit({ type: 'collab.call', call: call('call_00000003', 3000, 'running', { agent: 'agy', sid: N }) });
  h.emit({ type: 'collab.call', call: call('call_00000001', 1000, 'done') });
  assert.deepEqual(brief(C.callsOf('claude', P)), ['03:out:running', '01:out:done']);
  assert.deepEqual([brief(C.callsOf('codex', M)), C.callsOf('codex', M)[0].result], [['01:in:done'], '契约 2 处需修改']);
  // 成员回头给规划者发了一条消息：对规划者是收到的
  h.emit({ type: 'collab.call', call: call('call_00000004', 2000, 'running', { agent: 'claude', sid: P }, { kind: 'message', from: { agent: 'codex', sid: M, title: '审查总览接口契约' } }) });
  assert.deepEqual(brief(C.callsOf('claude', P)), ['03:out:running', '04:in:running', '01:out:done'], '按发起的时刻排');
  assert.deepEqual(brief(C.callsOf('codex', M)), ['04:out:running', '01:in:done']);
  // 别的会话之间的调用、缺字段的事件：不动
  h.emit({ type: 'collab.call', call: call('call_00000009', 9000, 'running', { agent: 'agy', sid: sid('zz') }, { from: { agent: 'codex', sid: sid('yy') } }) });
  h.emit({ type: 'collab.call' });
  h.emit({ type: 'collab.call', call: {} });
  assert.equal(C.callsOf('claude', P).length, 3);
  assert.equal(C.callsOf('codex', N), before);
  assert.equal(gets(h).length, 2, '之后都跟总线，不再问接口');
});

test('首取还在路上时到的事件不丢：回来后补取一次', async (t) => {
  const { h, C, db, tick } = await start(t, [call('call_00000001', 1000, 'running')]);
  const gate = holdCalls(h);
  C.useCalls('claude', P);
  await h.settle();
  db.list = [call('call_00000001', 1000, 'done')];
  h.emit({ type: 'collab.call', call: call('call_00000001', 1000, 'done') });
  gate.release();
  await h.settle();
  assert.deepEqual(brief(C.callsOf('claude', P)), ['01:out:running'], '先落下的是发起那一刻的旧样子');
  tick(300); await h.settle();
  gate.release();
  await h.settle();
  assert.deepEqual(brief(C.callsOf('claude', P)), ['01:out:done']);
  assert.equal(gets(h).length, 2);
});

test('首取还在路上就不盯了：回来的数据不成孤儿——照样跟总线、再盯不重取、重连时清掉后重取', async (t) => {
  const { h, C, db, tick } = await start(t, [call('call_00000001', 1000, 'running')]);
  const gate = holdCalls(h);
  const off = C.useCalls('claude', P);
  await h.settle();
  off();                                             // 请求还没回来，页面已经换了会话
  gate.release();
  await h.settle();
  assert.deepEqual(brief(C.callsOf('claude', P)), ['01:out:running'], '答复照样落下（先留着）');
  // 留着的这一份照样跟总线
  h.emit({ type: 'collab.call', call: call('call_00000001', 1000, 'done') });
  assert.deepEqual(brief(C.callsOf('claude', P)), ['01:out:done']);
  // 再盯：有现成的，不重取
  const off2 = C.useCalls('claude', P);
  await h.settle();
  assert.equal(gets(h).length, 1);
  off2();
  // 重连：没人盯的清掉——之前的孤儿键这一步清不到，之后再挂载也不取，派出卡就停在旧状态
  db.list = [call('call_00000001', 1000, 'done'), call('call_00000005', 5000, 'running', { agent: 'agy', sid: N })];
  await reconnect(h, tick);
  assert.deepEqual(C.callsOf('claude', P), []);
  C.useCalls('claude', P);
  await h.settle();
  gate.release();
  await h.settle();
  assert.deepEqual([brief(C.callsOf('claude', P)), gets(h).length], [['05:out:running', '01:out:done'], 2]);
  gate.restore();
  // 留着的超过上限：丢最早的，一条不漏（state 里的键要么在盯、要么在「先留着」的名单里）
  for (let i = 0; i < 14; i++) { const o = C.useCalls('codex', sid('k' + i.toString(16))); await h.settle(); o(); }
  const kept = Array.from({ length: 14 }, (_, i) => C.callsOf('codex', sid('k' + i.toString(16))) !== C.callsOf('codex', 'none'));
  assert.deepEqual([kept.filter(Boolean).length, kept[0], kept[13]], [12, false, true]);
});

test('重连重取（有人盯的）；注销后数据先留着，再盯不重取；重连时没人盯的清掉', async (t) => {
  const { h, C, db, tick } = await start(t, [call('call_00000001', 1000, 'running')]);
  const off = C.useCalls('claude', P);
  const offM = C.useCalls('codex', M);
  await h.settle();
  assert.equal(gets(h).length, 2);
  offM();
  assert.deepEqual(brief(C.callsOf('codex', M)), ['01:in:running'], '注销后先留着');
  C.useCalls('codex', M)();
  await h.settle();
  assert.equal(gets(h).length, 2, '来回切会话不重取');
  // 留着的那份照样跟总线
  h.emit({ type: 'collab.call', call: call('call_00000001', 1000, 'done') });
  assert.deepEqual(brief(C.callsOf('codex', M)), ['01:in:done']);
  // 断线期间又多了一条；重连
  db.list = [call('call_00000001', 1000, 'done'), call('call_00000005', 5000, 'running', { agent: 'agy', sid: N })];
  h.emit({ type: 'hello', collabV: 4 });
  assert.deepEqual(C.callsOf('codex', M), [], '没人盯的：清掉');
  tick(200); await h.settle();
  assert.deepEqual(brief(C.callsOf('claude', P)), ['05:out:running', '01:out:done']);
  assert.equal(gets(h).length, 3);
  off();
});

test('接口回 403 / 404：当没有这套功能，不再问；下一次 hello 再试；500 不算', async (t) => {
  const { h, C, tick } = await start(t, [call('call_00000001', 1000, 'done')]);
  h.api.ctl.failCalls = 403;
  C.useCalls('claude', P);
  await h.settle();
  assert.deepEqual([C.callsOf('claude', P), gets(h).length], [[], 1]);
  C.useCalls('codex', M);
  h.emit({ type: 'collab.call', call: call('call_00000001', 1000, 'done') });
  h.emit({ type: 'collab.runs', rev: 5, runs: [], recent: [], wsInfo: [] });
  tick(5000); await h.settle();
  assert.equal(gets(h).length, 1, '别的会话也不去问，hub 重算视图也不引出重取');
  assert.deepEqual(C.callsOf('claude', P), []);
  h.api.ctl.failCalls = 0;
  h.emit({ type: 'hello', collabV: 4 });
  tick(200); await h.settle();
  assert.deepEqual([brief(C.callsOf('claude', P)), brief(C.callsOf('codex', M))], [['01:out:done'], ['01:in:done']]);
  // 500：这一次没拿到，不标成「没有」；不会跟着每次推送重试，等下一次重连
  h.api.ctl.failCalls = 500;
  C.useCalls('agy', N);
  await h.settle();
  const n = gets(h).length;
  h.emit({ type: 'collab.runs', rev: 6, runs: [], recent: [], wsInfo: [] });
  tick(5000); await h.settle();
  assert.deepEqual([C.callsOf('agy', N), gets(h).length], [[], n]);
  h.api.ctl.failCalls = 0;
  h.emit({ type: 'hello', collabV: 4 });
  tick(200); await h.settle();
  assert.equal(gets(h).filter((p) => /session=m2000000-/.test(p)).length, 2, '重连时照样重取');
});

test('协作功能没开（还没连上、老服务端）时不打接口：先记着，hub 有了数据再取；老服务端的 hello 不引出 404', async (t) => {
  const { h, C, tick } = await start(t, [call('call_00000001', 1000, 'done')], { connect: false });
  C.useCalls('claude', P);
  tick(5000); await h.settle();
  assert.deepEqual([gets(h), C.callsOf('claude', P)], [[], []], '还没连上：不取');
  // 老服务端（hello 不带 collabV）：每次 hello 都不该对在盯的会话打接口
  h.emit({ type: 'hello' });
  h.emit({ type: 'hello', collabV: 2 });
  tick(5000); await h.settle();
  assert.deepEqual(gets(h), []);
  // 连上了新服务端：补上
  h.emit({ type: 'hello', collabV: 4 });
  for (let i = 0; i < 3; i++) { tick(400); await h.settle(); }
  assert.deepEqual([gets(h).length, brief(C.callsOf('claude', P))], [1, ['01:out:done']]);
  // 之后服务端换成老版本：数据清掉，不再问
  h.emit({ type: 'hello' });
  tick(5000); await h.settle();
  assert.deepEqual([gets(h).length, C.callsOf('claude', P)], [1, []]);
  // 这期间新盯的会话同样只记着
  C.useCalls('codex', M);
  tick(5000); await h.settle();
  assert.equal(gets(h).length, 1);
  // 又换回新服务端：在盯的两条都取
  await reconnect(h, tick);
  assert.deepEqual([gets(h).length, brief(C.callsOf('claude', P)), brief(C.callsOf('codex', M))], [3, ['01:out:done'], ['01:in:done']]);
});

test('换了人：上一个人的台账清掉，在路上的答复不落进来；在盯的会话按新身份重取', async (t) => {
  const { h, C, db, tick } = await start(t, [call('call_00000001', 1000, 'done')]);
  C.useCalls('claude', P);
  const offM = C.useCalls('codex', M);
  await h.settle();
  offM();                                            // 留着的一份（没人盯）
  assert.deepEqual([brief(C.callsOf('claude', P)), brief(C.callsOf('codex', M))], [['01:out:done'], ['01:in:done']]);
  // 再起一个请求挂在路上，然后换人（退出登录、切账号——总线不一定重连，没有新的 hello）
  const gate = holdCalls(h);
  C.useCalls('agy', N);
  await h.settle();
  db.list = [];                                      // 新身份名下什么都没有
  h.state.me.user = 'someone-else';
  await h.settle();
  assert.deepEqual([C.callsOf('claude', P), C.callsOf('codex', M)], [[], []], '上一个人的不留，没人盯的那份也清');
  gate.release();
  await h.settle();
  assert.deepEqual(C.callsOf('agy', N), [], '上一个人在路上的答复回来了也不作数');
  // hub 按新身份重拉总览之后，在盯的两条按新身份重取
  for (let i = 0; i < 4; i++) { tick(400); await h.settle(); gate.release(); await h.settle(); }
  const after = gets(h);
  assert.equal(after.filter((p) => /session=p1000000-/.test(p)).length, 2);
  assert.equal(after.filter((p) => /session=m2000000-/.test(p)).length, 2);
  assert.equal(after.filter((p) => /session=m1000000-/.test(p)).length, 1, '没人盯的不重取');
  assert.deepEqual([C.callsOf('claude', P), C.callsOf('agy', N)], [[], []]);
  gate.restore();
});

test('hub 被调试口冻结时：不取真的接口、不听真的总线；解冻后补上', async (t) => {
  const { h, C, tick } = await start(t, [call('call_00000001', 1000, 'done')]);
  const dbg = h.m.collabDebugApi();
  dbg.freeze(true);
  C.useCalls('claude', P);
  h.emit({ type: 'collab.call', call: call('call_00000002', 2000, 'running', { agent: 'agy', sid: N }) });
  h.emit({ type: 'hello', collabV: 4 });
  tick(5000); await h.settle();
  assert.deepEqual([gets(h), C.callsOf('claude', P)], [[], []]);
  dbg.freeze(false);
  await reconnect(h, tick);
  assert.deepEqual([gets(h).length, brief(C.callsOf('claude', P))], [1, ['01:out:done']]);
});
