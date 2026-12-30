import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import {
  AppServerClient, CLIENT_CAPABILITIES, backoffDelay, defaultServerResponse, isMethodNotFound,
} from './client.mjs';
import { getAppServer, listAppServers, removeAppServer } from './instances.mjs';
import { forgetResolvedCodex } from './binary.mjs';

const FAKE = fileURLToPath(new URL('../testing/fake-app-server.mjs', import.meta.url));

// 用一个转发到假 app-server 的启动脚本冒充 codex 程序：CODEX_BIN 存在就优先用它。
function fakeCodex() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-client-test-'));
  let bin;
  if (process.platform === 'win32') {
    bin = path.join(dir, 'codex.cmd');
    writeFileSync(bin, `@"${process.execPath}" "${FAKE}" %*\r\n`);
  } else {
    bin = path.join(dir, 'codex');
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
    chmodSync(bin, 0o755);
  }
  const previous = process.env.CODEX_BIN;
  process.env.CODEX_BIN = bin;
  forgetResolvedCodex();
  const log = path.join(dir, 'messages.log');
  return {
    dir,
    log,
    messages: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
    cleanup() {
      if (previous == null) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = previous;
      forgetResolvedCodex();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitFor(check, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

test('安全默认：每类服务端请求的回复形状', () => {
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(defaultServerResponse('item/commandExecution/requestApproval'), { result: { decision: 'decline' } });
  assert.deepEqual(defaultServerResponse('item/fileChange/requestApproval'), { result: { decision: 'decline' } });
  assert.deepEqual(defaultServerResponse('item/permissions/requestApproval'), { result: { permissions: {}, scope: 'turn' } });
  assert.deepEqual(defaultServerResponse('item/tool/requestUserInput'), { result: { answers: {} } });
  assert.deepEqual(defaultServerResponse('mcpServer/elicitation/request'), { result: { action: 'decline' } });
  assert.deepEqual(defaultServerResponse('item/tool/call'), {
    result: { contentItems: [{ type: 'inputText', text: 'not supported' }], success: false },
  });
  const time = defaultServerResponse('currentTime/read').result.currentTimeAt;
  assert.ok(Number.isInteger(time) && Math.abs(time - now) <= 2);
  for (const v1 of ['applyPatchApproval', 'execCommandApproval']) {
    assert.ok(defaultServerResponse(v1).result.decision.denied.rejection);
  }
  for (const method of ['account/chatgptAuthTokens/refresh', 'attestation/generate', 'something/unknown']) {
    const out = defaultServerResponse(method);
    assert.equal(out.result, undefined);
    assert.ok(Number.isInteger(out.error.code) && out.error.message);
  }
  assert.equal(defaultServerResponse('something/unknown').error.code, -32601);
});

function wired(client) {
  const writes = [];
  client.proc = { pid: 1, stdin: { writable: true, write: (line) => writes.push(JSON.parse(line)), end() {} }, kill() {} };
  return writes;
}

test('服务端请求分发：线程处理器 > 进程处理器 > 安全默认；不返回回复或抛错就往下落；每个 id 只回一次', async () => {
  const seen = [];
  const client = new AppServerClient({ onServerRequest: (req) => { seen.push(['process', req.method]); return req.method === 'currentTime/read' ? undefined : { result: { from: 'process' } }; } });
  const writes = wired(client);
  try {
    const release = client.setThreadRequestHandler('t1', (req) => {
      seen.push(['thread', req.method]);
      if (req.params.boom) throw new Error('x');
      return Promise.resolve({ result: { from: 'thread', id: req.id } });
    });
    client._handleLine(JSON.stringify({ id: 0, method: 'item/tool/requestUserInput', params: { threadId: 't1' } }));
    client._handleLine(JSON.stringify({ id: 1, method: 'item/tool/requestUserInput', params: { threadId: 't1', boom: true } }));
    client._handleLine(JSON.stringify({ id: 2, method: 'item/tool/requestUserInput', params: { threadId: 't2' } }));
    client._handleLine(JSON.stringify({ id: 3, method: 'currentTime/read', params: {} }));
    await new Promise((r) => setImmediate(r));
    const byId = Object.fromEntries(writes.map((w) => [w.id, w]));
    assert.deepEqual(byId[0], { id: 0, result: { from: 'thread', id: 0 } });
    assert.deepEqual(byId[1], { id: 1, result: { from: 'process' } });
    assert.deepEqual(byId[2], { id: 2, result: { from: 'process' } });
    assert.ok(Number.isInteger(byId[3].result.currentTimeAt));
    assert.equal(writes.length, 4);
    assert.equal(client.serverRequests.size, 0);

    // 注销后同线程落到进程处理器；别人的注销函数不会误删新处理器
    release();
    assert.equal(client.threadRequestHandlerCount('t1'), 0);
    const other = () => ({ result: { from: 'other' } });
    client.setThreadRequestHandler('t1', other);
    release();
    assert.equal(client.threadRequestHandlerCount('t1'), 1);
    client.clearThreadRequestHandler('t1', other);
    assert.equal(client.threadRequestHandlerCount('t1'), 0);

    // 错误回复照原样带码
    client.setThreadRequestHandler('t3', () => ({ error: { code: -32001, message: 'nope' } }));
    client._handleLine(JSON.stringify({ id: 9, method: 'item/fileChange/requestApproval', params: { threadId: 't3' } }));
    assert.deepEqual(writes.at(-1), { id: 9, error: { code: -32001, message: 'nope' } });
    assert.deepEqual(seen.slice(0, 2), [['thread', 'item/tool/requestUserInput'], ['thread', 'item/tool/requestUserInput']]);
  } finally { client.proc = null; }
});

test('同一线程挂多个处理器：后挂的先问，不接手再问先挂的；摘掉后挂的，先挂的照旧生效', async () => {
  const client = new AppServerClient();
  const writes = wired(client);
  try {
    const outer = client.setThreadRequestHandler('t', (req) => (req.method === 'item/fileChange/requestApproval' ? { result: { from: 'outer' } } : undefined));
    const inner = client.setThreadRequestHandler('t', (req) => (req.method === 'item/tool/requestUserInput' ? { result: { from: 'inner' } } : undefined));
    client._handleLine(JSON.stringify({ id: 0, method: 'item/tool/requestUserInput', params: { threadId: 't' } }));
    client._handleLine(JSON.stringify({ id: 1, method: 'item/fileChange/requestApproval', params: { threadId: 't' } }));
    inner();
    client._handleLine(JSON.stringify({ id: 2, method: 'item/fileChange/requestApproval', params: { threadId: 't' } }));
    client._handleLine(JSON.stringify({ id: 3, method: 'item/tool/requestUserInput', params: { threadId: 't' } }));
    outer();
    client._handleLine(JSON.stringify({ id: 4, method: 'item/fileChange/requestApproval', params: { threadId: 't' } }));
    await new Promise((r) => setImmediate(r));
    const byId = Object.fromEntries(writes.map((w) => [w.id, w]));
    assert.deepEqual(byId[0].result, { from: 'inner' });
    assert.deepEqual(byId[1].result, { from: 'outer' });
    assert.deepEqual(byId[2].result, { from: 'outer' });
    assert.deepEqual(byId[3].result, { answers: {} });
    assert.deepEqual(byId[4].result, { decision: 'decline' });
    assert.equal(client.threadRequestHandlerCount('t'), 0);
  } finally { client.proc = null; }
});

test('处理器返回裸结果（不是 {result}/{error}）：落到安全默认并告警，不会被当成同意', async (t) => {
  const warns = [];
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  const client = new AppServerClient();
  const writes = wired(client);
  try {
    client.setThreadRequestHandler('t', () => ({ decision: 'accept' }));
    client.setThreadRequestHandler('t2', async () => ({ decision: 'accept' }));
    client._handleLine(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 't' } }));
    client._handleLine(JSON.stringify({ id: 1, method: 'item/fileChange/requestApproval', params: { threadId: 't2' } }));
    await new Promise((r) => setImmediate(r));
    const byId = Object.fromEntries(writes.map((w) => [w.id, w]));
    assert.deepEqual(byId[0].result, { decision: 'decline' });
    assert.deepEqual(byId[1].result, { decision: 'decline' });
    assert.ok(warns.some((w) => w.includes('item/commandExecution/requestApproval')));
    assert.ok(warns.some((w) => w.includes('item/fileChange/requestApproval')));
  } finally { client.proc = null; }
});

