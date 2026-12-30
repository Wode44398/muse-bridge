// Antigravity 协作驱动的管会话钩子（collab/manage.mjs）：settings / configure（含 permission_mode）/ actions / pending / apiHint，
// 以及管会话的审批口径（mcp/approval.mjs needsConsent / isConsentTool、acp/client.mjs 一定上卡）。
// 环境照 collab-write.test.mjs：假 agy（testing/fake-acp-agent.mjs）+ 隔离数据根；管理员 ctx 带临时 configDir。绝不碰真实数据。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.resolve(HERE, '..', 'testing', 'fake-acp-agent.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-manage-hooks-'));
const dataRoot = path.join(tmp, 'data');
const usersRoot = path.join(tmp, 'users');
const vaultDir = path.join(tmp, 'vault');
const agyHome = path.join(tmp, 'agy-home');
const stateFile = path.join(tmp, 'fake-acp-state.json');
for (const d of [path.join(dataRoot, 'agy'), usersRoot, vaultDir, path.join(tmp, 'claude-config'), path.join(agyHome, '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true });
const MASTER = 'agy-manage-hooks-master-token-1234567890';
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({ port: 18997, token: MASTER, vaultPath: vaultDir, usersRoot, features: { multiUser: true } }, null, 2));
process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.BRIDGE_USERS_ROOT = usersRoot;
process.env.VAULT_PATH = vaultDir;
process.env.AGY_HOME_DIR = agyHome;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'studio,codex,dimensio';
process.env.AGY_BIN = FAKE_AGENT;
process.env.AGY_NO_WARMUP = '1';
process.env.FAKE_ACP_STATE_FILE = stateFile;
process.env.BRIDGE_PLUGINS_DIR = path.join(tmp, 'plugins');
process.env.BRIDGE_PLUGINS_STATE = path.join(tmp, 'plugins.json');

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify, contextFor } = await import('@bridge/core/runtime/identity.mjs');
const users = await import('@bridge/core/users.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('../acp/index.mjs');
const { agyCollabDriver } = await import('../collab.mjs');
const { getSessionMeta, noteSessionMeta } = await import('../sessions.mjs');
const { loadAgySettings } = await import('../settings.mjs');
const { extractConfigSummary } = await import('../events.mjs');
const { agyGenKey } = await import('../presence.mjs');
const { enqueue, takeNext, _resetQueuesForTest } = await import('../queue.mjs');
const { needsConsent, isConsentTool, bridgeToolAutoAllow, isCollabAskTool } = await import('../mcp/approval.mjs');
const { AGY_TOOL_FAMILIES, COMPACT_DESC_MAX, expandFamilyCall, mergeFamilies, memberToolName } = await import('../mcp/catalog.mjs');
const { agyWording } = await import('../mcp/wording.mjs');
const { agyStepMeta } = await import('../collab-step.mjs');
const { findGenBySession } = await import('@bridge/core/runtime/gen.mjs');
const fam = await import('@bridge/core/runtime/session-family.mjs');
const hub = await import('../mcp/hub.mjs');
const { answerAgyPermission } = await import('../session-actions.mjs');
const { noteConsentApproval, takeConsentApproval, _resetConsentApprovalsForTest } = await import('../mcp/consent-approvals.mjs');
const { agyAgentOps } = await import('../agent-ops.mjs');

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
const ctx = { ...contextFor({ kind: 'admin' }), configDir: path.join(tmp, 'claude-config') };
const genKey = agyGenKey(ctx.key);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = (sid) => extractConfigSummary(testClient.getMountedSnapshot(sid)?.configOptions || []);
const lastText = (frames) => frames.filter((f) => f.type === 'done').map((f) => String(f.result || '')).join('\n');
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor 超时'); await sleep(30); }
}

// 一轮 agy 对话（假 agy）：返回会话 id、收到的帧；done 等它跑完
async function agyChat(message, { sessionId } = {}) {
  const res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ agent: 'agy', message, cwd: vaultDir, ...(sessionId ? { sessionId } : {}) }) });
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

