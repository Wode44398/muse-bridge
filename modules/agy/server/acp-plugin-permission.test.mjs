// 插件审批策略管到 agy（八期）：ACP 客户端在自动放行（含完全放行）之前先问这一轮的 permissionPolicy。
// 'ask' → 完全放行也弹卡；'deny' → 直接拒；'allow' → 直接放；没表态 → 原口径。另验 makeAgyPermissionPolicy 接到核心的 agents:['agy'] 策略。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.join(HERE, 'testing', 'fake-acp-agent.mjs');

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-plugin-perm-'));
const projectDir = path.join(tmp, 'proj');
const stateFile = path.join(tmp, 'state.json');
mkdirSync(projectDir, { recursive: true });

process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');
process.env.BRIDGE_PLUGINS_STATE = path.join(tmp, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(tmp, 'plugins');
process.env.AGY_BIN = FAKE_AGENT;
process.env.FAKE_ACP_STATE_FILE = stateFile;

const { AcpClient } = await import('./acp/client.mjs');
const { makeAgyPermissionPolicy } = await import('./plugin-permission.mjs');
const { kernel } = await import('@bridge/core/plugins/state.mjs');
const { installMixins } = await import('@bridge/core/plugins/host.mjs');
const CT = await import('@bridge/core/plugins/claude-tools.mjs');

const client = new AcpClient({ daemonCwd: path.join(tmp, 'daemon'), logFile: null, env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile } });
// 核心插件内核 / 上游代理留着常驻句柄：断言都跑完了，不等它们
after(() => { client.shutdown(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} setTimeout(() => process.exit(process.exitCode || 0), 200); });

const HOST = { kind: 'admin', key: 'admin', sandbox: false, cwd: tmp };
const seen = [];
let verdict = 'ask';
installMixins();
await kernel.start();
await kernel.register({
  id: 'perm-agy', name: 'perm-agy', source: 'local', dir: tmp, pluginApi: 3,
  load: async () => ({ apply: (ctx) => {
    ctx.claude.permission((view, turn) => {
      seen.push({ tool: view.tool, op: view.input?.op, agent: view.agent, turnAgent: turn.agent, cwd: turn.cwd });
      return view.tool === 'mcp_bridge_call' && view.input?.op === 'chat.send' ? verdict : undefined;
    }, { agents: ['agy'] });
    ctx.claude.permission(() => 'deny');   // 只管 Claude 的：agy 那边不该问到它
  } }),
});
await kernel.setEnabled('perm-agy', true);

async function bypassSession() {
  const snap = await client.createSession({ cwd: projectDir, desiredConfig: { mode: 'bypass' } });
  return snap.sessionId;
}

test('ctx.claude.permission 的 agents：只认 claude / agy；Claude 的审批不问 agents:[agy] 的策略', async () => {
  assert.throws(() => kernel.contextOf('perm-agy').claude.permission(() => {}, { agents: ['codex'] }), /只认 claude \/ agy/);
  seen.length = 0;
  const r = await CT.pluginPermission({ kind: 'chat', ctx: HOST, snap: null, sessionId: 's' }, { tool: 'mcp__bridge__call', input: { op: 'chat.send', args: {} } });
  assert.equal(r.behavior, 'deny', 'Claude 那边是缺省 agents 的那条');
  assert.equal(seen.length, 0);
});

test("完全放行下插件说 'ask'：照样弹卡，批了才放；策略看到 agy 的工具名、参数与会话目录", async () => {
  const sid = await bypassSession();
  verdict = 'ask';
  seen.length = 0;
  let asked = 0;
  const policy = makeAgyPermissionPolicy(HOST, { sessionId: sid, cwd: projectDir }, { cwd: projectDir });
  const t = await client.runPrompt({
    sessionId: sid, cwd: projectDir, promptBlocks: [{ type: 'text', text: '找 Claude [PERM] [PERM_BRIDGE]' }],
    permissionPolicy: policy,
    onPermission: (p) => { asked += 1; setTimeout(() => client.answerPermission(p.requestId, { optionId: 'allow' }), 10); },
  });
  assert.equal(asked, 1, '完全放行也弹了卡');
  assert.match(t.text, /perm=allow/);
  assert.deepEqual(seen[0], { tool: 'mcp_bridge_call', op: 'chat.send', agent: 'agy', turnAgent: 'agy', cwd: projectDir });
});