test('连续失败才进 error：跑稳之后清零，零散的旧失败不和新失败凑数', async () => {
  const client = new AppServerClient({ stableAfterMs: 0 });
  // 模拟一次跑稳的进程：ready 之后退出（计划内或意外都一样）
  const runOnce = (expected) => {
    const proc = { pid: 9 };
    client.proc = proc;
    client.ready = true;
    client.readyAt = Date.now() - 1;
    if (expected) client.expectedExit = proc;
    client._handleExit(proc, 'bye');
  };
  client.failures = 4;
  client.lastError = { message: 'old' };
  client.nextStartAt = Date.now() + 8000;
  runOnce(true); // 计划内停止，之前已跑稳
  assert.equal(client.failures, 0);
  assert.equal(client.lastError, null);
  client.failures = 4;
  runOnce(false); // 跑稳后意外退出：也清零，不记失败
  assert.equal(client.failures, 0);

  // 起来很快就退出才记失败
  const quick = new AppServerClient({ stableAfterMs: 60_000 });
  quick.failures = 2;
  const proc = { pid: 10 };
  quick.proc = proc; quick.ready = true; quick.readyAt = Date.now();
  quick._handleExit(proc, 'crash');
  assert.equal(quick.failures, 3);
  assert.equal(quick.status().state, 'backoff');
  // 计划内停止、没跑稳：不清零也不加
  const proc2 = { pid: 11 };
  quick.proc = proc2; quick.ready = true; quick.readyAt = Date.now(); quick.expectedExit = proc2;
  quick._handleExit(proc2, 'stop');
  assert.equal(quick.failures, 3);
});

