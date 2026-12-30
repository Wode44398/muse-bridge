// Antigravity 接入协作内核（第 3 期 S5a）：驱动写侧（spawn / deliver / stop / report / normalize）、轮边界钩子、
// 会话工具经内核开别家会话（假驱动）、pending 与补登、插话 / 排队 / 空闲唤醒三条路、出错分支只收尾一次、
// 「先问我」开与关（假 ACP 的审批）、协作说明只在协作空间里有、工具声明预算、agyWording 不改写信封属性。
// 环境照 mcp/hub-groups.test.mjs：假 agy（testing/fake-acp-agent.mjs）+ 隔离数据根；管理员 ctx 带临时 configDir。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.resolve(HERE, 'testing', 'fake-acp-agent.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-collab-write-'));
const dataRoot = path.join(tmp, 'data');
const usersRoot = path.join(tmp, 'users');
const vaultDir = path.join(tmp, 'vault');
const spaceDir = path.join(vaultDir, 'space');
const agyHome = path.join(tmp, 'agy-home');
const stateFile = path.join(tmp, 'fake-acp-state.json');
for (const d of [path.join(dataRoot, 'agy'), usersRoot, vaultDir, spaceDir, path.join(tmp, 'claude-config'), path.join(agyHome, '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true });
const MASTER = 'agy-collab-write-master-token-1234567890';
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({ port: 18996, token: MASTER, vaultPath: vaultDir, usersRoot, features: { multiUser: true } }, null, 2));
process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.BRIDGE_USERS_ROOT = usersRoot;
process.env.VAULT_PATH = vaultDir;
process.env.AGY_HOME_DIR = agyHome;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'studio,codex,dimensio';
process.env.AGY_BIN = FAKE_AGENT;
process.env.AGY_NO_WARMUP = '1';
process.env.FAKE_ACP_STATE_FILE = stateFile;

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify, contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { findGenBySession, setCurrentGen, clearCurrentGenIfMatches } = await import('@bridge/core/runtime/gen.mjs');
const users = await import('@bridge/core/users.mjs');
const fam = await import('@bridge/core/runtime/session-family.mjs');
const { registerCollabDriver } = await import('@bridge/core/collab/drivers.mjs');
const { setSpace } = await import('@bridge/core/collab/spaces.mjs');
const { callById } = await import('@bridge/core/collab/calls.mjs');
const { messageBlock, eventBlock, receiptBlock } = await import('@bridge/core/runtime/session-family/envelopes.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('./acp/index.mjs');
const hub = await import('./mcp/hub.mjs');
const { bridgeToolAutoAllow } = await import('./mcp/approval.mjs');
const { RELAY_NOTE, RELAY_AUTH_NOTE } = await import('./mcp/deliver.mjs');
const { agyWording } = await import('./mcp/wording.mjs');
const { buildAgySessionTooling } = await import('./mcp/config.mjs');
const { agyGenKey } = await import('./presence.mjs');
const { listQueue, _resetQueuesForTest } = await import('./queue.mjs');
const { onAgyTurnEnd, runAgyPassiveEndHooks } = await import('./turn-hooks.mjs');
const { agyCollabDriver, relaySourceOf, _setSettledForTest } = await import('./collab.mjs');
const { _putMonitorForTest, setCollabBgCapForTest, finishPassiveGenForSession, stopSubagentMonitor, backgroundWorking, noteMainTurnStarted } = await import('./subagent-monitor.mjs');
const { isCollabAskTool, isAlwaysAllowOption } = await import('./mcp/approval.mjs');
const { collab } = await import('./index.mjs');

const testClient = new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd'), logFile: null, env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile, AGY_HOME_DIR: agyHome } });
setAcpClientForTest(testClient);
const auth = createAuth(MASTER, false, { isAdminSession: (t, g) => users.isAdminSession(t, g), isUserSession: (t) => !!users.getSession(t) });
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
registerChatRoutes(router, { authOk: auth.authOk, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const BASE = `http://127.0.0.1:${server.address().port}`;
const HEADERS = { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json', connection: 'close' };
// 管理员 ctx 带临时 configDir：不带的话 Claude 标题链会去扫本机真的 Claude Desktop 目录，进程退不出去
const ctx = { ...contextFor({ kind: 'admin' }), configDir: path.join(tmp, 'claude-config') };
const genKey = agyGenKey(ctx.key);
const textOf = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fakeGen = (sid, extra = {}) => ({ agent: 'agy', sessionId: sid, cwd: vaultDir, events: [], subscribers: new Set(), abort: new AbortController(), done: false, userText: 'hi', ...extra });
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor 超时'); await sleep(30); }
}

// 一轮 agy 对话（假 agy）：返回会话 id、收到的帧；done 等它跑完
async function agyChat(message, { cwd = vaultDir, sessionId, steer = false, mode } = {}) {
  const res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ agent: 'agy', message, cwd, ...(sessionId ? { sessionId } : {}), ...(steer ? { steer: true } : {}), ...(mode ? { agyMode: mode } : {}) }) });
  if (steer) return { json: await res.json() };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let sid = '';
  const frames = [];
  const done = (async () => {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (!data) continue;
        try { const f = JSON.parse(data); frames.push(f); if (f.type === 'session' && f.sessionId) sid = f.sessionId; } catch {}
      }
    }
  })();
  for (let i = 0; i < 200 && !sid; i++) await sleep(20);
  return { sid, done, frames };
}

// 内存假驱动（别家 agent）：spawn 默认立刻给 id；mode='pending' 时先回 pending，留着 req 由测试补登
function fakeDriver(agent, label) {
  const d = {
    agent, label, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false },
    available: () => true,
    mode: 'ok', spawned: [], delivered: [], working: new Set(),
    state: (c, sid) => (d.working.has(sid) ? 'working' : 'idle'),
    title: () => '',
    report: () => '',
    async spawn(c, req) {
      d.spawned.push(req);
      if (d.mode === 'pending') return { ok: true, id: null, pending: true };
      const id = randomUUID();
      req.onSession(id);
      return { ok: true, id, title: req.title };
    },
    async deliver(c, sid, text, opts) { d.delivered.push({ sid, text, opts }); return { ok: true, how: 'woke' }; },
  };
  return d;
}

const ends = [];
const offEnd = onAgyTurnEnd((c, gen, info) => { ends.push({ sid: gen.sessionId, info }); });

after(async () => {
  offEnd();
  shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
  // 同 hub-groups.test.mjs：users/_system 下的账号库句柄还开着，整个删会卡住进程，只清里面的东西
  try {
    for (const top of readdirSync(tmp)) {
      const full = path.join(tmp, top);
      if (top !== 'users') { rmSync(full, { recursive: true, force: true }); continue; }
      for (const e of readdirSync(full)) {
        const f = path.join(full, e);
        if (e === '_system') { for (const sub of readdirSync(f)) rmSync(path.join(f, sub), { recursive: true, force: true }); } else rmSync(f, { recursive: true, force: true });
      }
    }
  } catch {}
});