after(async () => {
  shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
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

test('驱动导出管会话钩子：settings / configure / actions（rename / archive / unarchive / delete / answer，没有 compact / fork / rewind）/ pending / apiHint', () => {
  const d = agyCollabDriver;
  for (const k of ['settings', 'configure', 'pending']) assert.equal(typeof d[k], 'function', k);
  assert.deepEqual(Object.keys(d.actions).sort(), ['answer', 'archive', 'delete', 'rename', 'unarchive']);
  assert.equal(d.actions.delete.irreversible, true);
  assert.equal(d.actions.archive.idle, true);
  assert.ok(!d.actions.rename.irreversible && !d.actions.answer.irreversible && !d.actions.unarchive.irreversible);
  assert.match(d.apiHint, /\/api\/agy\/\*.*api\.call/);
});

test('settings：三项与现值；permission_mode 从严到宽 plan → bypass、跟着挂载快照与放行状态；没开 / 不是 agy 的 id 回空', async () => {
  const s = await agyChat('第一轮');
  await s.done;
  const conf = loadAgySettings(ctx.agyDir);
  const list = await agyCollabDriver.settings(ctx, s.sid);
  assert.deepEqual(list.map((x) => x.key), ['model', 'effort', 'permission_mode']);
  const pm = list.find((x) => x.key === 'permission_mode');
  assert.deepEqual(pm.loosens, ['plan', 'default', 'accept-edits', 'auto', 'bypass']);
  assert.equal(pm.default, conf.defaultMode, 'null（回账号默认）落到的值');
  assert.equal(list.find((x) => x.key === 'model').default, conf.defaultModel);
  assert.equal(list.find((x) => x.key === 'effort').default, conf.defaultThoughtLevel);
  assert.deepEqual(pm.choices.map((c) => c.id), pm.loosens);
  assert.equal(pm.when, 'live');
  assert.equal(pm.value, live(s.sid).mode || conf.defaultMode);
  const model = list.find((x) => x.key === 'model');
  assert.equal(model.value, live(s.sid).model);
  assert.ok(model.choices.length > 0);
  const effort = list.find((x) => x.key === 'effort');
  assert.ok(effort.choices.some((c) => c.id === live(s.sid).thoughtLevel), '挂着：思考档按这个会话自己的配置项');

  // 没挂着的会话：按侧车表记的
  const cold = randomUUID();
  noteSessionMeta(ctx.agyDir, cold, { cwd: vaultDir, title: '冷', config: { model: 'gemini-4-carbon', thought_level: 'low', mode: 'plan' } });
  const coldList = await agyCollabDriver.settings(ctx, cold);
  assert.deepEqual(coldList.map((x) => x.value), ['gemini-4-carbon', 'low', 'plan']);
  assert.deepEqual(coldList.find((x) => x.key === 'effort').choices.map((c) => c.id), ['low', 'medium', 'high'], '静态表里这个模型的档位');

  assert.deepEqual(await agyCollabDriver.settings({ ...ctx, kind: 'user' }, s.sid), []);
  assert.deepEqual(await agyCollabDriver.settings(ctx, 'nope'), []);
});

test('configure permission_mode：挂着的当场设（同 /api/agy/config）、记进侧车表；bypass 由 ACP 客户端接管；没挂着的只记下（含排着的消息）；在跑回 live 并补一帧 config；认不出的键 / 值照实拒', async () => {
  _resetQueuesForTest();
  try {
    const s = await agyChat('第一轮');
    await s.done;
    const r1 = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'accept-edits' });
    assert.equal(r1.ok, true, r1.reason);
    assert.equal(r1.applied, 'next', '空闲会话：下一轮按新的');
    assert.deepEqual(r1.changed, { permission_mode: 'accept-edits' });
    assert.equal(live(s.sid).mode, 'accept-edits');
    assert.equal(getSessionMeta(ctx.agyDir, s.sid).config.mode, 'accept-edits');

    // 完全放行：agy 那头垫底模式尽力设，bridge 这边记成 bypass、审批自动放
    const r2 = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'bypass' });
    assert.equal(r2.ok, true, r2.reason);
    assert.equal(testClient.isBypass(s.sid), true);
    assert.equal(getSessionMeta(ctx.agyDir, s.sid).config.mode, 'bypass');
    assert.equal((await agyCollabDriver.settings(ctx, s.sid)).find((x) => x.key === 'permission_mode').value, 'bypass');
    // 收回到计划模式：放行解除
    const r3 = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'plan' });
    assert.equal(r3.ok, true, r3.reason);
    assert.equal(testClient.isBypass(s.sid), false);
    assert.equal(live(s.sid).mode, 'plan');
    // 下一轮真按它跑（假 agy 的回复里带着这一轮的模式）
    const next = await agyChat('再来一轮', { sessionId: s.sid });
    await next.done;
    assert.match(lastText(next.frames), /\/plan\b/);

    // 字面的 'default' 是真有的一档模式：选它，不是回账号默认
    const rd = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'default' });
    assert.equal(rd.ok, true, rd.reason);
    assert.equal(rd.changed.permission_mode, 'default');
    assert.equal(live(s.sid).mode, 'default');
    assert.doesNotMatch(rd.note || '', /回到默认/);
    // null = 回到 Antigravity 设置里的默认模式
    const r4 = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: null });
    assert.equal(r4.ok, true, r4.reason);
    assert.equal(r4.changed.permission_mode, loadAgySettings(ctx.agyDir).defaultMode);
    assert.match(r4.note, /permission_mode 回到默认/);

    // 模型与模式一起改
    const r5 = await agyCollabDriver.configure(ctx, s.sid, { model: 'gemini-4-hydrogen', permission_mode: 'accept-edits' });
    assert.equal(r5.ok, true, r5.reason);
    assert.deepEqual([live(s.sid).model, live(s.sid).mode], ['gemini-4-hydrogen', 'accept-edits']);

    // 没挂着：不去挂载，只记进侧车表；排着的消息一并换模式
    const cold = randomUUID();
    noteSessionMeta(ctx.agyDir, cold, { cwd: vaultDir, title: '冷会话', config: { model: 'gemini-4-carbon', thought_level: 'low', mode: 'default' } });
    enqueue(genKey, cold, { text: '排着的', opts: { model: 'gemini-4-carbon', thoughtLevel: 'low', mode: 'default' } });
    const r6 = await agyCollabDriver.configure(ctx, cold, { permission_mode: 'auto' });
    assert.equal(r6.ok, true, r6.reason);
    assert.equal(r6.applied, 'next');
    assert.equal(testClient.getMountedSnapshot(cold), null, '不为改设置去挂载');
    assert.deepEqual(getSessionMeta(ctx.agyDir, cold).config, { model: 'gemini-4-carbon', thought_level: 'low', mode: 'auto' });
    assert.deepEqual(takeNext(genKey, cold).opts, { model: 'gemini-4-carbon', thoughtLevel: 'low', mode: 'auto' });

    // 在跑、挂着、只改模式：放行 / 审批口径当场就换了 → live；这一轮的流里补一帧 config
    const slow = await agyChat('[SLOW] 慢轮', { sessionId: s.sid });
    await sleep(80);
    const r7 = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'default' });
    assert.equal(r7.ok, true, r7.reason);
    assert.equal(r7.applied, 'live');
    await sleep(30);
    assert.ok(slow.frames.some((f) => f.type === 'config' && f.mode === 'default'), '流里有新的 config 帧');
    // 在跑时改模型：照实回 next
    const r8 = await agyCollabDriver.configure(ctx, s.sid, { effort: 'low' });
    assert.equal(r8.applied, 'next');
    await agyCollabDriver.stop(ctx, s.sid);
    await slow.done;

    // 拒：认不出的键、认不出的模式、什么都没给
    const bad = await agyCollabDriver.configure(ctx, s.sid, { speed: 'fast' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'bad_args');
    assert.match(bad.reason, /没有这些设置：speed/);
    const badMode = await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'yolo' });
    assert.equal(badMode.code, 'bad_args');
    assert.match((await agyCollabDriver.configure(ctx, s.sid, {})).reason, /没有要改的/);
  } finally { _resetQueuesForTest(); }
});