test('服务端请求：进程换了之后迟到的回复丢弃，不写给新连接', async () => {
  let resolveLate;
  const client = new AppServerClient();
  const first = wired(client);
  client.setThreadRequestHandler('t', () => new Promise((r) => { resolveLate = r; }));
  client._handleLine(JSON.stringify({ id: 0, method: 'item/tool/requestUserInput', params: { threadId: 't' } }));
  const second = wired(client); // 新进程，同样从 0 数
  resolveLate({ result: { answers: {} } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(first, []);
  assert.deepEqual(second, []);
  client.proc = null;
});

test('请求被拒时错误带 code / method；-32601 可识别', async () => {
  const client = new AppServerClient();
  const writes = wired(client);
  try {
    const p = client._requestRaw('thread/queue/list', {});
    client._handleLine(JSON.stringify({ id: writes[0].id, error: { code: -32601, message: 'unknown method', data: { a: 1 } } }));
    const error = await p.catch((e) => e);
    assert.equal(error.message, 'unknown method');
    assert.equal(error.code, -32601);
    assert.deepEqual(error.data, { a: 1 });
    assert.equal(error.method, 'thread/queue/list');
    assert.equal(isMethodNotFound(error), true);
    assert.equal(isMethodNotFound(new Error('x')), false);
  } finally { client.proc = null; }
});

test('通知分发：带 threadId 进线程订阅，account/* 记进账号状态并给进程级订阅，未订阅的静默', () => {
  const procSeen = [];
  const client = new AppServerClient({ onNotification: (m) => procSeen.push(m) });
  const threadSeen = [];
  const off = client.subscribeThread('t1', (m, p) => threadSeen.push([m, p.threadId]));
  client._handleNotification('item/started', { threadId: 't1', item: {} });
  client._handleNotification('item/started', { threadId: 't2', item: {} });
  client._handleNotification('account/rateLimits/updated', { rateLimits: { x: 1 } });
  client._handleNotification('mcpServer/startupStatus/updated', {});
  off();
  client._handleNotification('item/completed', { threadId: 't1', item: {} });
  assert.deepEqual(threadSeen, [['item/started', 't1']]);
  assert.deepEqual(procSeen, ['account/rateLimits/updated', 'mcpServer/startupStatus/updated']);
  assert.deepEqual(client.accountEvents.get('account/rateLimits/updated').params, { rateLimits: { x: 1 } });
});

test('崩溃退避：1s→2s→4s… 封顶 60s；连续 5 次失败标 error，带 stderr 尾巴与时间；剩余退避长就直接报错', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(backoffDelay), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  const client = new AppServerClient({ id: 'acc-1', label: '测试号' });
  let calls = 0;
  client._spawnAndInitialize = async () => {
    calls++;
    client.stderrTail = ['fatal: bad config\n'];
    throw new Error('Codex App Server 初始化失败：boom');
  };
  for (let i = 1; i <= 5; i++) {
    client.nextStartAt = 0; // 跳过真实等待
    await assert.rejects(client.ensureStarted(), /boom/);
    assert.equal(client.failures, i);
  }
  const s = client.status();
  assert.equal(s.state, 'error');
  assert.equal(s.id, 'acc-1');
  assert.equal(s.label, '测试号');
  assert.equal(s.failures, 5);
  assert.match(s.lastError.message, /boom/);
  assert.match(s.lastError.stderr, /bad config/);
  assert.ok(!Number.isNaN(Date.parse(s.lastError.at)));
  assert.ok(s.nextStartAt > Date.now() + 10_000);
  // 退避还剩很久：不起进程，带码报错
  const error = await client.ensureStarted().catch((e) => e);
  assert.equal(error.code, 'CODEX_BACKOFF');
  assert.equal(calls, 5);
  client.resetBackoff();
  assert.equal(client.status().state, 'stopped');
});

test('退避剩余时间短：请求等到点再起，而不是立刻失败', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new AppServerClient();
  let started = false;
  client._spawnAndInitialize = async () => { started = true; client.proc = { pid: 7 }; client.ready = true; };
  client.failures = 1;
  client.nextStartAt = Date.now() + 1000;
  const p = client.ensureStarted();
  await Promise.resolve();
  assert.equal(started, false);
  t.mock.timers.tick(1000);
  await p;
  assert.equal(started, true);
  client.proc = null;
});

