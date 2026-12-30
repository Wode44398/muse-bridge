// 别的设备在跑、这台设备掉队的几种情形：都要自己追上，不能停在上一轮的「已完成」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './test-rig.mjs';

const { codex, threadOf, leadOf } = await load('codex/store/state.svelte.js');
const { openThread, refreshSessions } = await load('codex/store/sessions.svelte.js');
const { send, stop, resumeAll, watchBus, isRunning } = await load('codex/store/run.svelte.js');
const { codexApi } = await load('codex/api.js');
const sse = await load('sse.js');
const bus = await load('bus.js');

// 服务端此刻的样子：在跑的轮、各线程的历史（新的在前，同接口）、会话列表里记的最后一轮
const server = { runs: [], turns: {}, latest: {} };
const past = (id, { status = 'completed', text = '问 ' + id, at } = {}) => ({ id, status, ...(at ? { startedAt: at / 1000 } : {}), items: [{ type: 'userMessage', id: 'u' + id, content: [{ type: 'text', text }] }, { type: 'agentMessage', id: 'a' + id, text: '答 ' + id }] });
codexApi.active = async () => ({ runs: server.runs.map((r) => ({ ...r })) });
codexApi.session = async () => ({ last: null, messages: [] });
codexApi.turns = async (id) => ({ turns: [...(server.turns[id] || [])].reverse() });
codexApi.projects = async () => ({ projects: [] });
codexApi.sessions = async () => ({ sessions: Object.keys(server.turns).map((id) => ({ id, title: id, latest: server.latest[id] ? { turnId: server.latest[id] } : undefined })) });
codexApi.queue = async () => ({ queue: [] });
sse.live.runs = () => server.runs.map((r) => r.sessionId);

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 5000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await wait(10); return ok(); };
const last = (id) => threadOf(id).turns.at(-1);
const page = (hidden) => { globalThis.document = { hidden, visibilityState: hidden ? 'hidden' : 'visible', hasFocus: () => !hidden, addEventListener() {}, removeEventListener() {} }; };
const run = (sessionId, turnId, startedAt = Date.now()) => ({ sessionId, turnId, userText: '新的一句', startedAt });