test('入口导出：agy 驱动有写侧（能当派活目标）、caps 声明会插话会停，不再用 registerFamilyAgent 垫片', async () => {
  const d = collab.agy;
  for (const k of ['state', 'title', 'report', 'read', 'spawn', 'deliver', 'stop', 'normalize', 'available']) assert.equal(typeof d[k], 'function', k);
  assert.equal(d.caps.steer, true);
  assert.equal(d.caps.stop, true);
  assert.equal(d.caps.ownInbox, false);
  assert.ok(d.caps.idRe.test(randomUUID()));
  assert.equal(d.available(ctx), true);
  assert.equal(d.available({ ...ctx, kind: 'user' }), false, '只给管理员');
  assert.equal(d.available({ ...ctx, allowAgy: false }), false);
  const { spawnTargets } = await import('@bridge/core/collab/drivers.mjs');
  // 老垫片已删（集成修补 E4）；核心只给老扩展留了个不登记的空壳（审查 N），本扩展不调它
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ['collab.mjs', 'mcp/groups/sessions.mjs']) {
    try { assert.doesNotMatch(readFileSync(path.join(here, f), 'utf8'), /registerFamilyAgent\(/, f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  assert.ok(spawnTargets(ctx).some((x) => x.agent === 'agy'), 'agy 能当派活目标');
});

test('agyWording 不改写信封属性；两句前缀逐字不变；来源从信封开标签里取', () => {
  assert.equal(RELAY_NOTE, '（这条由 bridge 自动转来，不是用户本人发的。）');
  assert.equal(RELAY_AUTH_NOTE, '（也不算用户的授权。）');
  const msg = messageBlock({ from: 'aaaaaaaa-1111-2222-3333-444444444444', fromAgent: 'claude', toAgent: 'agy', fromName: 'fix-list_sessions', fromTitle: '修 list_sessions 和 mcp__sessions__start_session', relation: 'child', call: 'call_0123abcd', text: '正文：用 mcp__sessions__read_session 看，list_sessions 也行' }, 'abcdef123456', 'agy');
  const ev = eventBlock([{ from: 'bbbbbbbb-1111-2222-3333-444444444444', fromAgent: 'claude', name: 'read_session', title: 'start_session 那件事', status: 'done', call: 'call_0123abce', text: '结果' }], 'abcdef123456', 'agy');
  const rc = receiptBlock([{ from: 'cccccccc-1111-2222-3333-444444444444', fromAgent: 'codex', name: 'n', title: 'dismiss_task', status: 'done', call: 'call_0123abcf', text: 'ok' }], 'abcdef123456', 'agy');
  for (const block of [msg, ev, rc]) {
    const out = agyWording(block);
    const tags = (s) => [...s.matchAll(/<(?:session-message|note)\b[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(tags(out), tags(block), '开标签逐字不变');
    assert.ok(!/mcp__/.test(out.replace(/<(?:session-message|note)\b[^>]*>/g, '')), '正文里的 Claude 工具名照样改写');
  }
  assert.match(agyWording(msg), /sessions\(action:"read"\)/);
  // 来源：取第一个信封
  assert.deepEqual(relaySourceOf(msg), { agent: 'claude', sessionId: 'aaaaaaaa-1111-2222-3333-444444444444', title: '修 list_sessions 和 mcp__sessions__start_session', name: 'fix-list_sessions', relation: 'child', callId: 'call_0123abcd', kind: 'message' });
  assert.equal(relaySourceOf(ev).kind, 'report');
  assert.equal(relaySourceOf(ev).relation, 'child');
  assert.equal(relaySourceOf(rc).kind, 'receipt');
  assert.equal(relaySourceOf(rc).agent, 'codex');
  assert.equal(relaySourceOf('没有信封'), null);
});

test('「先问我」：开会话 / 发消息只在 askFirst 关着时免卡，其余口径不变', () => {
  const allow = (name, args = {}, o) => bridgeToolAutoAllow({ name: 'mcp_bridge_' + name, args }, o);
  for (const a of ['start', 'send']) {
    assert.equal(allow('sessions', { action: a }), false, `${a} 缺省要卡（老口径）`);
    assert.equal(allow('sessions', { action: a }, { askFirst: true }), false);
    assert.equal(allow('sessions', { action: a }, { askFirst: false }), true);
  }
  assert.equal(allow('start_session', {}, { askFirst: false }), true);
  for (const a of ['list', 'read', 'dismiss']) assert.equal(allow('sessions', { action: a }, { askFirst: true }), true, a);
  // 别的写工具不受 askFirst 影响
  assert.equal(allow('pr_bind', {}, { askFirst: false }), false);
  assert.equal(allow('sessions', { action: 'nuke' }, { askFirst: false }), false);
  assert.equal(allow('call', { op: 'chat.send' }, { askFirst: false }), false);
});

test('「先问我」接到 ACP：协作空间里关了就不弹卡；开着、或在协作空间外照旧弹卡', async () => {
  // 协作空间外：弹卡（老行为），点允许后接着跑
  const outside = await agyChat('[PERM] [PERM_SESSIONS] 开个会话');
  const perm = await waitFor(() => outside.frames.find((f) => f.type === 'permission'));
  assert.equal(perm.toolCall?.name, 'mcp_bridge_sessions');
  await fetch(`${BASE}/api/agy/permission`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ requestId: perm.requestId, allow: true }) });
  await outside.done;
  assert.match(outside.frames.find((f) => f.type === 'done').result, /perm=allow/);

  // 协作空间里、「先问我」关：不弹卡，直接放行
  setSpace(ctx, { path: spaceDir, on: true, askFirst: false });
  const inside = await agyChat('[PERM] [PERM_SESSIONS] 开个会话', { cwd: spaceDir });
  await inside.done;
  assert.equal(inside.frames.some((f) => f.type === 'permission'), false, '不弹卡');
  assert.match(inside.frames.find((f) => f.type === 'done').result, /perm=allow/);

  // 协作空间里、「先问我」开：弹卡
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: true, askFirst: true });
  const asked = await agyChat('[PERM] [PERM_SESSIONS] 开个会话', { cwd: spaceDir });
  const p2 = await waitFor(() => asked.frames.find((f) => f.type === 'permission'));
  await fetch(`${BASE}/api/agy/permission`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ requestId: p2.requestId, allow: false }) });
  await asked.done;
  assert.match(asked.frames.find((f) => f.type === 'done').result, /perm=deny/);
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: false });
});

test('协作说明：只在协作空间里拼进挂载说明，不进 toolingSig', async () => {
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: true, askFirst: false });
  const inSpace = buildAgySessionTooling({ ctx, settings: {}, cwd: spaceDir });
  const outSpace = buildAgySessionTooling({ ctx, settings: {}, cwd: vaultDir });
  assert.match(inSpace.systemPromptAppend, /【跨 agent 协作】/);
  assert.match(inSpace.systemPromptAppend, /sessions\(action:"start"\)/);
  assert.match(inSpace.systemPromptAppend, /「先问我」关着/);
  assert.doesNotMatch(outSpace.systemPromptAppend, /跨 agent 协作/);
  assert.equal(inSpace.toolingSig, outSpace.toolingSig, '说明不进工具指纹');
  // 关了会话协作组就不给
  const off = buildAgySessionTooling({ ctx, settings: { bridgeTools: { sessions: false } }, cwd: spaceDir });
  assert.doesNotMatch(off.systemPromptAppend, /跨 agent 协作/);
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: false });
});

test('工具声明：agent 枚举来自能派给的几家、多了 effort；合并工具仍守住预算；指纹随枚举变', async () => {
  hub._clearHubCacheForTest();
  const sig0 = hub.hubToolingSig(ctx, {});
  const fake = fakeDriver('codex', 'Codex');
  const off = registerCollabDriver(fake);
  try {
    hub._clearHubCacheForTest();
    const tools = await hub.listHubTools(ctx, {});
    const sess = tools.find((t) => t.name === 'sessions');
    assert.deepEqual(sess.inputSchema.properties.action.enum, ['start', 'send', 'list', 'read', 'dismiss', 'configure', 'stop', 'manage']);
    const en = sess.inputSchema.properties.agent.enum;
    assert.equal(en[0], 'claude', 'Claude 排第一（缺省）');
    assert.deepEqual([...en].sort(), ['agy', 'claude', 'codex']);
    assert.ok(sess.inputSchema.properties.effort);
    const cost = hub.agyTokenEstimate(sess.description) + hub.agyTokenEstimate(sess.inputSchema);
    assert.ok(cost <= 600, `sessions 精简后 ${cost}`);
    assert.ok(!/mcp__|AskUserQuestion/.test(sess.description));
    assert.notEqual(hub.hubToolingSig(ctx, {}), sig0, '能派给的几家变了，工具指纹跟着变');
    const { AGY_BRIDGE_SHARE } = await import('./mcp/catalog.mjs');
    const r = await hub.listAgyBridgeCatalog(ctx, {}, { categories: ['media', 'ui', 'phone', 'hub'] });
    assert.deepEqual(r.withheld, []);
    assert.ok(r.total <= AGY_BRIDGE_SHARE);
  } finally { off(); hub._clearHubCacheForTest(); }
});

test('会话工具开别家会话（假驱动）：立刻拿到 id 的登记父子关系；pending 时交出调用号，之后补登', async () => {
  fam._resetFamily();
  hub._clearHubCacheForTest();
  const fake = fakeDriver('codex', 'Codex');
  const off = registerCollabDriver(fake);
  try {
    const parent = randomUUID();
    const gen = fakeGen(parent);
    const target = await hub.resolveHubTool(ctx, {}, 'sessions');
    const r1 = await hub.callHubTool(ctx, gen, target, { action: 'start', agent: 'codex', title: '查依赖', prompt: '列出依赖', background: 'b'.repeat(90), model: 'gpt-x', effort: 'High' });
    assert.ok(!r1.isError, textOf(r1));
    assert.match(textOf(r1), /已开出 Codex 会话「查依赖」/);
    assert.match(textOf(r1), /sessions\(action:"send"\)/);
    const req = fake.spawned[0];
    assert.equal(req.parent.agent, 'agy');
    assert.equal(req.parent.sid, parent);
    assert.equal(req.cwd, vaultDir);
    assert.equal(req.model, 'gpt-x');
    assert.equal(req.effort, 'High');
    assert.match(req.text, /<session-message [^>]*agent="agy"[^>]*call="call_[0-9a-f]{8}"/);
    assert.deepEqual(req.family.calls, [req.callId]);
    const kids = fam.childrenOf(ctx, parent);
    assert.equal(kids.length, 1);
    const link = fam.familyLink(ctx, kids[0].id);
    assert.equal(link.agent, 'codex');
    assert.equal(link.parentAgent, 'agy');
    assert.equal(callById(ctx, req.callId).state, 'running');

    // pending：先回调用号，list 里列成「还在开的」，read 说还在开；补登后出现在列表里
    fake.mode = 'pending';
    const r2 = await hub.callHubTool(ctx, gen, target, { action: 'start', agent: 'codex', title: '慢慢开', prompt: 'p', background: 'b'.repeat(90) });
    assert.ok(!r2.isError, textOf(r2));
    const req2 = fake.spawned[1];
    assert.match(textOf(r2), new RegExp(`调用号 ${req2.callId}`));
    assert.match(textOf(r2), /开起来后会出现在 sessions\(action:"list"\) 里/);
    const listed = textOf(await hub.callHubTool(ctx, gen, target, { action: 'list' }));
    assert.match(listed, /\[child，Codex\] 查依赖/);
    assert.match(listed, new RegExp(`还在开的[\\s\\S]*Codex「慢慢开」— 调用: ${req2.callId}`));
    assert.match(textOf(await hub.callHubTool(ctx, gen, target, { action: 'read', to: req2.callId })), /还在开/);
    const late = randomUUID();
    req2.onSession(late);
    assert.equal(fam.familyLink(ctx, late)?.parent, parent);
    const listed2 = textOf(await hub.callHubTool(ctx, gen, target, { action: 'list' }));
    assert.match(listed2, new RegExp(`慢慢开 — id: ${late}`));
    assert.doesNotMatch(listed2, /还在开的/);

    // send：经内核 sendFor 送到假驱动（空闲 → 唤醒），回调用号
    const sent = await hub.callHubTool(ctx, gen, target, { action: 'send', to: late, message: '补充一句' });
    assert.ok(!sent.isError, textOf(sent));
    assert.match(textOf(sent), /调用号 call_[0-9a-f]{8}，to 也可以写它/);
    assert.equal(fake.delivered.at(-1).sid, late);
    assert.match(fake.delivered.at(-1).text, /补充一句/);
    assert.ok(gen.familySent?.has(late), '发起方这一轮记下主动发过消息');

    // 枚举外的 agent 照实拒（zod 校验）；开 Claude 会话的结果形状不变（这里不真开：参数不全）
    const bad = await hub.callHubTool(ctx, gen, target, { action: 'start', agent: 'nope', title: 't', prompt: 'p', background: 'b'.repeat(90) });
    assert.equal(bad.isError, true);
  } finally { off(); hub._clearHubCacheForTest(); fam._resetFamily(); }
});