test("插件说 'deny' 直接拒、'allow' 直接放（都不弹卡）；没表态照完全放行；无人值守的轮 'ask' 按拒绝", async () => {
  const sid = await bypassSession();
  const policy = makeAgyPermissionPolicy(HOST, { sessionId: sid, cwd: projectDir }, { cwd: projectDir });
  const run = (text, pol = policy) => client.runPrompt({ sessionId: sid, cwd: projectDir, promptBlocks: [{ type: 'text', text }], permissionPolicy: pol, onPermission: () => assert.fail('不该弹卡') });
  verdict = 'deny';
  assert.match((await run('发 [PERM] [PERM_BRIDGE]')).text, /perm=deny/);
  verdict = 'allow';
  assert.match((await run('发 [PERM] [PERM_BRIDGE]')).text, /perm=allow/);
  verdict = 'ask';
  assert.match((await run('跑命令 [PERM]')).text, /perm=allow/, '策略没表态（不是 bridge 发消息）：完全放行照旧');
  const wake = makeAgyPermissionPolicy(HOST, { sessionId: sid, cwd: projectDir }, { cwd: projectDir, unattended: true });
  assert.match((await run('后台唤醒 [PERM] [PERM_BRIDGE]', wake)).text, /perm=deny/);
});

test('没有策略（permissionPolicy 不给）：原来的完全放行不变', async () => {
  const sid = await bypassSession();
  const t = await client.runPrompt({ sessionId: sid, cwd: projectDir, promptBlocks: [{ type: 'text', text: '[PERM] [PERM_BRIDGE]' }], onPermission: () => assert.fail('不该弹卡') });
  assert.match(t.text, /perm=allow/);
});

// —— 只能用户本人答的审批（策略回 { ask, userOnly }）——
const ONLY_USER = { ask: true, message: '发消息前请本人过目', userOnly: true };
/** 跑一轮，停在审批卡上：回 { sid, card, done, resolved }，card 在弹卡时兑现（没弹就等这一轮收完得 null）。 */
async function runToCard(text, { sid = null, ...over } = {}) {
  const sessionId = sid || await bypassSession();
  const resolved = [];
  let onCard;
  const shown = new Promise((r) => { onCard = r; });
  const done = client.runPrompt({
    sessionId, cwd: projectDir, promptBlocks: [{ type: 'text', text }],
    permissionPolicy: makeAgyPermissionPolicy(HOST, { sessionId, cwd: projectDir }, { cwd: projectDir }),
    onPermission: (p) => onCard(p), onPermissionResolved: (r) => resolved.push(r), ...over,
  });
  const card = await Promise.race([shown, done.then(() => null)]);
  return { sid: sessionId, card, done, resolved };
}

test('userOnly 卡：完全放行也弹、带插件说明与来源、没有「始终允许」；本人点允许照常放行', async () => {
  verdict = ONLY_USER;
  const r = await runToCard('发 [PERM] [PERM_BRIDGE] [PERM_ALWAYS]');
  assert.ok(r.card, '弹了卡');
  assert.deepEqual([r.card.userOnly, r.card.note, r.card.by], [true, ONLY_USER.message, 'perm-agy']);
  assert.deepEqual(r.card.options.map((o) => o.optionId), ['allow', 'deny']);
  assert.equal(client.answerPermission(r.card.requestId, { optionId: 'allow' }).ok, true);
  assert.match((await r.done).text, /perm=allow/);
});