test('actions：rename（空串回自动标题）、archive / unarchive（隐藏 / 恢复）、delete（彻底删除）；删掉的会话再做什么都照实拒', async () => {
  const s = await agyChat('要管的会话');
  await s.done;
  const A = agyCollabDriver.actions;
  assert.deepEqual(await A.rename.run(ctx, s.sid, { title: '  新的\n标题 ' }), { ok: true });
  assert.equal(getSessionMeta(ctx.agyDir, s.sid).customTitle, '新的 标题');
  const clear = await A.rename.run(ctx, s.sid, { title: '' });
  assert.equal(clear.ok, true);
  assert.match(clear.text, /回到自动标题/);
  assert.equal(getSessionMeta(ctx.agyDir, s.sid).customTitle, '');

  assert.equal((await A.archive.run(ctx, s.sid)).ok, true);
  assert.equal(getSessionMeta(ctx.agyDir, s.sid).hidden, true);
  assert.equal(testClient.getMountedSnapshot(s.sid), null, '隐藏会关掉挂载（同界面）');
  assert.equal((await A.unarchive.run(ctx, s.sid)).ok, true);
  assert.equal(getSessionMeta(ctx.agyDir, s.sid).hidden, false);

  assert.equal((await A.delete.run(ctx, s.sid)).ok, true);
  assert.equal(getSessionMeta(ctx.agyDir, s.sid).deleted, true);
  for (const [name, args] of [['rename', { title: 'x' }], ['archive', {}], ['delete', {}]]) {
    const r = await A[name].run(ctx, s.sid, args);
    assert.equal(r.ok, false, name);
    assert.match(r.reason, /已经删除/, name);
  }
  assert.equal((await A.rename.run(ctx, 'bad-id', { title: 'x' })).code, 'bad_args');
  assert.equal((await A.archive.run({ ...ctx, kind: 'user' }, randomUUID())).code, 'unavailable');
});

test('pending + answer：审批卡（once / deny / 认不出的决定）与表单提问（answers / feedback / cancel）；不是这个会话的卡不认', async () => {
  // 审批：允许这一次
  const p = await agyChat('[PERM] 跑个命令');
  const cards = await waitFor(async () => { const l = await agyCollabDriver.pending(ctx, p.sid); return l.length ? l : null; });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, 'approval');
  assert.match(cards[0].answerWith, /once.*always.*deny.*cancel/);
  assert.match(cards[0].detail, /Allow/);
  const badDecision = await agyCollabDriver.actions.answer.run(ctx, p.sid, { id: cards[0].id, decision: 'maybe' });
  assert.equal(badDecision.code, 'bad_args');
  // 别的会话的 id 不认
  const other = await agyChat('别的会话');
  await other.done;
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, other.sid, { id: cards[0].id, decision: 'once' })).code, 'not_found');
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, p.sid, { id: `${p.sid}:${cards[0].id}`, decision: 'allow' })).ok, true, '「会话:请求」写法与 allow 别名都认');
  await p.done;
  assert.match(lastText(p.frames), /perm=allow/);
  assert.deepEqual(await agyCollabDriver.pending(ctx, p.sid), []);

  // 审批：拒绝
  const d = await agyChat('[PERM] 再跑一个', { sessionId: p.sid });
  const dc = await waitFor(async () => { const l = await agyCollabDriver.pending(ctx, d.sid); return l.length ? l : null; });
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, d.sid, { id: dc[0].id, decision: 'deny' })).ok, true);
  await d.done;
  assert.match(lastText(d.frames), /perm=deny/);

  // 表单提问：按选项文字答
  const q = await agyChat('[QUESTION] 问一下', { sessionId: p.sid });
  const qc = await waitFor(async () => { const l = await agyCollabDriver.pending(ctx, q.sid); return l.length ? l : null; });
  assert.equal(qc[0].kind, 'question');
  assert.match(qc[0].detail, /测试环境 \/ 生产环境/);
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, q.sid, { id: qc[0].id })).code, 'bad_args', '提问没给 answers');
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, q.sid, { id: qc[0].id, answers: ['生产环境', ['缓存']] })).ok, true);
  await q.done;
  assert.match(lastText(q.frames), /answer=accept:\{"env":"prod","features":\["cache"\]\}/);

  // 表单提问：取消
  const qx = await agyChat('[QUESTION] 再问', { sessionId: p.sid });
  const qxc = await waitFor(async () => { const l = await agyCollabDriver.pending(ctx, qx.sid); return l.length ? l : null; });
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, qx.sid, { id: qxc[0].id, decision: 'cancel' })).ok, true);
  await qx.done;
  assert.match(lastText(qx.frames), /answer=cancel/);

  // 没在跑的会话没有卡
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, p.sid, { id: '123', decision: 'once' })).code, 'not_found');
});