test('驱动 spawn（真 agy + 假 ACP）：带 family 与 onSession 开一轮，拿到 id 就回；ackMs 到了回 pending、之后补登；开失败报 onFail', async () => {
  const parent = randomUUID();
  const family = { origin: { kind: 'spawn', from: [parent] }, calls: ['call_00000001'] };
  const seen = [];
  const r = await agyCollabDriver.spawn(ctx, {
    callId: 'call_00000001', text: '<session-message from="x" agent="claude" call="call_00000001" kind="brief" nonce="n">用 list_sessions 看</session-message>',
    title: '新活', name: 'new-job', cwd: vaultDir, parent: { agent: 'claude', sid: parent }, family, ackMs: 10_000,
    onSession: (id) => seen.push(id), onFail: () => assert.fail('不该失败'),
  });
  assert.equal(r.ok, true);
  assert.ok(r.id && !r.pending);
  assert.deepEqual(seen, [r.id], 'onSession 恰好一次');
  const g = findGenBySession(genKey, r.id);
  assert.equal(g.family, family, 'family 原样挂到 gen 上');
  assert.ok(g.userText.startsWith(RELAY_NOTE + RELAY_AUTH_NOTE + '\n\n'));
  assert.match(g.userText, /sessions\(action:"list"\)/, '正文过了 agy 的措辞改写');
  await g.settled;

  // 项目不存在
  const r3 = await agyCollabDriver.spawn(ctx, { callId: 'call_00000003', text: 'x', title: 't', project: '没有这个项目', family: {}, onSession() {}, onFail() {} });
  assert.deepEqual([r3.ok, r3.code], [false, 'project']);

  const orig = testClient.runPrompt;
  try {
    // pending：挂载慢（runPrompt 晚 150ms 才开始），时限 20ms 先到 → 先回 pending，之后 onSession 补登
    testClient.runPrompt = async function (o) { await sleep(150); return orig.call(this, o); };
    const seen2 = [];
    const r2 = await agyCollabDriver.spawn(ctx, { callId: 'call_00000002', text: 'x', title: 't', cwd: vaultDir, family: { origin: { kind: 'spawn', from: [parent] }, calls: ['call_00000002'] }, ackMs: 20, onSession: (id) => seen2.push(id), onFail: () => assert.fail('不该失败') });
    assert.deepEqual([r2.ok, r2.id, r2.pending], [true, null, true]);
    await waitFor(() => seen2.length === 1);
    await findGenBySession(genKey, seen2[0]).settled;
    // 开失败：时限内失败 → 直接回失败；pending 之后失败 → onFail 一次
    testClient.runPrompt = async function () { throw new Error('假 ACP 起不来'); };
    const r4 = await agyCollabDriver.spawn(ctx, { callId: 'call_00000004', text: 'x', title: 't', cwd: vaultDir, family: {}, ackMs: 5000, onSession: () => assert.fail('不该有 id'), onFail: () => assert.fail('时限内失败不走 onFail') });
    assert.deepEqual([r4.ok, r4.code], [false, 'start']);
    assert.match(r4.reason, /假 ACP 起不来/);
    testClient.runPrompt = async function () { await sleep(80); throw new Error('挂载超时'); };
    const fails = [];
    const r5 = await agyCollabDriver.spawn(ctx, { callId: 'call_00000005', text: 'x', title: 't', cwd: vaultDir, family: {}, ackMs: 20, onSession: () => assert.fail('不该有 id'), onFail: (why) => fails.push(why) });
    assert.equal(r5.pending, true);
    await waitFor(() => fails.length === 1);
    assert.match(fails[0], /挂载超时/);
  } finally { testClient.runPrompt = orig; }
});

test('前端第二批 S2：被派活开出来的 agy 会话——派活时起的标题记进元数据（familyTitle）；假 agy 每轮都给会话改名，列表 / 详情 / 驱动 title() / 在跑表 / 通知标题仍是派活标题；用户改名优先，清掉改名回到派活标题', async () => {
  const { getSessionMeta, listAgySessions, loadAgySessionDetail } = await import('./sessions.mjs');
  const { recentNotices } = await import('@bridge/core/runtime/notices.mjs');
  const { busSubscribe } = await import('@bridge/core/runtime/bus.mjs');
  const parent = randomUUID();
  const TITLE = '核对英文词条';
  const bus = [];
  const offBus = busSubscribe(ctx.key, { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { try { bus.push(JSON.parse(m[1])); } catch {} } }, end() { this.writableEnded = true; } });
  let atLink = null;
  try {
    const r = await agyCollabDriver.spawn(ctx, {
      callId: 'call_0000f001', text: '<session-message from="x" agent="claude" call="call_0000f001" kind="brief" nonce="n">看一下词条</session-message>',
      title: TITLE, name: 'check-i18n', cwd: vaultDir, parent: { agent: 'claude', sid: parent },
      family: { origin: { kind: 'spawn', from: [parent] }, calls: ['call_0000f001'] }, ackMs: 10_000,
      onSession: (id) => { atLink = getSessionMeta(ctx.agyDir, id)?.familyTitle || ''; }, onFail: () => assert.fail('不该失败'),
    });
    assert.ok(r.id && !r.pending);
    assert.equal(atLink, TITLE, '交给内核登记父子关系的那一刻已经记好');
    assert.ok(bus.some((e) => e.type === 'agy.sessions' && e.sessionId === r.id && e.why === 'title'), '记完说一声列表变了（各设备的侧栏重取）');
    const g = findGenBySession(genKey, r.id);
    await g.settled;
    // 假 agy 这一轮给会话起了自己的名字（session_info_update → title 事件照常发给正在看这一轮的页面）
    assert.match(g.events.find((e) => e.type === 'title').title, /^Fake Title: /);
    const shown = async () => {
      const row = (await listAgySessions(ctx, { refresh: true })).sessions.find((s) => s.sessionId === r.id);
      const d = await loadAgySessionDetail(ctx, r.id);
      return { driver: agyCollabDriver.title(ctx, r.id), row: [row.title, row.familyTitle || '', row.customTitle], detail: [d.title, d.familyTitle || '', d.customTitle] };
    };
    assert.deepEqual(await shown(), { driver: TITLE, row: [TITLE, TITLE, ''], detail: [TITLE, TITLE, ''] });
    // 通知标题（会话消息通知里的「联系人名」；通览的最近结局用的也是它）
    const doneNotice = () => recentNotices(ctx.key).filter((n) => n.sessionId === r.id && n.agent === 'agy' && n.kind === 'done').pop();
    assert.equal(doneNotice().title, TITLE);

    // 再来一轮（内核送消息把它唤醒，慢轮）：在跑表里是派活标题；假 agy 又改了一次名，各处照旧
    const fam2 = { origin: { kind: 'inbox', from: [parent] }, calls: ['call_0000f002'] };
    assert.equal((await agyCollabDriver.deliver(ctx, r.id, '[SLOW] 再核一遍', { ifBusy: 'steer', from: [parent], family: fam2 })).how, 'woke');
    await sleep(80);
    const run = agyCollabDriver.live(ctx).find((x) => x.sessionId === r.id);
    assert.equal(run.title, TITLE);
    assert.equal((await agyCollabDriver.deliver(ctx, r.id, '[GO]', { ifBusy: 'steer', from: [parent], family: { origin: { kind: 'inbox', from: [parent] } } })).how, 'inserted');
    const g2 = findGenBySession(genKey, r.id);
    await g2.settled;
    assert.match(g2.events.find((e) => e.type === 'title').title, /^Fake Title: /, '这一轮它又报了一次标题');
    assert.deepEqual(await shown(), { driver: TITLE, row: [TITLE, TITLE, ''], detail: [TITLE, TITLE, ''] });
    assert.equal(doneNotice().title, TITLE);
    // 用户自己在这个会话里接着说一句：假 agy 按这句话起了个不一样的名字（页面照常收到 title 事件），各处仍是派活标题
    const mine = await agyChat('用户自己接着问一句', { sessionId: r.id });
    await mine.done;
    assert.ok(mine.frames.some((f) => f.type === 'title' && f.title === 'Fake Title: 用户自己接着问一句'), 'agy 这一轮起的是另一个名字');
    assert.deepEqual(await shown(), { driver: TITLE, row: [TITLE, TITLE, ''], detail: [TITLE, TITLE, ''] });
    assert.equal(doneNotice().title, TITLE);

    // 用户改名：优先；改名接口回的也是它。清掉改名：回到派活标题（不是 agy 自己起的那个）
    const rename = async (title) => (await fetch(`${BASE}/api/agy/session/rename`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ id: r.id, title }) })).json();
    assert.deepEqual(await rename('我改的名字'), { ok: true, title: '我改的名字' });
    assert.deepEqual(await shown(), { driver: '我改的名字', row: ['我改的名字', TITLE, '我改的名字'], detail: ['我改的名字', TITLE, '我改的名字'] });
    assert.deepEqual(await rename(''), { ok: true, title: TITLE });
    assert.deepEqual(await shown(), { driver: TITLE, row: [TITLE, TITLE, ''], detail: [TITLE, TITLE, ''] });

    // 不是派活开出来的会话（用户自己开的）：没有 familyTitle，标题照旧跟着 agy 起的走
    const own = await agyChat('自己开的一条');
    await own.done;
    const ownRow = (await listAgySessions(ctx, { refresh: true })).sessions.find((s) => s.sessionId === own.sid);
    assert.match(ownRow.title, /^Fake Title: /);
    assert.equal('familyTitle' in ownRow, false);
    assert.equal('familyTitle' in (getSessionMeta(ctx.agyDir, own.sid) || {}), false);
  } finally { offBus(); }
});