codex.booted = true;
// node 里没有画面帧；要看「帧不来」的用例自己换掉
const frames = (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.requestAnimationFrame = frames;
let held = null;
const freeze = (t) => {
  globalThis.requestAnimationFrame = (fn) => { held = fn; return 1; };
  t.after(() => { delete globalThis.document; globalThis.requestAnimationFrame = frames; if (held) frames(held); held = null; });
};
watchBus();
// 打开一条已经跑完一轮的线程
async function opened(id) {
  server.turns[id] = [past(id + '-1')]; server.latest[id] = id + '-1';
  await openThread(id);
  assert.equal(last(id).status, 'done');
}
const following = (id) => isRunning(threadOf(id)) && last(id).live;

test('窗口不可见时画面帧不来：上一轮照样收口，手机接着发的那一轮接得上', async (t) => {
  freeze(t);
  page(true);
  await opened('H');
  server.runs = [run('H', 'H-2')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  await wait();
  assert.ok(following('H'));
  const stream = sse.stream;
  stream.onEvent({ type: 'turn', turnId: 'H-2' });
  stream.onEvent({ type: 'text', text: '跑完了' });
  server.runs = [];
  stream.onEvent({ type: 'done', result: '跑完了' });
  stream.onClose();
  assert.ok(!isRunning(threadOf('H')), '不等画面帧');
  assert.equal(last('H').status, 'done');
  server.runs = [run('H', 'H-3')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  await wait();
  assert.ok(following('H'));
  server.runs = [];
});

test('页面看得见、画面帧却一直不来（窗口最小化）：过一会儿自己收口', async (t) => {
  freeze(t);
  page(false);
  await opened('M');
  server.runs = [run('M', 'M-2')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  await wait();
  sse.stream.onEvent({ type: 'turn', turnId: 'M-2' });
  // 收口之前手机已经开了下一轮：总线那一下没接，收口后要自己去对
  sse.stream.onEvent({ type: 'done', result: '好' });
  server.runs = [run('M', 'M-3')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  assert.ok(await until(() => following('M') && threadOf('M').turns.length === 3));
  server.runs = [];
});

test('断线期间开跑的轮：总线重连后接上，侧栏也不再停在旧状态', async () => {
  await opened('B');
  codex.liveRuns = { ...codex.liveRuns, gone: { startedAt: 1, userText: '' } };
  server.runs = [run('B', 'B-2')];
  bus.emit({ type: 'hello', runs: [] });
  assert.ok(await until(() => following('B')));
  assert.equal(leadOf('gone'), '', '已经不在跑的不再亮着');
  server.runs = [];
});

test('断线期间跑完的轮：正开着的线程补上，没开着的下次打开重读', async () => {
  await opened('P');
  await opened('Q');
  server.turns.P.push(past('P-2')); server.latest.P = 'P-2';
  server.turns.Q.push(past('Q-2')); server.latest.Q = 'Q-2';
  bus.emit({ type: 'hello', runs: [] });
  assert.ok(await until(() => last('Q').id === 'Q-2'));
  assert.equal(last('P').id, 'P-1');
  await openThread('P');
  assert.equal(last('P').id, 'P-2');
});

test('历史里就是没有列表记的那一轮：只补读一次，不来回读', async () => {
  await opened('N');
  server.latest.N = 'N-missing';
  let reads = 0;
  const turns = codexApi.turns;
  codexApi.turns = (id) => { reads++; return turns(id); };
  await refreshSessions(); await wait();
  await refreshSessions(); await wait();
  codexApi.turns = turns;
  assert.equal(reads, 1);
});

test('点开缓存过的线程：它正在跑就接上', async () => {
  await opened('C');
  await opened('D');
  server.runs = [run('C', 'C-2')];
  await openThread('C');
  assert.ok(await until(() => following('C')));
  server.runs = [];
});

test('对账那一下没连上：自己再试', async () => {
  await opened('R');
  server.runs = [run('R', 'R-2')];
  const active = codexApi.active;
  let n = 0;
  codexApi.active = async () => { if (!n++) throw new Error('offline'); return active(); };
  await resumeAll();
  assert.ok(await until(() => following('R')));
  codexApi.active = active;
  server.runs = [];
});

test('连接断了、按停止收口的那一轮其实还在跑：接回来，不留两份', async () => {
  await opened('L');
  server.runs = [run('L', 'L-2')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  await wait();
  sse.stream.onEvent({ type: 'turn', turnId: 'L-2' });
  const first = sse.stream;
  first.onClose();
  assert.ok(await until(() => sse.stream !== first && following('L')));
  sse.stream.onEvent({ type: 'attach', startedAt: server.runs[0].startedAt });
  sse.stream.onEvent({ type: 'turn', turnId: 'L-2' });
  assert.deepEqual(threadOf('L').turns.map((x) => x.id), ['L-1', 'L-2']);
  server.runs = [];
});

test('还没拿到轮的编号就停了：服务端收尾那一会儿不把它又接回来', async () => {
  await opened('T');
  assert.equal(send('停'), true);
  sse.stream.onEvent({ type: 'session', sessionId: 'T' });
  server.runs = [run('T', 'T-2')];
  const mine = sse.stream;
  codexApi.stop = async () => ({});
  await stop(threadOf('T'));
  assert.ok(await until(() => !isRunning(threadOf('T'))));
  await wait(700);
  assert.equal(sse.stream, mine);
  assert.equal(threadOf('T').turns.length, 2);
  server.runs = [];
});

test('自己刚看完的那一轮，服务端还没来得及摘掉：不再接一遍', async () => {
  await opened('S');
  assert.equal(send('你好'), true);
  sse.stream.onEvent({ type: 'session', sessionId: 'S' });
  sse.stream.onEvent({ type: 'turn', turnId: 'S-2' });
  server.runs = [run('S', 'S-2')];
  const mine = sse.stream;
  mine.onEvent({ type: 'done', result: '你好' });
  assert.ok(await until(() => !isRunning(threadOf('S'))));
  await wait(700);
  assert.equal(sse.stream, mine);
  assert.equal(threadOf('S').turns.length, 2);
  server.runs = [];
});

test('没发出去的话留着：别的设备那轮跑完触发重读，也不抹掉；被拒之后马上接上正在跑的那一轮', async () => {
  await opened('U');
  assert.equal(send('我的话'), true);
  sse.stream.onError(Object.assign(new Error('已有任务'), { status: 409 }));
  assert.ok(await until(() => !isRunning(threadOf('U'))));
  server.runs = [run('U', 'U-2')];
  bus.emit({ type: 'hello', runs: [] });
  assert.ok(await until(() => following('U'), 1000), '不用等宽限');
  sse.stream.onEvent({ type: 'interrupted' });
  server.runs = [];
  assert.ok(await until(() => !isRunning(threadOf('U'))));
  server.turns.U.push(past('U-2'), past('U-3')); server.latest.U = 'U-3';
  await refreshSessions();
  assert.ok(await until(() => threadOf('U').turns.some((x) => x.id === 'U-3')));
  const mine = threadOf('U').turns.filter((x) => x.user.text === '我的话');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].status, 'error');
});

test('漏了一整轮、后一轮已经在跑：漏的补在前面，在跑的不受影响', async (t) => {
  await opened('V');
  const { session, turns } = codexApi;
  t.after(() => { Object.assign(codexApi, { session, turns }); server.runs = []; });
  codexApi.session = async (id) => { await wait(50); return session(id); };
  codexApi.turns = async (id) => { await wait(50); return turns(id); };
  for (const order of ['先接上', '同时']) {
    const n = order === '同时' ? 5 : 2, id = (k) => 'V-' + (n + k);
    server.turns.V.push(past(id(0))); server.latest.V = id(0);
    server.runs = [run('V', id(1))];
    if (order === '先接上') { bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] }); await wait(); }
    bus.emit({ type: 'hello', runs: [] });
    assert.ok(await until(() => following('V')));
    sse.stream.onEvent({ type: 'turn', turnId: id(1) });
    assert.ok(await until(() => threadOf('V').turns.some((x) => x.id === id(0))), order);
    assert.deepEqual(threadOf('V').turns.slice(-2).map((x) => [x.id, x.live]), [[id(0), false], [id(1), true]]);
    server.turns.V.push(past(id(1))); server.latest.V = id(1); server.runs = [];
    sse.stream.onEvent({ type: 'done', result: '好' });
    assert.ok(await until(() => !isRunning(threadOf('V'))));
    await wait(150);
  }
});

test('连不上超时才收口的轮接回来：话只有一份，附件还在', async () => {
  const timeout = () => Object.assign(new Error('连接超时'), { code: 'RECONNECT_TIMEOUT' });
  const file = { path: '/a.png', name: 'a.png', kind: 'image' };
  for (const known of [false, true]) {
    const id = known ? 'W1' : 'W0';
    await opened(id);
    assert.equal(send('看图', { attachments: [file] }), true);
    if (known) sse.stream.onEvent({ type: 'turn', turnId: id + '-2' });
    server.runs = [{ ...run(id, id + '-2'), userText: '看图' }];
    const first = sse.stream;
    first.onError(timeout());
    assert.ok(await until(() => sse.stream !== first && following(id)));
    sse.stream.onEvent({ type: 'attach', userText: '看图', startedAt: Date.now() });
    sse.stream.onEvent({ type: 'turn', turnId: id + '-2' });
    assert.deepEqual(threadOf(id).turns.map((x) => x.id), [id + '-1', id + '-2']);
    assert.equal(last(id).user.attachments.length, 1);
    assert.equal(last(id).error, null);
    server.runs = [];
  }
});

test('停止没送到：那一轮其实还在跑，接回来', async () => {
  await opened('Z');
  server.runs = [run('Z', 'Z-2')];
  bus.emit({ type: 'codex.run', live: true, source: 'chat', ...server.runs[0] });
  await wait();
  sse.stream.onEvent({ type: 'turn', turnId: 'Z-2' });
  const first = sse.stream;
  codexApi.stop = async () => { throw new Error('offline'); };
  await stop(threadOf('Z'));
  assert.ok(await until(() => sse.stream !== first && following('Z')));
  server.runs = [];
});

test('没发出去的话按时间留在原位；重试成功了、侧车里已经有的不再留一份', async (t) => {
  const fail = async (id, text) => {
    send(text);
    sse.stream.onError(Object.assign(new Error('已有任务'), { status: 409 }));
    assert.ok(await until(() => !isRunning(threadOf(id))));
  };
  const texts = (id) => threadOf(id).turns.map((x) => x.user.text);
  const add = async (id, ...list) => { server.turns[id].push(...list); server.latest[id] = list.at(-1).id; await refreshSessions(); await until(() => last(id).id === list.at(-1).id); };
  const now = Date.now();
  await opened('O');
  await fail('O', '留着');
  await add('O', past('O-2', { at: now + 60_000 }));
  assert.deepEqual(texts('O'), ['问 O-1', '留着', '问 O-2']);
  await opened('O2');
  await fail('O2', '再来');
  await add('O2', past('O2-2', { at: now + 60_000, text: '再来' }), past('O2-3', { at: now + 90_000 }));
  assert.deepEqual(texts('O2'), ['问 O2-1', '再来', '问 O2-3']);
  assert.equal(threadOf('O2').turns[1].status, 'done');

  // 历史接口没读到，退回侧车：已有的工作记录留着，漏的那轮照样补上
  const { session, turns } = codexApi;
  t.after(() => Object.assign(codexApi, { session, turns }));
  await opened('O3');
  threadOf('O3').turns[0].rows.push({ kind: 'cmd', id: 'c', status: 'ok' });
  await fail('O3', '首句');
  const say = (turnId, text) => [{ role: 'user', text }, { role: 'assistant', text: '答', record: { turnId } }];
  codexApi.turns = async () => { throw new Error('x'); };
  codexApi.session = async () => ({ last: null, messages: [...say('O3-1', '问 O3-1'), ...say('', '首句'), ...say('O3-2', '问 O3-2')] });
  server.latest.O3 = 'O3-2';
  await refreshSessions();
  assert.ok(await until(() => last('O3').id === 'O3-2'));
  assert.deepEqual(texts('O3'), ['问 O3-1', '首句', '问 O3-2']);
  assert.equal(threadOf('O3').turns[0].rows.length, 1);
});