test('审批口径：管会话撤得回的免卡；彻底删除、改权限类设置一定上卡（完全放行不越过、去掉「始终允许」）', async () => {
  const allow = (args) => bridgeToolAutoAllow({ name: 'mcp_bridge_sessions', args });
  for (const op of [undefined, 'info', 'rename', 'archive', 'unarchive', 'answer']) assert.equal(allow({ action: 'manage', to: 'kid', ...(op ? { op } : {}) }), true, String(op));
  assert.equal(allow({ action: 'manage', to: 'kid', op: 'delete' }), false);
  assert.equal(allow({ action: 'configure', to: 'kid', model: 'x', effort: 'high' }), true);
  assert.equal(allow({ action: 'configure', to: 'kid', settings: { speed: 'fast' } }), true);
  for (const extra of [{ permission_mode: 'bypass' }, { settings: { permission_mode: 'plan' } }, { settings: { access: 'full' } }]) {
    assert.equal(allow({ action: 'configure', to: 'kid', ...extra }), false, JSON.stringify(extra));
    assert.equal(isConsentTool({ name: 'mcp_bridge_sessions', args: { action: 'configure', to: 'kid', ...extra } }), true);
  }
  // 没合并时的原名也认；不是这几样的不算
  assert.equal(needsConsent('manage_session', { action: 'DELETE' }), true);
  assert.equal(isConsentTool({ name: 'mcp_bridge_manage_session', args: { action: 'delete' } }), true);
  assert.equal(isConsentTool({ name: 'mcp_bridge_sessions', args: { action: 'start', op: 'delete' } }), false);
  assert.equal(isConsentTool({ name: '', title: 'mcp_bridge_sessions delete', args: { action: 'manage', op: 'delete' } }), false, '只认 name');
  assert.equal(isCollabAskTool({ name: 'mcp_bridge_sessions', args: { action: 'manage', op: 'delete' } }), false);

  // 真走一遍：会话开着完全放行，管会话的删除照样上卡、卡上没有「始终允许」；这张卡只能用户答
  const s = await agyChat('第一轮');
  await s.done;
  await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'bypass' });
  const p = await agyChat('[PERM] [PERM_MANAGE] [PERM_ALWAYS] 删掉子会话', { sessionId: s.sid });
  const card = await waitFor(() => findGenBySession(genKey, p.sid)?.pendingPermissions?.[0] || null);
  assert.ok(card, '完全放行没有替用户点');
  assert.deepEqual(card.options.map((o) => o.optionId), ['allow', 'deny'], '去掉了「始终允许」');
  assert.deepEqual(await agyCollabDriver.pending(ctx, p.sid), [], '不列给 agent');
  const refused = await agyCollabDriver.actions.answer.run(ctx, p.sid, { id: String(card.requestId), decision: 'once' });
  assert.equal(refused.code, 'user_only');
  assert.match(refused.reason, /只能用户本人在界面上答/);
  assert.deepEqual((await agyAgentOps.pending(ctx, { sessionId: p.sid }, {}, { OpError: Error })).pending, [], 'chat.pending 也不列');
  await assert.rejects(agyAgentOps.answer(ctx, { id: String(card.requestId), decision: 'once' }, {}, { OpError: class extends Error { constructor(code, msg) { super(msg); this.code = code; } } }), /只能用户本人在界面上答/);
  assert.equal(takeConsentApproval([testClient], s.sid, 'manage_session', { to: 'kid', action: 'delete' }), false, '还没答：没有同意');
  // 用户在界面上拒绝：不记同意
  assert.equal(answerAgyPermission(ctx, card.requestId, { optionId: 'deny' }).ok, true);
  await p.done;
  assert.equal(takeConsentApproval([testClient], s.sid, 'manage_session', { to: 'kid', action: 'delete' }), false, '拒绝不算同意');
  // 设置里关着「敏感操作须本人批准」：照旧一定上卡、完全放行也不替用户点，但助手列得出、答得了，批准照样算同意
  const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');
  setClaudeSettings(ctx, { userOnlyCards: false });
  const open = await agyChat('[PERM] [PERM_MANAGE] [PERM_ALWAYS] 再删一次', { sessionId: s.sid });
  const shared = await waitFor(() => findGenBySession(genKey, open.sid)?.pendingPermissions?.[0] || null);
  assert.ok(shared, '完全放行没有替用户点');
  assert.deepEqual(shared.options.map((o) => o.optionId), ['allow', 'deny']);
  assert.equal((await agyCollabDriver.pending(ctx, open.sid)).length, 1);
  assert.equal((await agyCollabDriver.actions.answer.run(ctx, open.sid, { id: String(shared.requestId), decision: 'once' })).ok, true);
  await open.done;
  assert.equal(takeConsentApproval([testClient], s.sid, 'manage_session', { to: 'kid', action: 'delete' }), true);
  setClaudeSettings(ctx, { userOnlyCards: true });
  // 对照：普通命令在完全放行下直接放
  const c = await agyChat('[PERM] 跑个命令', { sessionId: s.sid });
  await c.done;
  assert.match(lastText(c.frames), /perm=allow/);
  await agyCollabDriver.configure(ctx, s.sid, { permission_mode: 'default' });
});

test('「敏感操作须本人批准」按弹卡那一刻的值算：开跑之后才拨的，对这一轮随后弹出的卡同样生效', async () => {
  const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');
  const route = testClient._routePermission;
  // 开跑时是 from，这一轮的卡弹出来之前用户拨成 to
  const cardAfterFlip = async (from, to) => {
    setClaudeSettings(ctx, { userOnlyCards: from });
    testClient._routePermission = function (...a) { setClaudeSettings(ctx, { userOnlyCards: to }); return route.apply(this, a); };
    try {
      const p = await agyChat('[PERM] [PERM_MANAGE] 删掉子会话');
      const card = await waitFor(() => findGenBySession(genKey, p.sid)?.pendingPermissions?.[0] || null);
      return { ...p, id: String(card.requestId) };
    } finally { testClient._routePermission = route; }
  };
  try {
    const on = await cardAfterFlip(false, true);
    assert.deepEqual(await agyCollabDriver.pending(ctx, on.sid), []);
    assert.equal((await agyCollabDriver.actions.answer.run(ctx, on.sid, { id: on.id, decision: 'once' })).code, 'user_only');
    assert.equal(answerAgyPermission(ctx, on.id, { optionId: 'deny' }).ok, true);
    await on.done;
    const off = await cardAfterFlip(true, false);
    assert.equal((await agyCollabDriver.pending(ctx, off.sid)).length, 1);
    assert.equal((await agyCollabDriver.actions.answer.run(ctx, off.sid, { id: off.id, decision: 'deny' })).ok, true);
    await off.done;
  } finally { setClaudeSettings(ctx, { userOnlyCards: null }); }
});