test('userOnly 卡：不在卡上的选项答不了、卡留着；助手与自动应答一律拒（取消也不行），本人随后照常能答', async () => {
  verdict = ONLY_USER;
  const r = await runToCard('发 [PERM] [PERM_BRIDGE] [PERM_ALWAYS]');
  const id = r.card.requestId;
  const bad = client.answerPermission(id, { optionId: 'allow_always' });
  assert.deepEqual([bad.ok, bad.error], [false, '选项无效'], '从卡上去掉的「始终允许」不能直接按编号答');
  for (const extra of [{ optionId: 'allow' }, { optionId: 'deny' }, { outcome: 'cancelled' }]) {
    assert.deepEqual([client.answerPermission(id, { ...extra, assistant: true })].map((x) => [x.ok, x.code]), [[false, 'user_only']]);
    assert.deepEqual([client.answerPermission(id, { ...extra, auto: true })].map((x) => [x.ok, x.code]), [[false, 'user_only']]);
  }
  assert.ok(client.pendingPermissions.has(id), '卡还在');
  assert.equal(r.resolved.length, 0);
  assert.equal(client.answerPermission(id, { optionId: 'deny' }).ok, true);
  assert.match((await r.done).text, /perm=deny/);
});

test('userOnly 卡：策略标了就是只能本人答，开关那边此刻说「不区分」也不会两个标记并存、放助手进来', async () => {
  verdict = ONLY_USER;
  const r = await runToCard('发 [PERM] [PERM_BRIDGE]', { userOnlyCards: () => false });
  assert.deepEqual([r.card.userOnly, 'anyone' in r.card], [true, false]);
  assert.equal(client.answerPermission(r.card.requestId, { optionId: 'allow', assistant: true }).code, 'user_only');
  assert.equal(client.answerPermission(r.card.requestId, { optionId: 'deny' }).ok, true);
  await r.done;
});

test('卡挂着时切到完全放行：userOnly 的不替用户点，普通 ask 的照旧自动放掉', async () => {
  for (const [v, auto] of [[ONLY_USER, false], ['ask', true]]) {
    verdict = v;
    const snap = await client.createSession({ cwd: projectDir, desiredConfig: { mode: 'default' } });
    const r = await runToCard('发 [PERM] [PERM_BRIDGE]', { sid: snap.sessionId });
    assert.ok(r.card);
    await client.setMode(r.sid, 'bypass', { cwd: projectDir });
    assert.equal(client.pendingPermissions.has(r.card.requestId), !auto);
    if (!auto) client.answerPermission(r.card.requestId, { optionId: 'deny' });
    assert.match((await r.done).text, auto ? /perm=allow/ : /perm=deny/);
  }
});

test('只给了「始终允许」：userOnly 直接按拒绝答复、不弹卡、带说明；普通 ask 照旧弹卡且选项不动', async () => {
  verdict = ONLY_USER;
  const r = await runToCard('发 [PERM] [PERM_BRIDGE] [PERM_ONLY_ALWAYS]');
  assert.equal(r.card, null, '没弹卡');
  assert.match((await r.done).text, /perm=deny/);
  assert.equal(r.resolved.length, 1);
  assert.deepEqual([r.resolved[0].optionId, r.resolved[0].auto, r.resolved[0].reason], ['deny', true, 'Antigravity 未提供单次批准选项，此操作无法执行。']);
  verdict = 'ask';
  const plain = await runToCard('发 [PERM] [PERM_BRIDGE] [PERM_ONLY_ALWAYS]');
  assert.deepEqual(plain.card.options.map((o) => o.optionId), ['allow_always', 'deny']);
  client.answerPermission(plain.card.requestId, { optionId: 'deny' });
  await plain.done;
});

test('userOnly 卡：到时限按取消、不替用户允许；无人值守的轮按拒绝', async () => {
  verdict = ONLY_USER;
  const r = await runToCard('发 [PERM] [PERM_BRIDGE]', { permissionTimeoutMs: 150 });
  assert.ok(r.card);
  assert.doesNotMatch((await r.done).text, /perm=allow/);
  assert.deepEqual(r.resolved.map((x) => x.outcome), ['cancelled']);
  const sid = await bypassSession();
  const w = await runToCard('发 [PERM] [PERM_BRIDGE]', { sid, permissionPolicy: makeAgyPermissionPolicy(HOST, { sessionId: sid, cwd: projectDir }, { cwd: projectDir, unattended: true }) });
  assert.equal(w.card, null);
  assert.match((await w.done).text, /perm=deny/);
});