test('优雅停止：有轮在跑就拒绝', async () => {
  const client = new AppServerClient();
  client.proc = { pid: 1, stdin: { writable: true, write() {}, end() {} }, kill() {} };
  client.turns.set('t', { finish() {} });
  assert.equal(await client.stop({ graceful: true }), false);
  assert.ok(client.proc);
  client.turns.clear();
  client.proc = null;
  assert.equal(await client.stop(), true); // 没在跑也算停好了
});

test('真进程：握手带 experimentalApi 与退订列表、CODEX_HOME 自动建目录；-32601；服务端请求往返；崩溃后下一次请求自动重启；优雅停止', { timeout: 60_000 }, async () => {
  const fake = fakeCodex();
  const home = path.join(fake.dir, 'home', 'nested');
  // 稳定阈值放宽：全量并行跑时机器忙，从启动到下面「崩溃」那一步可能超过默认的 10 秒，进程会被当成跑稳了、失败不计数
  const client = new AppServerClient({ id: 'it', home, env: { FAKE_LOG: fake.log }, stableAfterMs: 120_000 });
  const pids = [];
  try {
    await client.ensureStarted();
    assert.equal(client.status().state, 'ready');
    assert.ok(existsSync(home), 'CODEX_HOME 目录应先建好');
    const init = fake.messages().find((m) => m.method === 'initialize');
    assert.deepEqual(init.params.clientInfo, { name: 'claude_bridge', title: 'Bridge', version: '1.0.0' });
    assert.deepEqual(init.params.capabilities, {
      experimentalApi: true,
      optOutNotificationMethods: ['turn/moderationMetadata', 'app/list/updated', 'remoteControl/status/changed'],
    });
    assert.equal(Object.hasOwn(init.params.capabilities, 'requestAttestation'), false);
    assert.deepEqual(CLIENT_CAPABILITIES, init.params.capabilities);
    assert.ok(fake.messages().some((m) => m.method === 'initialized'));

    const pid1 = (await client.request('test/pid', {})).pid;
    pids.push(pid1, client.proc.pid);
    const missing = await client.request('test/missing', {}).catch((e) => e);
    assert.equal(isMethodNotFound(missing), true);

    // 没有处理器：提问类回空答
    const empty = await client.request('test/serverRequest', { method: 'item/tool/requestUserInput', params: { threadId: 'th', questions: [] } });
    assert.deepEqual(empty.reply, { id: 0, result: { answers: {} } });
    const release = client.setThreadRequestHandler('th', async () => ({ result: { answers: { q1: { answers: ['好'] } } } }));
    const answered = await client.request('test/serverRequest', { method: 'item/tool/requestUserInput', params: { threadId: 'th' } });
    assert.deepEqual(answered.reply.result, { answers: { q1: { answers: ['好'] } } });
    release();
    const unknown = await client.request('test/serverRequest', { method: 'attestation/generate', params: {} });
    assert.ok(unknown.reply.error);

    // 崩溃：挂起请求被拒；下一次请求自动重启（没跑稳就退出，记一次失败、退避 1 秒）
    await assert.rejects(client.request('test/crash', {}), /已退出/);
    assert.equal(client.proc, null);
    assert.equal(client.failures, 1);
    const pid2 = (await client.request('test/pid', {})).pid;
    pids.push(pid2, client.proc.pid);
    assert.notEqual(pid2, pid1);

    // 优雅停止：关 stdin 后自己退出
    const proc = client.proc;
    assert.equal(await client.stop({ graceful: true }), true);
    assert.equal(client.proc, null);
    assert.ok(proc.exitCode != null || proc.signalCode != null);
    assert.equal(client.failures, 1, '主动停止不算失败');
    assert.equal(client.status().state, 'stopped');
  } finally {
    client.killSync();
    await waitFor(() => pids.every((p) => !pidAlive(p)), 5000);
    fake.cleanup();
  }
  for (const p of pids) assert.equal(pidAlive(p), false, `进程 ${p} 应已退出`);
});