test('不在一轮里弹的删除卡（后台唤醒、收轮后的子代理）同样看这个开关：关着助手列得出、答得了，开着都不行', async () => {
  const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');
  const { stopSubagentMonitor } = await import('../subagent-monitor.mjs');
  const s = await agyChat('第一轮');
  await s.done;
  assert.equal(testClient.turns.has(s.sid), false);
  const sent = [];
  const send = testClient._send;
  testClient._send = function (msg) { if (msg?.result?.outcome) sent.push([msg.id, msg.result.outcome.optionId]); else send.call(this, msg); };
  const show = (key) => testClient._routePermission(key, {
    type: 'permission', requestId: key, sessionId: s.sid, sourceSessionId: s.sid,
    toolCall: { toolCallId: 'call-' + key, name: 'mcp_bridge_sessions', args: { action: 'manage', op: 'delete', to: 'kid' } },
    options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
  }, { rawSid: s.sid, rootSid: s.sid, key, verdict: null });
  try {
    setClaudeSettings(ctx, { userOnlyCards: false });
    show('bg-off');
    assert.deepEqual((await agyCollabDriver.pending(ctx, s.sid)).map((c) => c.id), ['bg-off']);
    assert.equal((await agyCollabDriver.actions.answer.run(ctx, s.sid, { id: 'bg-off', decision: 'once' })).ok, true);
    assert.deepEqual(sent, [['bg-off', 'allow']]);
    setClaudeSettings(ctx, { userOnlyCards: true });
    show('bg-on');
    assert.ok(testClient.pendingPermissions.has('bg-on'));
    assert.deepEqual(await agyCollabDriver.pending(ctx, s.sid), []);
    assert.equal((await agyCollabDriver.actions.answer.run(ctx, s.sid, { id: 'bg-on', decision: 'once' })).code, 'user_only');
    assert.equal(answerAgyPermission(ctx, 'bg-on', { optionId: 'deny' }).ok, true);
  } finally {
    testClient._send = send;
    setClaudeSettings(ctx, { userOnlyCards: null });
    stopSubagentMonitor(ctx.key, s.sid);
    _resetConsentApprovalsForTest();
  }
});

test('同意绑定到真点过的卡：用户允许一张删除卡 → 工具里的确认认一次；没卡、第二次、参数不同、别的会话、别的进程都不认', async () => {
  _resetConsentApprovalsForTest();
  fam._resetFamily();
  hub._clearHubCacheForTest();
  try {
    const parent = await agyChat('父会话');
    await parent.done;
    const kid = await agyChat('子会话');
    await kid.done;
    fam.addLink(ctx, kid.sid, { parent: parent.sid, parentTitle: '父', title: '子任务', name: 'kid', kind: 'fresh', agent: 'agy', parentAgent: 'agy' });
    const target = await hub.resolveHubTool(ctx, {}, 'sessions');
    const gen = { agent: 'agy', sessionId: parent.sid, cwd: vaultDir, events: [], subscribers: new Set(), abort: new AbortController(), done: false, userText: 'hi' };
    const call = (args) => hub.callHubTool(ctx, gen, target, args);
    const textOf = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

    // 没有卡（比如 agy 记住了授权、卡根本没到用户面前）：内核照实拒，会话还在
    const no = await call({ action: 'manage', op: 'delete', to: 'kid' });
    assert.equal(no.isError, true, textOf(no));
    assert.match(textOf(no), /要用户在卡上同意/);
    assert.equal(getSessionMeta(ctx.agyDir, kid.sid).deleted, undefined);

    // 用户在一张真卡上点了允许（假 agy 的 [PERM_MANAGE]：sessions action:manage op:delete to:kid）
    const p = await agyChat('[PERM] [PERM_MANAGE] 删掉子会话', { sessionId: parent.sid });
    const card = await waitFor(() => findGenBySession(genKey, p.sid)?.pendingPermissions?.[0] || null);
    assert.equal(answerAgyPermission(ctx, card.requestId, { optionId: 'allow' }).ok, true);
    await p.done;
    // 参数不同 / 别的会话 / 别的进程：不认，也不消耗
    assert.equal(takeConsentApproval([testClient], parent.sid, 'manage_session', { to: 'other', action: 'delete' }), false);
    assert.equal(takeConsentApproval([testClient], kid.sid, 'manage_session', { to: 'kid', action: 'delete' }), false);
    assert.equal(takeConsentApproval([{}], parent.sid, 'manage_session', { to: 'kid', action: 'delete' }), false);
    // 工具调一次：认，删掉
    const yes = await call({ action: 'manage', op: 'delete', to: 'kid' });
    assert.ok(!yes.isError, textOf(yes));
    assert.equal(getSessionMeta(ctx.agyDir, kid.sid).deleted, true);
    // 一笔只用一次
    assert.equal(takeConsentApproval([testClient], parent.sid, 'manage_session', { to: 'kid', action: 'delete' }), false);

    // 改权限类设置同理：记一笔 → 用一次；键顺序无关
    noteConsentApproval(testClient, parent.sid, 'configure_session', { to: 'x', settings: { permission_mode: 'plan' }, junk: 1 });
    assert.equal(takeConsentApproval([testClient], parent.sid, 'configure_session', { settings: { permission_mode: 'plan' }, to: 'x' }), true);
    assert.equal(takeConsentApproval([testClient], parent.sid, 'configure_session', { settings: { permission_mode: 'plan' }, to: 'x' }), false);
  } finally { hub._clearHubCacheForTest(); fam._resetFamily(); _resetConsentApprovalsForTest(); }
});