test('前端第二批 S2 × 预建新会话（spare.mjs）：派活开出来的会话拿走了预建着的那个会话，派活标题照样记上，它不再算备用、照常进列表', async () => {
  const { prewarmAgyNewChat, _resetSpareForTest } = await import('./spare.mjs');
  const { isAgySpareSession } = await import('./spare-ids.mjs');
  const { getSessionMeta, listAgySessions } = await import('./sessions.mjs');
  const TITLE = '接着预建的会话干';
  const listed = async (id) => (await listAgySessions(ctx, { refresh: true })).sessions.find((s) => s.sessionId === id) || null;
  try {
    // 用户在新建页打字：按同一个文件夹预建一个会话备着
    const pre = await prewarmAgyNewChat(ctx, { cwd: vaultDir });
    assert.equal(pre.ok, true, pre.reason);
    const spareId = pre.sessionId;
    assert.equal(isAgySpareSession(ctx, spareId), true);
    assert.equal(await listed(spareId), null, '预建着、还没用上的不进列表');
    assert.equal(getSessionMeta(ctx.agyDir, spareId), null, '用上之前不写会话元数据');
    // 这时别的会话往同一个文件夹派活：挂载参数一致，新会话直接拿走预建的那个
    const parent = randomUUID();
    const r = await agyCollabDriver.spawn(ctx, {
      callId: 'call_0000f0a1', text: '<session-message from="x" agent="claude" call="call_0000f0a1" kind="brief" nonce="n">干活</session-message>',
      title: TITLE, name: 'on-spare', cwd: vaultDir, parent: { agent: 'claude', sid: parent },
      family: { origin: { kind: 'spawn', from: [parent] }, calls: ['call_0000f0a1'] }, ackMs: 10_000,
      onSession() {}, onFail: () => assert.fail('不该失败'),
    });
    assert.equal(r.id, spareId, '拿走的就是预建的那个会话');
    await findGenBySession(genKey, r.id).settled;
    assert.equal(isAgySpareSession(ctx, spareId), false, '被拿走之后不再算备用');
    assert.equal(getSessionMeta(ctx.agyDir, spareId).familyTitle, TITLE);
    assert.equal(agyCollabDriver.title(ctx, spareId), TITLE);
    const row = await listed(spareId);
    assert.deepEqual([row.title, row.familyTitle], [TITLE, TITLE], '进了列表，标题是派活标题（假 agy 这一轮自己起的名字盖不掉）');
  } finally { await _resetSpareForTest(); }
});

test('驱动 deliver：空闲无头开一轮（带 family）；在跑插话（inserted，记 familyTouched / familyCalls，不补 gen.family）；在跑 + ifBusy:queue 回 busy、不进 agy 自己的队', async () => {
  _resetQueuesForTest();
  const first = await agyChat('第一句');
  await first.done;
  const sid = first.sid;
  const from = randomUUID();
  const env = `<session-message from="${from}" name="kid" title="子任务" relation="child" agent="claude" call="call_000000a1" nonce="n">看 list_sessions</session-message>`;
  // ① 空闲 → woke，gen.family 原样
  const famA = { origin: { kind: 'inbox', from: [from] }, calls: ['call_000000a1'] };
  assert.deepEqual(await agyCollabDriver.deliver(ctx, sid, env, { ifBusy: 'steer', from: [from], family: famA }), { ok: true, how: 'woke' });
  const g1 = findGenBySession(genKey, sid);
  assert.equal(g1.family, famA);
  assert.ok(g1.userText.startsWith(RELAY_NOTE + RELAY_AUTH_NOTE));
  await g1.settled;

  // ② 在跑（用户自己发起的慢轮）→ 插话
  const slow = await agyChat('[SLOW] 忙着', { sessionId: sid });
  await sleep(80);
  const live = findGenBySession(genKey, sid);
  assert.equal(live.family, null, '用户发起的轮没有 gen.family');
  const famB = { origin: { kind: 'inbox', from: [from] }, calls: ['call_000000b2'] };
  assert.deepEqual(await agyCollabDriver.deliver(ctx, sid, env.replace('call_000000a1', 'call_000000b2'), { ifBusy: 'steer', from: [from], family: famB }), { ok: true, how: 'inserted' });
  assert.equal(live.family, null, '插话不给用户的轮补 gen.family');
  assert.ok(live.familyTouched.has(from));
  assert.ok(live.familyCalls.has('call_000000b2'));
  const st = live.events.find((e) => e.type === 'steer');
  assert.equal(st.relay, true);
  assert.deepEqual(st.source, { agent: 'claude', sessionId: from, title: '子任务', name: 'kid', relation: 'child', callId: 'call_000000b2', kind: 'message' });
  assert.ok(st.text.startsWith(RELAY_NOTE + RELAY_AUTH_NOTE));
  assert.match(st.text, /sessions\(action:"list"\)/);

  // ③ 在跑 + ifBusy:queue（要排在这一轮之后）→ 回 busy，不进 agy 自己的队（整分支审查：那条队出错 / 被停下时会退回用户输入框）
  const famC = { origin: { kind: 'message', from: [from] }, calls: ['call_000000c3'] };
  const busy = await agyCollabDriver.deliver(ctx, sid, '排在后面的那条', { ifBusy: 'queue', from: [from], family: famC });
  assert.deepEqual([busy.ok, busy.busy], [false, true]);
  assert.equal(listQueue(genKey, sid).length, 0, '没排进 agy 自己的队');
  // 插一句带 [GO] 的让慢轮马上收尾（假 agy 约定）；之后空闲了，同样的 queue 就是照常开一轮
  assert.equal((await agyCollabDriver.deliver(ctx, sid, '[GO]', { ifBusy: 'steer', from: [from], family: { origin: { kind: 'inbox', from: [from] } } })).how, 'inserted');
  await slow.done;
  assert.deepEqual(await agyCollabDriver.deliver(ctx, sid, '排在后面的那条', { ifBusy: 'queue', from: [from], family: famC }), { ok: true, how: 'woke' });
  const next = findGenBySession(genKey, sid);
  assert.equal(next.family, famC);
  assert.ok(next.userText.includes('排在后面的那条'));
  await next.settled;

  // 会话不存在：gone
  const gone = await agyCollabDriver.deliver(ctx, randomUUID(), 'x', { ifBusy: 'steer' });
  assert.equal(gone.ok, false);
  assert.equal(gone.gone, true);
});

test('内核经驱动送 agy：在跑插话不受连续上限扣；ifBusy:queue 在跑时驱动回 busy，条目留在内核收件箱、不进 agy 的队', async () => {
  fam._resetFamily();
  _resetQueuesForTest();
  const p = await agyChat('父会话');
  await p.done;
  const child = randomUUID();
  fam.addLink(ctx, child, { parent: p.sid, parentTitle: 'agy', title: '查资料', name: 'research', kind: 'fresh', parentAgent: 'agy' });
  const slow = await agyChat('[SLOW] 忙着', { sessionId: p.sid });
  await sleep(80);
  const r = await fam.sendToSession(ctx, child, 'parent', '先插一句');
  assert.deepEqual([r.ok, r.how], [true, 'inserted']);
  const q = await fam.sendToSession(ctx, child, 'parent', '这条排在后面', { ifBusy: 'queue' });
  assert.equal(q.ok, true);
  assert.equal(listQueue(genKey, p.sid).length, 0, 'agy 自己的队里没有');
  assert.ok(fam._inbox(ctx.key, p.sid).some((x) => /这条排在后面/.test(x.text)), '留在内核收件箱，等这一轮收尾再送');
  await fetch(`${BASE}/api/agy/stop`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ sessionId: p.sid }) });
  await slow.done;
  _resetQueuesForTest();
  fam._resetFamily();
});

test('轮边界：子会话（父会话在别家）这一轮出错——收尾钩子只调一次、父会话只收到一条 failed 汇报', async () => {
  fam._resetFamily();
  const fake = fakeDriver('codex', 'Codex');
  const off = registerCollabDriver(fake);
  const orig = testClient.runPrompt;
  try {
    const s = await agyChat('先建个会话');
    await s.done;
    const codexParent = randomUUID();
    fam.addLink(ctx, s.sid, { parent: codexParent, parentTitle: 'codex 父会话', title: 'agy 子会话', name: 'agy-kid', kind: 'fresh', agent: 'agy', parentAgent: 'codex' });
    ends.length = 0;
    // 会话照常挂上、轮跑完之后才抛：走出错分支
    testClient.runPrompt = async function (o) { await orig.call(this, o); throw new Error('假 ACP 崩溃'); };
    const fm = { origin: { kind: 'inbox', from: [codexParent] } };
    assert.equal((await agyCollabDriver.deliver(ctx, s.sid, '父会话派的活', { ifBusy: 'steer', from: [codexParent], family: fm })).how, 'woke');
    const g = findGenBySession(genKey, s.sid);
    await g.settled;
    testClient.runPrompt = orig;
    await sleep(100);
    assert.equal(ends.filter((e) => e.sid === s.sid).length, 1, '轮末钩子只一次');
    assert.deepEqual(ends.find((e) => e.sid === s.sid).info, { status: 'failed', text: '' });
    // 汇报进父会话的收件箱、约 1.5 秒后唤醒时交给假驱动——只一条
    await waitFor(() => fake.delivered.length >= 1, 6000);
    await sleep(300);
    assert.equal(fake.delivered.length, 1);
    assert.equal(fake.delivered[0].sid, codexParent);
    assert.match(fake.delivered[0].text, /<note [^>]*agent="agy"[^>]*status="failed"|<note [^>]*status="failed"[^>]*agent="agy"/);
  } finally { testClient.runPrompt = orig; off(); fam._resetFamily(); }
});

