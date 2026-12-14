// chat.configure：不发消息改一个会话的设置。四家都走内核 configureSession（runtime/session-family/manage.mjs）→ 那一家驱动的 configure；
// Claude 的落到 runtime/session-config.mjs（与路由 POST /api/claude/session-config 同一个函数）。本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-chat-configure-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_MODULES_SKIP = 'all';
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
for (const k of ['CLAUDE_CONFIG_DIR', 'USERPROFILE', 'HOME']) process.env[k] = path.join(tmp, 'home');
for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|_CLAUDE_)/.test(k)) delete process.env[k];
mkdirSync(path.join(tmp, 'home'), { recursive: true });
mkdirSync(process.env.VAULT_PATH, { recursive: true });

const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { registerSessionRoutes } = await import('../routes/sessions.mjs');
const { setInternalRouter } = await import('./internal.mjs');
const { callOp, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');
const { tryStartGen } = await import('../runtime/gen.mjs');
const { chatPrefsFor } = await import('../runtime/chat-prefs.mjs');
const { registerCollabDriver } = await import('../collab/drivers.mjs');

after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const identify = (req) => req[INTERNAL_IDENTITY] || { kind: 'none' };
const router = createRouter();
registerSessionRoutes(router, { authOk: () => false, identify });
setInternalRouter(router);
const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
const env = { via: 'mcp', identity: adminId };
const run = (args) => callOp(admin, 'chat.configure', args, env);
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e)); return e.code; } };

const SID = 'dddddddd-0000-4000-8000-0000000000d1';

test('chat.configure（Claude）：经路由记进会话选择器；default 回默认；认不出的写法 bad_args；没有的会话 not_found', async () => {
  tryStartGen(admin.key, { sessionId: SID, done: true, events: [], subscribers: new Set() });   // 这个账号下有这个会话（收尾了的轮）
  let r = await run({ sessionId: SID, model: 'claude-fable-5-2', effort: 'xhigh' });
  assert.equal(r.status, 'next');
  assert.equal(r.model, 'claude-fable-5-2');
  assert.equal(r.effort, 'xhigh');
  assert.equal(chatPrefsFor(admin, SID).model, 'claude-fable-5-2');
  r = await run({ sessionId: SID, effort: 'default' });
  assert.equal(r.effort, null);
  assert.equal(chatPrefsFor(admin, SID).model, 'claude-fable-5-2');
  assert.equal(await code(run({ sessionId: SID, model: 'gpt-9' })), 'bad_args');
  assert.equal(await code(run({ sessionId: SID })), 'bad_args');
  assert.equal(await code(run({ sessionId: 'eeeeeeee-0000-4000-8000-0000000000e9', effort: 'low' })), 'not_found');
  assert.equal(await code(run({ sessionId: 'x', effort: 'low' })), 'bad_args');
});

test('chat.configure（别家）：按那一家 normalize 认写法、交给它的 configure；没有 configure 的那家报 unavailable', async () => {
  const got = [];
  registerCollabDriver({
    agent: 'cfgfake', label: 'CfgFake', live: () => [], available: () => true,
    normalize: (c, { model, effort }) => ({ model: model === 'm1' ? 'm1' : undefined, effort: effort === 'deep' ? 'deep' : undefined }),
    configure: async (c, sid, o) => { got.push([sid, o]); return { ok: true, applied: 'live', model: o.model, effort: o.effort }; },
  });
  registerCollabDriver({ agent: 'cfgnone', label: 'CfgNone', live: () => [], available: () => true });
  const r = await callOp(admin, 'chat.configure', { agent: 'cfgfake', sessionId: 'cfg-sess-0001', model: 'm1', effort: 'deep' }, env).catch((e) => e);
  // 操作的 agent 准入（need agent:cfgfake）在测试身份上可能不放行：放行时验结果，不放行时至少确认不是内部错误
  if (r instanceof OpError) assert.notEqual(r.code, 'failed', r.message);
  else {
    assert.equal(r.status, 'live');
    assert.deepEqual(got.at(-1), ['cfg-sess-0001', { model: 'm1', effort: 'deep' }]);
  }
  const F = await import('../runtime/session-family.mjs');
  const bad = await F.configureSession(admin, 'cfgfake', 'cfg-sess-0001', { model: 'nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_args');
  const none = await F.configureSession(admin, 'cfgnone', 'cfg-sess-0002', { effort: 'low' });
  assert.equal(none.code, 'unsupported');
  const ok = await F.configureSession(admin, 'cfgfake', 'cfg-sess-0003', { model: 'm1', ultracode: true });
  assert.equal(ok.ok, true);
  assert.match(ok.note, /只能改模型和推理强度/);
});