test('工具中枢：sessions 合并工具多一个 manage，manage 自己的 action 写作 op；总说明一段且不超长；措辞与活动映射', () => {
  const fam = AGY_TOOL_FAMILIES.find((f) => f.name === 'sessions');
  assert.equal(fam.actions.manage, 'manage_session');
  assert.ok(fam.members.includes('manage_session'));
  assert.ok(!fam.description.includes('\n') && fam.description.length <= COMPACT_DESC_MAX);
  assert.match(fam.description, /configure/);
  assert.match(fam.description, /settings/);
  assert.match(fam.description, /manage/);
  assert.deepEqual(expandFamilyCall('sessions', { action: 'manage', op: 'rename', to: 'kid', title: 't' }).args, { to: 'kid', title: 't', action: 'rename' });
  assert.equal(memberToolName('sessions', { action: 'manage' }), 'manage_session');
  // 合并后的参数表：manage 的 action 露成 op（枚举 action 只留选成员的那一份）
  const tool = (name, props) => ({ name, description: name, inputSchema: { type: 'object', properties: props } });
  const merged = mergeFamilies([
    tool('list_sessions', {}),
    tool('manage_session', { to: { type: 'string' }, action: { type: 'string', description: '要做的操作' }, title: { type: 'string' } }),
  ])[0];
  assert.deepEqual(merged.inputSchema.properties.action.enum, ['list', 'manage']);
  assert.equal(merged.inputSchema.properties.op.description, '要做的操作');
  assert.ok(merged.inputSchema.properties.title);

  assert.equal(agyWording('用 mcp__sessions__manage_session 改名'), '用 sessions(action:"manage") 改名');
  assert.equal(agyWording('（manage_session action:"answer" 替它答）'), '（sessions(action:"manage", op:"answer") 替它答）');
  assert.equal(agyWording('能做的操作（manage_session 的 action）'), '能做的操作（sessions(action:"manage") 的 op）');

  assert.deepEqual(agyStepMeta({ name: 'mcp_bridge_sessions', args: { action: 'manage', to: 'kid' } }), { act: 'read', obj: 'kid' });
  assert.deepEqual(agyStepMeta({ name: 'mcp_bridge_sessions', args: { action: 'manage', op: 'delete', to: 'kid' } }), { act: 'plan', obj: 'kid' });
});