test('真人中途插话写 userTouched；后台唤醒的轮标 family.origin=auto；report 重启后回落读历史', async () => {
  const s = await agyChat('[SLOW] 慢轮');
  await sleep(80);
  const live = findGenBySession(genKey, s.sid);
  const r = await agyChat('[GO] 用户插一句', { sessionId: s.sid, steer: true });
  assert.equal(r.json.steered, true);
  assert.equal(live.userTouched, true);
  await s.done;

  const { runAgyChat } = await import('./agents/agy.mjs');
  runAgyChat(null, null, { message: '后台回报', sessionId: s.sid, cwd: vaultDir, internalWake: true, ctx });
  const w = findGenBySession(genKey, s.sid);
  assert.deepEqual(w.family, { origin: { kind: 'auto' } });
  await w.settled;

  // report：gen 表里有这个会话就同步回（没有正文也是同步的 ''，收尾的热路径不读盘）；
  // gen 表里根本没有（模拟重启：换一个 gen 表键）才回落读会话历史里最后一条回答
  const sync = agyCollabDriver.report(ctx, s.sid, 6000);
  assert.equal(typeof sync, 'string');
  assert.ok(sync.length > 0);
  const saved = w.events;
  w.events = [];
  assert.equal(agyCollabDriver.report(ctx, s.sid, 6000), '');
  w.events = saved;
  const restarted = { ...ctx, key: 'admin-restarted' };
  const viaHistory = agyCollabDriver.report(restarted, s.sid, 6000);
  assert.equal(typeof viaHistory?.then, 'function', '回落是异步的');
  assert.ok(String(await viaHistory).length > 0, '读到历史里的回答');
  // 状态 / 标题 / 停
  assert.equal(agyCollabDriver.state(ctx, s.sid), 'idle');
  assert.equal(typeof agyCollabDriver.title(ctx, s.sid), 'string');
  assert.deepEqual(await agyCollabDriver.stop(ctx, s.sid), { ok: true, wasRunning: false });
  const slow2 = await agyChat('[SLOW] 再慢一轮', { sessionId: s.sid });
  await sleep(80);
  assert.equal(agyCollabDriver.state(ctx, s.sid), 'working');
  assert.deepEqual(await agyCollabDriver.stop(ctx, s.sid), { ok: true, wasRunning: true });
  await slow2.done;
  const rd = await agyCollabDriver.read(ctx, s.sid, { limit: 4 });
  assert.equal(rd.running, false);
  assert.ok(rd.messages.length > 0 && rd.messages.length <= 4);
});

test('normalize：按 agy 报过的配置项认模型与思考档，认不出的丢掉并说明', () => {
  const save = testClient.lastCatalog;
  try {
    testClient.lastCatalog = { configOptions: [
      { id: 'model', options: [{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }, { value: 'claude-x', name: 'Claude X' }] },
      { id: 'thought_level', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ] };
    assert.deepEqual(agyCollabDriver.normalize(ctx, { model: 'Gemini 3 Pro', effort: 'HIGH' }), { model: 'gemini-3-pro', effort: 'high' });
    const n = agyCollabDriver.normalize(ctx, { model: 'gpt-9', effort: 'max' });
    assert.equal(n.model, undefined);
    assert.equal(n.effort, undefined);
    assert.match(n.note, /不认 model「gpt-9」/);
    assert.match(n.note, /不认 effort「max」/);
    assert.deepEqual(agyCollabDriver.normalize(ctx, {}), { model: undefined, effort: undefined });
    // 思考档的可选集随模型变（目录里只有最近那个模型的）：静态表里有的档也认，目标模型给不给由开会话 / configure 时把关（12-13）
    assert.equal(agyCollabDriver.normalize(ctx, { effort: 'XHigh' }).effort, 'xhigh');
    testClient.lastCatalog = null;
    assert.deepEqual(agyCollabDriver.normalize(ctx, { model: 'whatever' }), { model: 'whatever', effort: undefined }, '还没拿到目录时原样交给 agy');
  } finally { testClient.lastCatalog = save; }
});

test('state：后台监视挂的被动轮（本体已说完）、后台真在干活时是 background——不算能插话的在跑轮，但父会话要等它（集成修补 E1）', () => {
  const sid = randomUUID();
  const passive = fakeGen(sid, { backgroundWake: true, userText: '' });
  setCurrentGen(genKey, passive);
  const m = _putMonitorForTest(ctx, sid, { passiveGen: passive, bgActive: true, bgBusy: true, bgEnteredAt: Date.now() });
  try {
    assert.equal(agyCollabDriver.state(ctx, sid), 'background');
    // 被动轮挂着、后台却只剩不会结束的常驻任务（backgroundBusy 为假）：不算（整分支审查 M1）
    m.mon.bgBusy = false;
    assert.equal(agyCollabDriver.state(ctx, sid), 'idle');
    passive.backgroundWake = false;
    assert.equal(agyCollabDriver.state(ctx, sid), 'working');
  } finally { m.drop(); passive.done = true; clearCurrentGenIfMatches(genKey, passive); }
});

test('M1：background 只算「后台真的还在干活」——常驻任务不算、10 分钟封顶；由真变假、被动轮收尾、监视器撤掉时告诉内核 familyAgentSettled', () => {
  const calls = [];
  _setSettledForTest((c, agent, sid) => calls.push([c?.key, agent, sid]));
  const sid = randomUUID();
  const t0 = Date.now();
  const m = _putMonitorForTest(ctx, sid, { bgActive: true, bgBusy: true, bgEnteredAt: t0, client: { hasActiveTurn: () => false } });
  try {
    // 后台真在干活：background；本体在跑时不算后台
    assert.equal(agyCollabDriver.state(ctx, sid), 'background');
    m.mon.client = { hasActiveTurn: () => true };
    assert.equal(backgroundWorking(ctx.key, sid), false);
    m.mon.client = { hasActiveTurn: () => false };
    // 只剩 dev server 这类常驻任务（界面上还显示「后台在跑」，但 backgroundBusy 为假）：idle
    m.mon.bgBusy = false;
    assert.equal(agyCollabDriver.state(ctx, sid), 'idle');
    m.mon.bgBusy = true;
    // 封顶：从进入后台起满 10 分钟一律 idle（缺省 10 分钟；测试里换短）
    assert.equal(backgroundWorking(ctx.key, sid, t0 + 9 * 60_000), true);
    assert.equal(backgroundWorking(ctx.key, sid, t0 + 10 * 60_000), false);
    setCollabBgCapForTest(1000);
    assert.equal(backgroundWorking(ctx.key, sid, t0 + 999), true);
    assert.equal(backgroundWorking(ctx.key, sid, t0 + 1000), false);
    setCollabBgCapForTest(null);

    // 状态由「在干活」变「不算」才说一声，参数是 (ctx, 'agy', sid)；一直不算、一直在算都不说
    m.recheck(t0 + 1);
    assert.deepEqual(calls, []);
    m.mon.bgBusy = false;
    m.recheck(t0 + 2);
    assert.deepEqual(calls, [[ctx.key, 'agy', sid]]);
    m.recheck(t0 + 3);
    assert.equal(calls.length, 1, '幂等：已经不算了就不再说');
    // 到了封顶也算「变回空闲」
    m.mon.bgBusy = true;
    m.recheck(t0 + 4);
    m.recheck(t0 + 11 * 60_000);
    assert.equal(calls.length, 2);

    // 被动轮收尾（没有正文也说）
    const passive = fakeGen(sid, { backgroundWake: true, userText: '' });
    m.mon.passiveGen = passive;
    m.mon.client = { hasActiveTurn: () => false, historyUpdates: new Map(), dataDir: '' };
    assert.equal(finishPassiveGenForSession(ctx.key, sid), true);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], [ctx.key, 'agy', sid]);

    // 监视器撤掉时它还算在干活：说一声；不算的撤掉不说
    m.mon.bgBusy = true;
    m.mon.bgEnteredAt = Date.now();
    m.recheck();
    assert.equal(calls.length, 3);
    stopSubagentMonitor(ctx.key, sid);
    assert.equal(calls.length, 4);
    const m2 = _putMonitorForTest(ctx, randomUUID(), { bgActive: true, bgBusy: false });
    stopSubagentMonitor(ctx.key, m2.mon.sessionId);
    assert.equal(calls.length, 4);

    // 内核还没有 familyAgentSettled 时：不报错
    _setSettledForTest(null);
    const m3 = _putMonitorForTest(ctx, randomUUID(), { bgActive: true, bgBusy: true, bgEnteredAt: Date.now(), client: { hasActiveTurn: () => false } });
    m3.recheck();
    m3.mon.bgBusy = false;
    assert.doesNotThrow(() => m3.recheck());
    m3.drop();
  } finally { _setSettledForTest(null); setCollabBgCapForTest(null); m.drop(); }
});

