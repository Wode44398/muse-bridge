// 会话管理的几处接缝：collab/manage.mjs 单独先载不成环；bridge 发起的轮按 relayPermission（界面发话不看它）；
// 会话工具组的用户同意卡（mustAsk 回 'consent'、卡面摘要要紧字段在前）。不起真 app-server。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-manage-cards-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.CODEX_HOME = path.join(tmp, 'local-home');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
mkdirSync(process.env.BRIDGE_DATA_ROOT, { recursive: true });
mkdirSync(process.env.CODEX_HOME, { recursive: true });
after(() => { try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} });

// 第一个载的 bridge 模块就是它：以前 manage.mjs → threads/ops.mjs → 工具中枢 → 会话工具组 → collab.mjs → manage.mjs 成环，
// 先载它会报「Cannot access 'codexActions' before initialization」
const manage = await import('./manage.mjs');

const accounts = await import('../pool/accounts.mjs');
accounts._setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));
const { claimThread } = await import('../ownership.mjs');
const codexHist = await import('../codex-history.mjs');
const { codexCollabDriver } = await import('../collab.mjs');
const { getAppServer } = await import('../runtime/instances.mjs');
const { runCodexChat } = await import('../agents/codex.mjs');
const { SESSIONS_GROUP, consentCard } = await import('../tools/groups/sessions.mjs');

test('collab/manage.mjs 先载也不成环，驱动上挂的就是它的钩子', () => {
  assert.equal(typeof manage.codexSettings, 'function');
  assert.equal(codexCollabDriver.settings, manage.codexSettings);
  assert.equal(codexCollabDriver.actions, manage.codexActions);
});

test('bridge 发起的轮：设了 relayPermission 用它，没设用身份默认；界面发话带自己的档、不看它；收尾不覆盖它', async () => {
  const ctx = { kind: 'admin', key: 'mc1', allowCodex: true, agents: ['codex'], cwd: tmp, codexHist: path.join(tmp, 'hist'), codexProjects: path.join(tmp, 'p.json') };
  const T = '01a27000-0000-7000-8000-00000000cc01';
  codexHist.ensureConversation(T, ctx.codexHist, { titleHint: 't', accountId: 'local' });
  claimThread(ctx, T, 'local');
  const server = getAppServer('local');
  server._spawnAndInitialize = async () => { throw new Error('测试里不起真 Codex'); };
  server.ensureStarted = async () => {};
  const ran = [];
  server.runTurn = async (o) => { ran.push([o.approvalPolicy, o.sandbox]); return { text: '好', threadId: T, status: 'completed', usage: null }; };
  const run = (extra = {}) => runCodexChat(null, null, { message: 'x', sessionId: T, codexProject: { id: 'p', name: 'p', path: tmp }, attachments: [], attachmentMeta: [], ctx, ...extra });

  await run();
  assert.deepEqual(ran.at(-1), ['never', 'danger-full-access'], '没设：管理员的身份默认');
  codexHist.updateThreadMeta(T, ctx.codexHist, { relayPermission: 'ask' });
  await run();
  assert.deepEqual(ran.at(-1), ['untrusted', 'read-only']);
  // 界面发话：带自己选的档；收尾把它写进 approvalPolicy / sandbox，relayPermission 不动
  await run({ codexApproval: 'never', codexSandbox: 'danger-full-access' });
  assert.deepEqual(ran.at(-1), ['never', 'danger-full-access']);
  const meta = codexHist.readThreadMeta(T, ctx.codexHist);
  assert.deepEqual([meta.approvalPolicy, meta.relayPermission], ['never', 'ask']);
  await run();
  assert.deepEqual(ran.at(-1), ['untrusted', 'read-only'], '界面那次的「完全访问」没带到之后 bridge 发起的轮');
});

test('会话工具组：删除 / 动权限类设置回 consent，别的不问；同意卡摘要把要紧字段排前面，塞长键挤不掉', () => {
  const ctx = { kind: 'admin', key: 'mc2' };
  const gen = { sessionId: 's', userText: '' };
  assert.equal(SESSIONS_GROUP.mustAsk(ctx, gen, 'manage_session', { to: 'x', action: 'delete' }), 'consent');
  assert.equal(SESSIONS_GROUP.mustAsk(ctx, gen, 'configure_session', { to: 'x', settings: { permission_mode: 'full' } }), 'consent');
  assert.equal(SESSIONS_GROUP.mustAsk(ctx, gen, 'configure_session', { to: 'x', model: 'm' }), false);
  assert.equal(SESSIONS_GROUP.cardDetail, consentCard);

  const pad = 'p'.repeat(5000);
  const c = consentCard('configure_session', { aaa: pad, to: 'codex:abc', settings: { model: 'm', permission_mode: 'full' } });
  assert.deepEqual(c.fields.slice(0, 3), [['工具', 'configure_session'], ['to', 'codex:abc'], ['settings.permission_mode', 'full']]);
  assert.match(c.detail.split('\n').slice(0, 3).join('\n'), /settings\.permission_mode: full/);
  assert.ok(c.fields.every(([, v]) => v.length <= 201), '每个值都截短');
  const d = consentCard('manage_session', { zzz: pad, to: 'kid', action: 'delete' });
  assert.deepEqual(d.fields.slice(0, 3), [['工具', 'manage_session'], ['action', 'delete'], ['to', 'kid']]);
});