test('普通 ask 卡一样不变：不带 userOnly 几个字段、「始终允许」在、助手能答', async () => {
  verdict = { ask: true, message: '看一眼' };
  const r = await runToCard('发 [PERM] [PERM_BRIDGE] [PERM_ALWAYS]');
  assert.deepEqual(['userOnly', 'note', 'by'].filter((k) => k in r.card), []);
  assert.deepEqual(r.card.options.map((o) => o.optionId), ['allow', 'allow_always', 'deny']);
  assert.equal(client.answerPermission(r.card.requestId, { optionId: 'allow', assistant: true }).ok, true);
  assert.match((await r.done).text, /perm=allow/);
});

test('策略还没答完就停下这一轮：按拒绝答复 agy——不放行（完全放行也不）、不落成后台审批卡、不再问后面的策略', async () => {
  // 前一条的表态不管是放行、要普通审批还是没表态，停在哪一条上，结果都一样
  const CASES = [
    { name: '停在第一条', answers: ['wait', ONLY_USER], asked: 1 },
    { name: '第一条要普通审批，停在第二条', answers: ['ask', 'wait'], asked: 2 },
    { name: '第一条放行，停在第二条', answers: ['allow', 'wait'], asked: 2 },
    { name: '只有一条表态的，停在它上面', answers: [undefined, 'wait'], asked: 2 },
  ];
  let answers = [];
  let asked = 0;
  let onWait;
  const answer = (i) => () => {
    asked += 1;
    if (answers[i] !== 'wait') return answers[i];
    onWait();
    return new Promise(() => {});
  };
  await kernel.register({ id: 'perm-agy-stop', name: 'perm-agy-stop', source: 'local', dir: tmp, pluginApi: 3,
    load: async () => ({ apply: (ctx) => { for (const i of [0, 1]) ctx.claude.permission(answer(i), { agents: ['agy'], userOnly: true }); } }) });
  await kernel.setEnabled('perm-agy-stop', true);
  verdict = undefined;
  const bgCards = [];
  const sent = [];
  const send = client._send;
  client.setBackgroundHandlers({ onPermission: (p) => { bgCards.push(p); return { handled: true, timeoutMs: 0 }; } });
  client._send = function (msg) { if (msg?.result?.outcome) sent.push(msg.result.outcome); return send.call(this, msg); };
  try {
    for (const mode of ['default', 'bypass']) for (const c of CASES) {
      const label = `${mode}：${c.name}`;
      answers = c.answers; asked = 0; bgCards.length = 0; sent.length = 0;
      const { sessionId: sid } = await client.createSession({ cwd: projectDir, desiredConfig: { mode } });
      const abort = new AbortController();
      const waiting = new Promise((r) => { onWait = r; });
      const done = client.runPrompt({
        sessionId: sid, cwd: projectDir, promptBlocks: [{ type: 'text', text: '发 [PERM] [PERM_BRIDGE]' }], signal: abort.signal,
        permissionPolicy: makeAgyPermissionPolicy(HOST, { sessionId: sid, cwd: projectDir, abort }, { cwd: projectDir }),
        onPermission: () => assert.fail(`${label}：不该弹卡`),
      });
      await waiting;
      abort.abort();
      assert.equal((await done).status, 'interrupted', label);
      for (let i = 0; i < 100 && !sent.length && !bgCards.length; i++) await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(sent, [{ outcome: 'selected', optionId: 'deny' }], label);
      assert.deepEqual([bgCards.length, client.pendingPermissions.size, asked], [0, 0, c.asked], label);
    }
  } finally {
    client._send = send;
    client.setBackgroundHandlers(null);
    for (const id of [...client.pendingPermissions.keys()]) client.answerPermission(id, { outcome: 'cancelled' });
    await kernel.setEnabled('perm-agy-stop', false);
  }
});