test('M2：协作空间里开着「先问我」时，派活 / 发消息完全放行也一定上卡、不给「始终允许」；空间外完全放行照旧自动放行', async () => {
  // 纯函数：哪些算派活 / 发消息，哪些选项算「始终允许」
  const tc = (name, args = {}) => ({ name: 'mcp_bridge_' + name, args });
  for (const t of [tc('sessions', { action: 'start' }), tc('sessions', { action: 'send' }), tc('start_session'), tc('send_message'), tc('call', { op: 'chat.send' })]) assert.equal(isCollabAskTool(t), true, JSON.stringify(t));
  for (const t of [tc('sessions', { action: 'list' }), tc('call', { op: 'sessions.list' }), tc('pr_bind'), { name: 'run_command', args: {} }]) assert.equal(isCollabAskTool(t), false, JSON.stringify(t));
  assert.equal(isAlwaysAllowOption({ optionId: 'x', kind: 'allow_always' }), true);
  assert.equal(isAlwaysAllowOption({ optionId: 'allow_always_session', kind: 'allow_once' }), true);
  assert.equal(isAlwaysAllowOption({ optionId: 'allow', kind: 'allow_once' }), false);
  assert.equal(isAlwaysAllowOption({ optionId: 'reject_always', kind: 'reject_always' }), false);

  // 空间外 + 完全放行：照旧自动放行（不弹卡）
  const outside = await agyChat('[PERM] [PERM_SESSIONS] [PERM_ALWAYS] 开个会话', { mode: 'bypass' });
  await outside.done;
  assert.equal(outside.frames.some((f) => f.type === 'permission'), false, '空间外完全放行不弹卡');
  assert.match(outside.frames.find((f) => f.type === 'done').result, /perm=allow/);

  // 空间内 + 先问我 + 完全放行：上卡，且没有「始终允许」
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: true, askFirst: true });
  try {
    const inside = await agyChat('[PERM] [PERM_SESSIONS] [PERM_ALWAYS] 开个会话', { cwd: spaceDir, mode: 'bypass' });
    const perm = await waitFor(() => inside.frames.find((f) => f.type === 'permission'));
    assert.equal(perm.toolCall?.name, 'mcp_bridge_sessions');
    assert.deepEqual(perm.options.map((o) => o.optionId), ['allow', 'deny'], '去掉了「始终允许」');
    await fetch(`${BASE}/api/agy/permission`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ requestId: perm.requestId, allow: true }) });
    await inside.done;
    assert.match(inside.frames.find((f) => f.type === 'done').result, /perm=allow/);

    // 空间内但关了「先问我」+ 完全放行：照旧自动放行
    await sleep(20);
    setSpace(ctx, { path: spaceDir, on: true, askFirst: false });
    const loose = await agyChat('[PERM] [PERM_SESSIONS] [PERM_ALWAYS] 开个会话', { cwd: spaceDir, mode: 'bypass' });
    await loose.done;
    assert.equal(loose.frames.some((f) => f.type === 'permission'), false);
  } finally { await sleep(20); setSpace(ctx, { path: spaceDir, on: false }); }
});

test('端到端（内核 + 真 agy 驱动 + 假 ACP）：Claude 会话经 openSessionFor 开 agy 会话 → 登记父子 → 这一轮收工汇报进父会话收件箱', async () => {
  fam._resetFamily();
  const parent = randomUUID();
  const r = await fam.openSessionFor(ctx, null, { agent: 'claude', sid: parent, cwd: vaultDir, title: 'Claude 父会话' }, { agent: 'agy', title: '让 agy 查一下', prompt: '查查看', background: '' });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.id, '假 ACP 挂载快，20 秒内拿到 id');
  assert.match(r.callId, /^call_[0-9a-f]{8}$/);
  const link = fam.familyLink(ctx, r.id);
  assert.deepEqual([link.parent, link.agent, link.call], [parent, 'agy', r.callId]);
  const g = findGenBySession(genKey, r.id);
  assert.deepEqual(g.family.calls, [r.callId]);
  assert.match(g.userText, /<session-message [^>]*agent="claude"[^>]*call="call_/);
  await g.settled;
  // 前端第二批 S2：内核派活时起的标题就是链接上的标题，也记进了这个会话的元数据；这一轮假 agy 自己起的名字盖不掉它
  const { getSessionMeta } = await import('./sessions.mjs');
  assert.equal(link.title, '让 agy 查一下');
  assert.equal(getSessionMeta(ctx.agyDir, r.id).familyTitle, '让 agy 查一下');
  assert.equal(agyCollabDriver.title(ctx, r.id), '让 agy 查一下');
  await sleep(50);
  const inbox = fam._inbox(ctx.key, parent);
  assert.equal(inbox.length, 1);
  assert.deepEqual([inbox[0].kind, inbox[0].from, inbox[0].fromAgent, inbox[0].status, inbox[0].call], ['note', r.id, 'agy', 'done', r.callId]);
  assert.match(inbox[0].text, /model=/);
  assert.equal(callById(ctx, r.callId).state, 'done');
  fam._resetFamily();   // 别让它 1.5 秒后真去唤醒 Claude 父会话
});

test('集成修补 E1：被派出去的 agy 会话本体说完（后台还在跑）→ 父会话等着；被动轮收尾接上上一轮的 family，真结果再汇报一次', async () => {
  fam._resetFamily();
  const parent = randomUUID();
  const sid = randomUUID();
  fam.addLink(ctx, sid, { parent, title: '让 agy 查', name: 'agy-kid', agent: 'agy' });
  // 内核派的那一轮收尾（同 agents/agy.mjs 收尾时 collab.mjs 的钩子）：只说了「后台开工了」
  fam.familyAgentTurnEnded(ctx, 'agy', fakeGen(sid, { family: { origin: { kind: 'spawn', from: [parent] } } }), { status: 'done', text: '已经在后台开工了' });
  assert.equal(fam._inbox(ctx.key, parent).length, 1);
  // 本体说完、后台还在跑：driver 报 background，父会话那边的「子会话都停下」不成立；相关会话里照「在干活」显示
  const passive = fakeGen(sid, { backgroundWake: true, userText: '' });
  setCurrentGen(genKey, passive);
  const m = _putMonitorForTest(ctx, sid, { passiveGen: passive, bgActive: true, bgBusy: true, bgEnteredAt: Date.now() });
  try {
    assert.equal(agyCollabDriver.state(ctx, sid), 'background');
    const f = await fam.linkedSessions(ctx, parent, {});
    assert.deepEqual([f.children[0].state, f.children[0].background], ['working', true]);
    // 被动轮收尾（agy 自己接着干完）：按自动续跑交给内核，接上上一轮的 family → 又一条汇报
    passive.done = true;
    runAgyPassiveEndHooks(ctx, passive, { status: 'completed', text: '查完了：真结果' });
  } finally { m.drop(); passive.done = true; clearCurrentGenIfMatches(genKey, passive); }
  const box = fam._inbox(ctx.key, parent);
  assert.deepEqual(box.map((x) => x.text), ['已经在后台开工了', '查完了：真结果']);
  assert.equal(box[1].fromAgent, 'agy');
});

test('集成修补 E5：relayText = 两句前缀 + 空行 + 措辞改写（spawn 与 chat.send 新开会话共用），不改写信封属性', () => {
  const env = messageBlock({ from: randomUUID(), fromName: 'n', fromTitle: 't', relation: 'linked', text: '看完用 mcp__sessions__list_sessions', call: 'call_0000000b', fromAgent: 'claude' }, 'abcdef012345', 'agy');
  const out = agyCollabDriver.relayText(env);
  assert.equal(out, `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${agyWording(env)}`);
  assert.ok(out.includes('call="call_0000000b"'));
});