test('插件标了 userOnly 的卡：助手四条路都答不了、不列给助手；本人（主令牌、登录、残留 agent 密钥 cookie）照常能答；普通卡谁都能答', async () => {
  const U = await import('@bridge/core/runtime/user-only.mjs');
  const { kernel } = await import('@bridge/core/plugins/state.mjs');
  const { installMixins } = await import('@bridge/core/plugins/host.mjs');
  const { setInternalRouter, internalRequest, routeError } = await import('@bridge/core/agent-api/internal.mjs');
  const { OpError } = await import('@bridge/core/agent-api/registry.mjs');
  U.setEffectiveToken(auth.effectiveToken);
  setInternalRouter(router);
  installMixins();
  await kernel.start();
  let policy = null;
  await kernel.register({
    id: 'perm-only', name: 'perm-only', source: 'local', dir: tmp, pluginApi: 3,
    load: async () => ({ apply: (c) => { c.claude.permission((v) => (v.tool === 'mcp_bridge_call' ? policy : undefined), { agents: ['agy'] }); } }),
  });
  await kernel.setEnabled('perm-only', true);

  const adminLogin = users.createAdminSession({ gen: auth.gen, label: 'phone' });
  const agentKey = users.createAgentKey({ admin: true, gen: auth.gen }, { label: 'bot' }).token;
  const json = { 'content-type': 'application/json', connection: 'close' };
  const post = async (headers, body) => {
    const r = await fetch(`${BASE}/api/agy/permission`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const kit = { OpError, internalRequest, routeError };
  const env = { identity: { kind: 'admin', user: null } };
  const openCard = async () => {
    const p = await agyChat('[PERM] [PERM_BRIDGE] 让 Claude 干活');
    const card = await waitFor(() => findGenBySession(genKey, p.sid)?.pendingPermissions?.[0] || null);
    return { ...p, card, id: String(card.requestId) };
  };

  policy = { ask: true, message: '本人过目', userOnly: true };
  const c = await openCard();
  assert.deepEqual([c.card.userOnly, c.card.note, c.card.by], [true, '本人过目', 'perm-only']);
  assert.deepEqual(await agyCollabDriver.pending(ctx, c.sid), []);
  assert.deepEqual((await agyAgentOps.pending(ctx, { sessionId: c.sid }, env, kit)).pending, []);
  // 不列卡，但说清有一张要用户自己去答——否则助手只会一直等
  const told = [
    await agyAgentOps.wait(ctx, { sessionId: c.sid, timeout: 0 }, env, kit),
    await agyAgentOps.pending(ctx, {}, env, kit),
    await agyAgentOps.pending(ctx, { sessionId: c.sid }, env, kit),
    agyAgentOps.overview(ctx),
  ];
  assert.deepEqual([told[0].status, told[0].userOnlyPending], ['running', true]);
  assert.ok(told[0].next.includes(U.USER_ONLY_WAITING));
  for (const r of told.slice(1)) assert.deepEqual([r.userOnlySessions, r.note], [[c.sid], U.USER_ONLY_WAITING]);
  assert.doesNotMatch(JSON.stringify(told), /本人过目|mcp_bridge_call|requestId/);
  assert.equal(await agyCollabDriver.userOnlyPending(ctx, c.sid), true);
  for (const decision of ['once', 'always', 'deny', 'cancel']) {
    const m = await agyCollabDriver.actions.answer.run(ctx, c.sid, { id: c.id, decision });
    assert.deepEqual([m.ok, m.code, m.reason], [false, 'user_only', U.USER_ONLY_REASON], decision);
    await assert.rejects(agyAgentOps.answer(ctx, { id: c.id, decision }, env, kit), (e) => e.code === 'forbidden' && e.message === U.USER_ONLY_REASON, decision);
  }
  // 绕过上面两处直接打接口：进程内请求与 agent 密钥都拦在路由这一层
  for (const body of [{ requestId: c.id, optionId: 'allow' }, { requestId: c.id, allow: true }, { requestId: c.id, outcome: 'cancelled' }]) {
    const inner = await internalRequest(env.identity, 'POST', '/api/agy/permission', body);
    assert.deepEqual([inner.status, inner.json?.code, inner.json?.error], [403, 'user_only', U.USER_ONLY_REASON]);
    for (const h of [{ authorization: `Bearer ${agentKey}` }, { cookie: `bridge_auth=${encodeURIComponent(agentKey)}` }]) {
      const r = await post(h, body);
      assert.deepEqual([r.status, r.body.ok, r.body.code, r.body.error], [403, false, 'user_only', U.USER_ONLY_KEY_REASON]);
    }
  }
  assert.deepEqual([(await post({ authorization: `Bearer ${MASTER}` }, { requestId: c.id, optionId: 'allow_always' })).status], [409], '卡上没有的选项');
  assert.ok(findGenBySession(genKey, c.sid)?.pendingPermissions?.length, '卡还在');
  assert.equal((await post({ authorization: `Bearer ${adminLogin}`, cookie: `bridge_auth=${encodeURIComponent(agentKey)}` }, { requestId: c.id, optionId: 'allow' })).status, 200);
  await c.done;
  assert.match(lastText(c.frames), /perm=allow/);
  const c2 = await openCard();
  assert.equal((await post({ authorization: `Bearer ${MASTER}` }, { requestId: c2.id, optionId: 'deny' })).status, 200);
  await c2.done;

  // 对照：没标 userOnly 的卡，助手照样看得到、答得了
  policy = 'ask';
  const plain = [
    (x) => agyCollabDriver.actions.answer.run(ctx, x.sid, { id: x.id, decision: 'once' }).then((r) => r.ok),
    (x) => agyAgentOps.answer(ctx, { id: x.id, decision: 'once' }, env, kit).then((r) => r.answered),
    (x) => post({ authorization: `Bearer ${agentKey}` }, { requestId: x.id, optionId: 'allow' }).then((r) => r.status === 200),
  ];
  for (const answer of plain) {
    const x = await openCard();
    assert.equal(x.card.userOnly, undefined);
    assert.equal((await agyCollabDriver.pending(ctx, x.sid)).length, 1);
    assert.equal(await agyCollabDriver.userOnlyPending(ctx, x.sid), false);
    assert.deepEqual(Object.keys(await agyAgentOps.pending(ctx, { sessionId: x.sid }, env, kit)), ['pending']);
    assert.equal((await agyAgentOps.wait(ctx, { sessionId: x.sid, timeout: 0 }, env, kit)).status, 'needs_input');
    assert.equal(await answer(x), true);
    await x.done;
    assert.match(lastText(x.frames), /perm=allow/);
  }

  // agy 没给单次批准项：没弹过卡就拒了，重开会话时这一步上还写着已拒绝和原因；插件直接拒的那种没有原因可写，照旧不记
  const reopened = async (text) => {
    const x = await agyChat(text);
    await x.done;
    assert.match(lastText(x.frames), /perm=deny/);
    const d = await (await fetch(`${BASE}/api/agy/session/${x.sid}`, { headers: HEADERS })).json();
    const step = d.messages.flatMap((m) => m.blocks || []).find((b) => b.tool?.toolCallId === 'call_cmd_1').tool;
    return [step.approvalState, step.approvalNote];
  };
  policy = { ask: true, userOnly: true };
  assert.deepEqual(await reopened('[PERM] [PERM_BRIDGE] [PERM_ONLY_ALWAYS] 没有单次批准项'), ['denied', 'Antigravity 未提供单次批准选项，此操作无法执行。']);
  policy = 'deny';
  assert.equal((await reopened('[PERM] [PERM_BRIDGE] 插件直接拒'))[1], undefined);

  // 管会话的同意卡本来就只能用户答：直接打接口同样拦
  const k = await agyChat('[PERM] [PERM_MANAGE] 删掉子会话');
  const kc = await waitFor(() => findGenBySession(genKey, k.sid)?.pendingPermissions?.[0] || null);
  assert.equal((await post({ authorization: `Bearer ${agentKey}` }, { requestId: String(kc.requestId), optionId: 'allow' })).body.code, 'user_only');
  assert.equal((await post({ authorization: `Bearer ${adminLogin}` }, { requestId: String(kc.requestId), optionId: 'deny' })).status, 200);
  await k.done;
});

test('两个 agy 进程挂着同号的卡：带会话就只答那个会话的，助手拒在「仅限本人」上时不落到别的会话；不带会话照旧', async () => {
  const { setDesktopClientForTest } = await import('../acp/index.mjs');
  const { answerAgyQuestion } = await import('../session-actions.mjs');
  const { setInternalRouter, internalRequest, routeError } = await import('@bridge/core/agent-api/internal.mjs');
  const { OpError } = await import('@bridge/core/agent-api/registry.mjs');
  const { setCurrentGen, genFinish } = await import('@bridge/core/runtime/gen.mjs');
  setInternalRouter(router);
  const [ONLY, PLAIN, A, B] = Array.from({ length: 4 }, () => randomUUID());
  // 编号是每个进程各自从 1 数的：直接往两个客户端里各放一张「1」，收到的答复记在各自的 sent 里
  const other = new AcpClient({ daemonCwd: path.join(tmp, 'other-daemon'), logFile: null, env: { ...process.env, AGY_HOME_DIR: agyHome } });
  setDesktopClientForTest(other);
  const sends = new Map([[testClient, testClient._send], [other, other._send]]);
  const sent = new Map();
  for (const c of sends.keys()) { sent.set(c, []); c._send = (m) => { sent.get(c).push(m); }; }
  const gens = [];
  const kit = { OpError, internalRequest, routeError };
  const env = { identity: { kind: 'admin', user: null } };
  const plant = (c, sessionId, { userOnly = false, fields = null } = {}) => {
    const payload = fields
      ? { type: 'question', requestId: '1', sessionId, fields }
      : { type: 'permission', requestId: '1', sessionId, toolCall: { toolCallId: `tc-${sessionId}`, name: 'run_command' }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }], ...(userOnly ? { userOnly: true } : {}) };
    const entry = { rpcId: 1, requestId: '1', sessionId, rootSessionId: sessionId, sourceSessionId: `${sessionId}-sub`, payload, onResolved: null, consent: null, timer: null };
    (fields ? c.pendingQuestions : c.pendingPermissions).set('1', entry);
    const g = { sessionId, done: false, events: [], subscribers: new Set(), abort: new AbortController(), startedAt: Date.now(), pendingPermissions: fields ? [] : [payload], pendingQuestion: fields ? payload : null };
    gens.push(g);
    setCurrentGen(genKey, g);
  };
  const reset = () => {
    for (const g of gens.splice(0)) genFinish(g);
    for (const c of sends.keys()) { c.pendingPermissions.delete('1'); c.pendingQuestions.delete('1'); sent.get(c).length = 0; }
  };
  const held = () => [testClient, other].map((c) => c.pendingPermissions.has('1') || c.pendingQuestions.has('1'));
  const post = async (url, body) => (await fetch(`${BASE}${url}`, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) })).status;
  try {
    // 本人点另一个会话那张普通卡：主进程那张「仅限本人」的不动
    plant(testClient, ONLY, { userOnly: true }); plant(other, PLAIN);
    assert.equal(await post('/api/agy/permission', { requestId: '1', sessionId: PLAIN, optionId: 'allow' }), 200);
    assert.deepEqual(held(), [true, false]);
    assert.equal(await post('/api/agy/permission', { requestId: '1', sessionId: PLAIN, optionId: 'allow' }), 409, '答过了就是没有，不去答别人的');
    assert.deepEqual(held(), [true, false]);
    // 子代理的会话 id 也认得是同一张
    assert.equal(await post('/api/agy/permission', { requestId: '1', sessionId: `${ONLY}-sub`, optionId: 'deny' }), 200);
    reset();

    // 助手答「仅限本人」那张：拒，另一个会话的普通卡没有被顺手批掉
    plant(testClient, ONLY, { userOnly: true }); plant(other, PLAIN);
    const inner = await internalRequest(env.identity, 'POST', '/api/agy/permission', { requestId: '1', sessionId: ONLY, optionId: 'allow' });
    assert.deepEqual([inner.status, inner.json?.code], [403, 'user_only']);
    await assert.rejects(agyAgentOps.answer(ctx, { id: `${ONLY}:1`, decision: 'once' }, env, kit), (e) => e.code === 'forbidden');
    assert.equal((await agyCollabDriver.actions.answer.run(ctx, ONLY, { id: '1', decision: 'once' })).code, 'user_only');
    assert.deepEqual(held(), [true, true]);
    // 助手答普通那张：带会话、只有编号都答得到；没有别的卡了才说只能本人答
    assert.equal((await agyAgentOps.answer(ctx, { id: '1', decision: 'once' }, env, kit)).sessionId, PLAIN);
    assert.deepEqual(held(), [true, false]);
    gens[1].pendingPermissions = [];
    await assert.rejects(agyAgentOps.answer(ctx, { id: '1', decision: 'once' }, env, kit), (e) => e.code === 'forbidden');
    reset();

    // 两张都是普通卡：各答各的
    for (const [first, second] of [[testClient, other], [other, testClient]]) {
      plant(first, A); plant(second, B);
      assert.equal((await agyAgentOps.answer(ctx, { id: `${B}:1`, decision: 'once' }, env, kit)).sessionId, B);
      assert.deepEqual([first, second].map((c) => c.pendingPermissions.has('1')), [true, false]);
      assert.equal((await agyCollabDriver.actions.answer.run(ctx, A, { id: '1', decision: 'deny' })).ok, true);
      assert.deepEqual([first, second].map((c) => sent.get(c)[0]?.result?.outcome?.optionId), ['deny', 'allow']);
      reset();
    }

    // 提问卡同理；不带会话（老前端、旧 apk）照旧：第一个认得的算数
    const fields = [{ key: 'q', kind: 'text' }];
    plant(testClient, A, { fields }); plant(other, B, { fields });
    assert.equal(await post('/api/agy/question', { requestId: '1', sessionId: B, action: 'cancel' }), 200);
    assert.deepEqual(held(), [true, false]);
    assert.equal(answerAgyQuestion(ctx, '1', { action: 'cancel' }).ok, true);
    reset();
    plant(testClient, A); plant(other, B);
    assert.equal(await post('/api/agy/permission', { requestId: '1', optionId: 'allow' }), 200);
    assert.deepEqual(held(), [false, true]);
  } finally {
    reset();
    for (const [c, send] of sends) c._send = send;
    setDesktopClientForTest(null);
  }
});