test('真进程：跑稳一段时间后失败计数清零（status 不再挂着旧失败）', { timeout: 30_000 }, async () => {
  const fake = fakeCodex();
  const client = new AppServerClient({ id: 'stable', stableAfterMs: 300 });
  const pids = [];
  try {
    client.failures = 4;
    client.lastError = { message: 'old' };
    pids.push((await client.request('test/pid', {})).pid, client.proc.pid);
    assert.equal(client.failures, 4, '刚起来还不算跑稳');
    assert.ok(await waitFor(() => client.failures === 0, 5000), '跑稳后应清零');
    assert.equal(client.lastError, null);
    // 再崩一次只记 1 次，回到退避，而不是凑满 5 次进 error
    await assert.rejects(client.request('test/crash', {}), /已退出/);
    assert.equal(client.status().state === 'error', false);
  } finally {
    client.killSync();
    await waitFor(() => pids.every((p) => !pidAlive(p)), 5000);
    fake.cleanup();
  }
});

test('真进程：优雅停止窗口内来的请求等旧进程退干净后在新进程上完成', { timeout: 60_000 }, async () => {
  const fake = fakeCodex();
  const client = new AppServerClient({ id: 'race', env: { FAKE_IGNORE_EOF: '1' } });
  const pids = [];
  try {
    const pid1 = (await client.request('test/pid', {})).pid;
    pids.push(pid1, client.proc.pid);
    const stopping = client.stop({ graceful: true, timeoutMs: 600 });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(client.status().state, 'stopping');
    const during = client.request('test/pid', {});
    assert.equal(await stopping, true);
    const pid2 = (await during).pid;
    pids.push(pid2, client.proc.pid);
    assert.notEqual(pid2, pid1);
    assert.equal(pidAlive(pid1), false);
    assert.equal(client.status().state, 'ready');
  } finally {
    client.killSync();
    await waitFor(() => pids.every((p) => !pidAlive(p)), 5000);
    fake.cleanup();
  }
});