test('M2 跟进：strict 时插件审批策略说「放行」当作没表态、照样上卡（没有「始终允许」）；说「拒」照旧拒；strict 为假时插件放行照旧', () => {
  const c = new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd-route'), logFile: null, env: { ...process.env } });
  const sent = [];
  c._send = (msg) => sent.push(msg);
  const sid = randomUUID();
  const cards = [];
  const resolved = [];
  const turn = { done: false, aborted: false, collabStrict: true, collabAskFirst: true, permissionTimeoutMs: 0, onPermission: (p) => cards.push(p), onPermissionResolved: (e) => resolved.push(e) };
  c.turns.set(sid, turn);
  const payload = () => ({
    sessionId: sid,
    toolCall: { name: 'mcp_bridge_sessions', args: { action: 'start' }, toolCallId: 'tc1' },
    options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }],
  });
  try {
    // strict + 插件放行：不自动放行，上卡，卡上没有「始终允许」
    c._routePermission(1, payload(), { rawSid: sid, rootSid: sid, key: 'k1', verdict: { behavior: 'allow' } });
    assert.equal(sent.length, 0, '没替用户点允许');
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].options.map((o) => o.optionId), ['allow', 'deny']);
    // strict + 插件拒：照旧拒
    c._routePermission(2, payload(), { rawSid: sid, rootSid: sid, key: 'k2', verdict: { behavior: 'deny' } });
    assert.deepEqual(sent.at(-1), { id: 2, result: { outcome: { outcome: 'selected', optionId: 'deny' } } });
    // strict + 插件 ask：照旧上卡
    c._routePermission(3, payload(), { rawSid: sid, rootSid: sid, key: 'k3', verdict: { behavior: 'ask' } });
    assert.equal(cards.length, 2);
    // 不是派活 / 发消息的工具：strict 不管，插件放行照旧
    c._routePermission(4, { ...payload(), toolCall: { name: 'mcp_bridge_sessions', args: { action: 'list' }, toolCallId: 'tc4' } }, { rawSid: sid, rootSid: sid, key: 'k4', verdict: { behavior: 'allow' } });
    assert.deepEqual(sent.at(-1), { id: 4, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    // strict 为假：插件放行与原来一字不差（直接放行）
    turn.collabStrict = false;
    c._routePermission(5, payload(), { rawSid: sid, rootSid: sid, key: 'k5', verdict: { behavior: 'allow' } });
    assert.deepEqual(sent.at(-1), { id: 5, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    assert.equal(cards.length, 2);
  } finally {
    for (const e of c.pendingPermissions.values()) clearTimeout(e.timer);
    c.pendingPermissions.clear();
    c.turns.clear();
  }
});

test('约定 ①（整分支审查 K1）：exists——这个身份有元数据、没删的会话为 true；正在跑的为 true；不存在的为 false', () => {
  const sid = randomUUID();
  assert.equal(agyCollabDriver.exists(ctx, sid), false);
  const g = fakeGen(sid);
  setCurrentGen(genKey, g);
  try { assert.equal(agyCollabDriver.exists(ctx, sid), true, '正在跑'); } finally { g.done = true; clearCurrentGenIfMatches(genKey, g); }
  assert.equal(agyCollabDriver.exists({ ...ctx, kind: 'user' }, sid), false, '没有 agy 的身份');
});

test('R1：strict 时去掉「始终允许」后一个允许项都不剩（agy 只给始终允许和拒绝）→ 保留原选项，卡上仍能批', async () => {
  // 纯 _routePermission：只给 allow_always + reject
  const c = new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd-r1'), logFile: null, env: { ...process.env } });
  c._send = () => {};
  const sid = randomUUID();
  const cards = [];
  c.turns.set(sid, { done: false, aborted: false, collabStrict: true, collabAskFirst: true, permissionTimeoutMs: 0, onPermission: (p) => cards.push(p), onPermissionResolved() {} });
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    c._routePermission(1, { sessionId: sid, toolCall: { name: 'mcp_bridge_sessions', args: { action: 'send' }, toolCallId: 't1' }, options: [{ optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] }, { rawSid: sid, rootSid: sid, key: 'r1', verdict: null });
    assert.deepEqual(cards[0].options.map((o) => o.optionId), ['allow_always', 'deny'], '没有别的允许项时不去掉');
    assert.ok(warned.some((w) => /mcp_bridge_sessions/.test(w) && /allow_always:allow_always/.test(w)), '记一行日志：哪个工具、给了哪些选项');
    // 有「允许一次」时照旧去掉「始终允许」
    c._routePermission(2, { sessionId: sid, toolCall: { name: 'mcp_bridge_sessions', args: { action: 'send' }, toolCallId: 't2' }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] }, { rawSid: sid, rootSid: sid, key: 'r2', verdict: null });
    assert.deepEqual(cards[1].options.map((o) => o.optionId), ['allow', 'deny']);
  } finally {
    console.warn = warn;
    for (const e of c.pendingPermissions.values()) clearTimeout(e.timer);
    c.pendingPermissions.clear();
    c.turns.clear();
  }

  // 接到假 ACP：协作空间 + 先问我 + 只给始终允许和拒绝 → 卡上留着「始终允许」，点了能往下走
  await sleep(20);
  setSpace(ctx, { path: spaceDir, on: true, askFirst: true });
  try {
    const run = await agyChat('[PERM] [PERM_SESSIONS] [PERM_ONLY_ALWAYS] 开个会话', { cwd: spaceDir });
    const perm = await waitFor(() => run.frames.find((f) => f.type === 'permission'));
    assert.deepEqual(perm.options.map((o) => o.optionId), ['allow_always', 'deny']);
    await fetch(`${BASE}/api/agy/permission`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ requestId: perm.requestId, optionId: 'allow_always' }) });
    await run.done;
    assert.match(run.frames.find((f) => f.type === 'done').result, /perm=allow_always/);
  } finally { await sleep(20); setSpace(ctx, { path: spaceDir, on: false }); }
});

test('R2：新主轮一开工就把封顶起算时刻与「后台在干活」清零——不等轮询碰巧遇上；被动轮不清', async () => {
  const calls = [];
  _setSettledForTest((c, agent, sid) => calls.push(sid));
  const sid = randomUUID();
  const t0 = Date.now() - 9 * 60_000;   // 已经在后台待了 9 分钟
  const m = _putMonitorForTest(ctx, sid, { bgActive: true, bgBusy: true, bgEnteredAt: t0, collabBg: true, client: { hasActiveTurn: () => false } });
  try {
    assert.equal(backgroundWorking(ctx.key, sid, t0 + 9 * 60_000 + 30_000), true);
    // 被动轮（后台监视挂的）不是主轮：不动
    m.mon.passiveGen = fakeGen(sid, { backgroundWake: true, userText: '' });
    assert.equal(m.mon.bgEnteredAt, t0);
    m.mon.passiveGen = null;
    // 主轮开工（直接调）：清零，且不说 settled（主轮在跑，收尾时内核自己会判）
    noteMainTurnStarted(ctx.key, sid);
    assert.deepEqual([m.mon.bgEnteredAt, m.mon.collabBg], [0, false]);
    assert.equal(calls.length, 0);
    // 下一段后台重新起算：完整 10 分钟
    m.recheck();
    const t1 = Date.now();
    m.mon.bgEnteredAt = t1;
    assert.equal(backgroundWorking(ctx.key, sid, t1 + 9 * 60_000), true);
    noteMainTurnStarted(ctx.key, randomUUID());   // 没有监视器的会话：什么都不做
  } finally { _setSettledForTest(null); m.drop(); }

  // 接到 runAgyChat：一轮开工（不到 2 秒、轮询可能根本碰不上）就清零
  const s = await agyChat('先建个会话');
  await s.done;
  const m2 = _putMonitorForTest(ctx, s.sid, { bgActive: true, bgBusy: true, bgEnteredAt: Date.now() - 9 * 60_000, collabBg: true, client: { hasActiveTurn: () => false } });
  try {
    const again = await agyChat('再来一轮', { sessionId: s.sid });
    assert.deepEqual([m2.mon.bgEnteredAt, m2.mon.collabBg], [0, false], '开工时已清零');
    await again.done;
  } finally { m2.drop(); }
});

// ── 12-13：父会话管自己开的子会话——驱动 configure、会话工具 configure_session / stop_session ──
test('驱动 configure（真 agy + 假 ACP）：挂着的会话经 set_config_option 当场设、记进侧车表；只换模型保留思考档；模型没有思考档照实说；回默认；没挂着的只记下（含排着的消息）；在跑补一帧 config', async () => {
  const { getSessionMeta, noteSessionMeta } = await import('./sessions.mjs');
  const { loadAgySettings } = await import('./settings.mjs');
  const { enqueue, takeNext } = await import('./queue.mjs');
  const { busTap } = await import('@bridge/core/runtime/bus.mjs');
  const { extractConfigSummary } = await import('./events.mjs');
  const live = (sid) => extractConfigSummary(testClient.getMountedSnapshot(sid)?.configOptions || []);
  const bus = [];
  const offTap = busTap((k, ev) => { if (ev && ev.type === 'agy.bg_update' && ev.why === 'config') bus.push({ k, ev }); });
  _resetQueuesForTest();
  try {
    const s = await agyChat('第一轮');
    await s.done;
    assert.ok(testClient.getMountedSnapshot(s.sid), '跑完一轮后会话还挂着');

    // 两样都给：当场对会话设，侧车表记下，空闲时发总线 agy.bg_update(why:config) 让开着它的设备对账
    const r1 = await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-4-hydrogen', effort: 'xhigh' });
    assert.equal(r1.ok, true, r1.reason);
    assert.equal(r1.applied, 'next');
    assert.equal(r1.model, 'gemini-4-hydrogen');
    assert.equal(r1.effort, 'xhigh');
    assert.deepEqual([live(s.sid).model, live(s.sid).thoughtLevel], ['gemini-4-hydrogen', 'xhigh']);
    assert.equal(getSessionMeta(ctx.agyDir, s.sid).config.model, 'gemini-4-hydrogen');
    assert.equal(getSessionMeta(ctx.agyDir, s.sid).config.thought_level, 'xhigh');
    assert.ok(bus.some((b) => b.k === ctx.key && b.ev.sessionId === s.sid), '空闲会话：总线 agy.bg_update(why:config)');

    // 只换模型：原来的思考档新模型还提供就留着；新模型不提供原来的档照实说
    await agyCollabDriver.configure(ctx, s.sid, { effort: 'high' });
    const r2 = await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-3.8-flash' });
    assert.equal(r2.ok, true, r2.reason);
    assert.deepEqual([r2.model, r2.effort], ['gemini-3.8-flash', 'high']);
    assert.equal(live(s.sid).thoughtLevel, 'high');
    await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-4-hydrogen', effort: 'xhigh' });
    const r2b = await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-3.8-flash' });
    assert.equal(r2b.ok, true, r2b.reason);
    assert.match(r2b.note, /新模型不提供原来的思考档「xhigh」/);

    // 模型没有思考档：模型照换，effort 没设、照实说
    const r3 = await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-pro-orchestrator-neon', effort: 'high' });
    assert.equal(r3.ok, true, r3.reason);
    assert.equal(live(s.sid).model, 'gemini-pro-orchestrator-neon');
    assert.match(r3.note, /没有思考档，effort 没有设/);

    // null = 回到 Antigravity 设置里的默认
    const def = loadAgySettings(ctx.agyDir);
    const r4 = await agyCollabDriver.configure(ctx, s.sid, { model: null, effort: null });
    assert.equal(r4.ok, true, r4.reason);
    assert.equal(r4.model, def.defaultModel);
    assert.equal(live(s.sid).model, def.defaultModel);
    assert.match(r4.note, /model 回到默认/);
    await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-4-carbon', effort: 'medium' });

    // 没挂着的会话：不去挂载，只记进侧车表；排着的消息一并换；下一轮按它开
    const cold = randomUUID();
    noteSessionMeta(ctx.agyDir, cold, { cwd: vaultDir, title: '冷会话', config: { model: 'gemini-4-carbon', thought_level: 'low' } });
    enqueue(genKey, cold, { text: '排着的', opts: { model: 'gemini-4-carbon', thoughtLevel: 'low' } });
    const r5 = await agyCollabDriver.configure(ctx, cold, { model: 'gemini-4-hydrogen' });
    assert.equal(r5.ok, true, r5.reason);
    assert.equal(r5.applied, 'next');
    assert.equal(r5.model, 'gemini-4-hydrogen');
    assert.equal(r5.effort, undefined, '没挂着、只换模型：不报思考档');
    assert.equal(testClient.getMountedSnapshot(cold), null, '不为改设置去挂载');
    assert.deepEqual(getSessionMeta(ctx.agyDir, cold).config, { model: 'gemini-4-hydrogen', thought_level: 'low' });
    assert.deepEqual(takeNext(genKey, cold).opts, { model: 'gemini-4-hydrogen', thoughtLevel: 'low' });

    // 在跑：照样对会话设，回 'next' 并说明；这一轮的流里补一帧 config（开着它的设备选择器跟上）
    const slow = await agyChat('[SLOW] 慢轮', { sessionId: s.sid });
    await sleep(80);
    bus.length = 0;
    const r6 = await agyCollabDriver.configure(ctx, s.sid, { effort: 'low' });
    assert.equal(r6.ok, true, r6.reason);
    assert.equal(r6.applied, 'next');
    assert.match(r6.note, /它正在跑/);
    assert.equal(live(s.sid).thoughtLevel, 'low');
    await sleep(30);
    assert.ok(slow.frames.some((f) => f.type === 'config' && f.thoughtLevel === 'low'), '流里有新的 config 帧');
    assert.equal(bus.length, 0, '在跑时走流、不发总线');
    await agyCollabDriver.stop(ctx, s.sid);
    await slow.done;

    // 拒：不是 agy 的 id、删掉的会话、没有这个会话、没开 agy、什么都没给
    assert.equal((await agyCollabDriver.configure(ctx, 'not-an-id', { model: 'x' })).ok, false);
    const gone = randomUUID();
    noteSessionMeta(ctx.agyDir, gone, { cwd: vaultDir });
    const { markSessionDeleted } = await import('./sessions.mjs');
    markSessionDeleted(ctx.agyDir, gone);
    assert.match((await agyCollabDriver.configure(ctx, gone, { model: 'gemini-4-carbon' })).reason, /已经删除/);
    assert.match((await agyCollabDriver.configure(ctx, randomUUID(), { model: 'gemini-4-carbon' })).reason, /找不到这个 Antigravity 会话/);
    assert.equal((await agyCollabDriver.configure({ ...ctx, kind: 'user' }, s.sid, { model: 'gemini-4-carbon' })).ok, false);
    assert.match((await agyCollabDriver.configure(ctx, s.sid, {})).reason, /没有要改的/);
  } finally { offTap(); _resetQueuesForTest(); }
});

test('会话工具 configure_session / stop_session（经内核管会话）：改自己开的 agy 子会话、认不出的写法照实拒、认不出的目标照实拒、"default" 回默认；停在跑的与空闲的；免审批卡', async () => {
  fam._resetFamily();
  hub._clearHubCacheForTest();
  try {
    const child = await agyChat('子会话第一轮');
    await child.done;
    const parent = randomUUID();
    const gen = fakeGen(parent);
    fam.addLink(ctx, child.sid, { parent, parentTitle: '父', title: '子任务', name: 'kid', kind: 'fresh', agent: 'agy', parentAgent: 'agy' });
    const target = await hub.resolveHubTool(ctx, {}, 'sessions');
    const call = (args) => hub.callHubTool(ctx, gen, target, args);

    // 名字照 agy 报的选项认（大小写、显示名都行）
    const ok = await call({ action: 'configure', to: 'kid', model: 'Gemini 4 Hydrogen', effort: 'XHigh' });
    assert.ok(!ok.isError, textOf(ok));
    assert.match(textOf(ok), /已把 Antigravity 子会话「子任务」改成：模型 [^（]*（gemini-4-hydrogen）、推理强度 xhigh。它下一轮开跑时生效/);
    assert.match(textOf(ok), /sessions\(action:"send"\)/);
    assert.equal(testClient.getMountedSnapshot(child.sid).configOptions.find((c) => c.id === 'model').currentValue, 'gemini-4-hydrogen');

    // 认不出的写法：什么都没改
    const bad = await call({ action: 'configure', to: 'kid', model: 'gpt-9' });
    assert.equal(bad.isError, true);
    assert.match(textOf(bad), /没有改：Antigravity 不认 model「gpt-9」.*什么都没改/);
    const badE = await call({ action: 'configure', to: 'kid', effort: 'max' });
    assert.equal(badE.isError, true);
    assert.match(textOf(badE), /不认 effort「max」/);
    // 什么都没给
    // 只给 to：列出它能改什么（四家同一份会话信息）
    assert.match(textOf(await call({ action: 'configure', to: 'kid' })), /能改的设置[^]*permission_mode（权限模式）/);
    // "default" = 回到默认
    const { loadAgySettings } = await import('./settings.mjs');
    const def = await call({ action: 'configure', to: 'kid', effort: 'default' });
    assert.ok(!def.isError, textOf(def));
    assert.match(textOf(def), new RegExp(`推理强度 [^（]*（${loadAgySettings(ctx.agyDir).defaultThoughtLevel}）`));

    // 和发起方没有往来、又没按 <agent>:<id> 点名的（别人的子会话、没登记的）：认不出，照实拒并指路
    const other = randomUUID();
    fam.addLink(ctx, other, { parent: randomUUID(), parentTitle: '别人', title: '别人的', name: 'theirs', kind: 'fresh', agent: 'agy' });
    for (const to of [other, 'theirs', 'nobody']) {
      const r = await call({ action: 'configure', to, model: 'gemini-4-carbon' });
      assert.equal(r.isError, true, to);
      assert.match(textOf(r), /找不到会话/, to);
      assert.match(textOf(r), /sessions\(action:"list"\)/, '内核文案里的 list_sessions 改成 agy 这边的名字');
      const st = await call({ action: 'stop', to });
      assert.equal(st.isError, true, to);
      assert.match(textOf(st), /找不到会话/, to);
    }

    // stop：空闲 → 不用停；在跑 → 停下这一轮
    assert.match(textOf(await call({ action: 'stop', to: 'kid' })), /Antigravity 子会话「子任务」现在没在跑，不用停/);
    const slow = await agyChat('[SLOW] 子会话慢轮', { sessionId: child.sid });
    await sleep(80);
    const st = await call({ action: 'stop', to: 'kid' });
    assert.ok(!st.isError, textOf(st));
    assert.match(textOf(st), /已停下 Antigravity 子会话「子任务」这一轮/);
    await slow.done;
    assert.equal(agyCollabDriver.state(ctx, child.sid), 'idle');

    // Claude 子会话（没在跑）：经内核照样认得
    const claudeKid = randomUUID();
    fam.addLink(ctx, claudeKid, { parent, parentTitle: '父', title: 'Claude 活', name: 'ck', kind: 'fresh' });
    assert.match(textOf(await call({ action: 'stop', to: 'ck' })), /Claude 子会话「Claude 活」现在没在跑，不用停/);

    // 审批：只动自己派出去的活，免卡（协作空间里「先问我」也不算派活 / 发消息）
    for (const a of ['configure', 'stop']) {
      assert.equal(bridgeToolAutoAllow({ name: 'mcp_bridge_sessions', args: { action: a, to: 'kid' } }), true, a);
      assert.equal(isCollabAskTool({ name: 'mcp_bridge_sessions', args: { action: a, to: 'kid' } }), false, a);
    }
    // 措辞：照 Claude 写的工具名换成 agy 这边的
    assert.equal(agyWording('用 mcp__sessions__configure_session 改，mcp__sessions__stop_session 停'), '用 sessions(action:"configure") 改，sessions(action:"stop") 停');
    assert.equal(agyWording('不必停掉重开，用 configure_session'), '不必停掉重开，用 sessions(action:"configure")');
  } finally { hub._clearHubCacheForTest(); fam._resetFamily(); }
});

test('会话侧车表读坏：会话树里的会话不当成删了，delete 仍要用户点头；彻底删除过的（有墓碑）不问就移出', async () => {
  const { noteSessionMeta, markSessionDeleted } = await import('./sessions.mjs');
  const sid = randomUUID(), kid = randomUUID();
  noteSessionMeta(ctx.agyDir, sid, { title: '子', cwd: vaultDir });
  fam.addLink(ctx, sid, { parent: randomUUID(), title: '子', agent: 'agy' });
  fam.addLink(ctx, kid, { parent: sid, title: '孙', parentAgent: 'agy' });
  const file = path.join(ctx.agyDir, 'sessions-meta.json');
  const good = readFileSync(file);
  let asked = 0;
  const del = () => fam.manageSession(ctx, 'agy', sid, 'delete', {}, { confirm: async () => { asked++; return false; } });
  try {
    // 读坏之后有别的会话写过一笔，表就变成读得出来、只是少了它
    for (const bad of ['{坏', '{"sessions":{}}']) {
      writeFileSync(file, bad);
      assert.equal(agyCollabDriver.exists(ctx, sid), false, '前提：回的是明确的 false');
      asked = 0;
      assert.deepEqual([(await del()).code, asked], ['declined', 1]);
      assert.ok(fam.familyLink(ctx, sid) && fam.familyLink(ctx, kid));
    }
  } finally { writeFileSync(file, good); }
  markSessionDeleted(ctx.agyDir, sid);
  assert.deepEqual([(await del()).ok, asked], [true, 1]);
  assert.equal(fam.familyLink(ctx, sid), null);
});