test('真进程：移出实例表的，停止窗口内来的请求不再把它起回来（删号后留下没人管的进程）', { timeout: 60_000 }, async () => {
  const fake = fakeCodex();
  const client = getAppServer('gone', { env: { FAKE_LOG: fake.log } });
  let pid = 0;
  try {
    pid = (await client.request('test/pid', {})).pid;
    const removing = removeAppServer('gone');
    assert.equal(client.status().state, 'stopping');
    const during = assert.rejects(client.request('test/pid', {}), (e) => e.code === 'CODEX_RETIRED');
    assert.equal(await removing, true);
    await during;
    await assert.rejects(client.ensureStarted(), (e) => e.code === 'CODEX_RETIRED');
    assert.equal(client.proc, null);
    assert.ok(!listAppServers().includes(client));
    assert.equal(fake.messages().filter((m) => m.method === 'initialize').length, 1, '只起过一次');
    // 有轮在跑、没停成的：还在表里，照常能用
    const busy = getAppServer('busy');
    busy.turns.set('t', {});
    assert.equal(await removeAppServer('busy'), false);
    assert.equal(busy.retired, false);
    busy.turns.clear();
    await removeAppServer('busy');
  } finally {
    client.killSync();
    await waitFor(() => !pidAlive(pid), 5000);
    fake.cleanup();
  }
});

test('真进程：刚停用又启用（停止窗口里又要这个号的进程）：等旧的停完起新的；停的时候出错也不会一直用不了', { timeout: 60_000 }, async () => {
  const fake = fakeCodex();
  const old = getAppServer('back');
  let fresh = null;
  const pids = [];
  try {
    pids.push((await old.request('test/pid', {})).pid);
    const removing = removeAppServer('back');
    fresh = getAppServer('back');
    assert.notEqual(fresh, old);
    const pid = (await fresh.request('test/pid', {})).pid;
    pids.push(pid);
    assert.notEqual(pid, pids[0]);
    assert.equal(pidAlive(pids[0]), false, '旧的退干净了才起新的');
    assert.equal(await removing, true);
    assert.equal(getAppServer('back'), fresh, '收尾时不误删接替的那个');

    // 一个停止窗口里来回切：停用→启用→停用→启用，最后那个也要等最早的停完
    const first = removeAppServer('back'), second = getAppServer('back'), dropped = removeAppServer('back'), third = getAppServer('back');
    assert.equal(new Set([fresh, second, third]).size, 3);
    const last = (await third.request('test/pid', {})).pid;
    pids.push(last);
    assert.equal(pidAlive(pid), false, '同一个目录同时只有一个进程');
    assert.deepEqual(await Promise.all([first, dropped]), [true, true]);
    assert.equal(second.proc, null);
    assert.equal(getAppServer('back'), third);
    third.killSync();

    const bad = getAppServer('bad');
    bad.stop = async ({ retire }) => { bad.retired = retire; throw new Error('停不下来'); };
    await assert.rejects(removeAppServer('bad'), /停不下来/);
    assert.notEqual(getAppServer('bad'), bad);
    await removeAppServer('bad');
  } finally {
    for (const s of [old, fresh]) s?.killSync();
    await removeAppServer('back', { graceful: false });
    await waitFor(() => pids.every((p) => !pidAlive(p)), 5000);
    fake.cleanup();
  }
});

test('真进程：stdin 关了不退出的，等满时限后连进程树一起杀', { timeout: 60_000 }, async () => {
  const fake = fakeCodex();
  const client = new AppServerClient({ id: 'stubborn', env: { FAKE_IGNORE_EOF: '1' } });
  const pids = [];
  try {
    pids.push((await client.request('test/pid', {})).pid, client.proc.pid);
    const t0 = Date.now();
    assert.equal(await client.stop({ graceful: true, timeoutMs: 800 }), true);
    assert.ok(Date.now() - t0 >= 700, '应先等满优雅时限');
    assert.equal(client.proc, null);
    assert.ok(await waitFor(() => pids.every((p) => !pidAlive(p)), 5000), '整棵进程树应已结束');
  } finally {
    client.killSync();
    fake.cleanup();
  }
});
