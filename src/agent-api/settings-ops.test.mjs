// settings.claude / settings.claude_set / chat.models 与 overview 的「被中断」清单：经进程内请求走现成路由
//（/api/claude/settings、/api/claude/providers），权限与校验跟设置页一致，API Key 不出服务端。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-settings-ops-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');   // 会话记录也走临时目录
mkdirSync(process.env.VAULT_PATH, { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: 'x'.repeat(32), features: { multiUser: true } }, null, 2));

const users = await import('../users.mjs');
const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { registerSessionRoutes } = await import('../routes/sessions.mjs');
const { registerClaudeProviderRoutes } = await import('../routes/claude-providers.mjs');
const { setInternalRouter, identityOfCtx } = await import('./internal.mjs');
const { callOp, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');
const S = await import('../runtime/claude-settings.mjs');
const P = await import('../runtime/claude-providers.mjs');
const inflight = await import('../runtime/inflight.mjs');
const { sessionPaths } = await import('../runtime/paths.mjs');

const identify = (req) => req[INTERNAL_IDENTITY] || (req.fromUser ? { kind: 'admin', user: null } : { kind: 'none' });
const router = createRouter();
registerSessionRoutes(router, { authOk: () => false, identify });
registerClaudeProviderRoutes(router, { identify });
setInternalRouter(router);

const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
await users.createUser('setops', 'pw-setops-123', 'user'); users.setAgents('setops', ['claude', 'studio']);
const memberCtx0 = contextFor({ kind: 'user', user: users.getUser('setops').id || 'setops' });
const memberId = identityOfCtx(memberCtx0);
const member = contextFor(memberId);
const env = (identity) => ({ via: 'mcp', identity });
const run = (ctx, id, op, args = {}) => callOp(ctx, op, args, env(id));
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e)); return e.code; } };
const item = (r, k) => r.settings.find((s) => s.key === k);

test('settings.claude：管理员看得到主机级项与「自动恢复中断的对话」，带分组名与可选值', async () => {
  const r = await run(admin, adminId, 'settings.claude');
  const ar = item(r, 'autoResumeOnRestart');
  assert.equal(ar.value, true);
  assert.equal(ar.group, '服务器意外重启时');
  assert.equal(item(r, 'allowBypass').scope, 'host');
  assert.deepEqual(['allowBypass', 'userOnlyCards', 'autoResumeOnRestart'].map((k) => [item(r, k).confirm, item(r, k).confirmWhen]), [[true, true], [true, false], [undefined, undefined]], '往哪边拨要确认');
  assert.ok(item(r, 'questionTimeout').options.some((o) => o.value === '10m' && o.label === '10 分钟后继续'));
  assert.equal(item(r, 'newChatLanding').noUi, true);
  assert.equal(item(r, 'notifyPermission'), undefined, '只存设备上的项不列');
});

test('settings.claude_set：改了落盘、回报改动；null 恢复默认；不认识的键与设备项都拒', async () => {
  const r = await run(admin, adminId, 'settings.claude_set', { values: { autoResumeOnRestart: false } });
  assert.deepEqual(r.changed, [{ key: 'autoResumeOnRestart', label: '自动恢复中断的对话', from: true, to: false }]);
  assert.equal(S.getClaudeSettings(admin).autoResumeOnRestart, false);
  assert.equal(item(await run(admin, adminId, 'settings.claude'), 'autoResumeOnRestart').value, false);
  assert.equal((await run(admin, adminId, 'settings.claude_set', { values: { autoResumeOnRestart: false } })).changed.length, 0);
  await run(admin, adminId, 'settings.claude_set', { values: { autoResumeOnRestart: null } });
  assert.equal(S.getClaudeSettings(admin).autoResumeOnRestart, true);
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: { nope: 1 } })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: { notifyPermission: false } })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: { autoArchiveDays: 3 } })), 'bad_args', '不在可选值里');
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: {} })), 'bad_args');
});

test('settings.claude_set：高风险开关要 confirm', async () => {
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: { allowBypass: true } })), 'conflict');
  assert.equal(S.getClaudeSettings(admin).allowBypass, false);
  await run(admin, adminId, 'settings.claude_set', { values: { allowBypass: true }, confirm: true });
  assert.equal(S.getClaudeSettings(admin).allowBypass, true);
  await run(admin, adminId, 'settings.claude_set', { values: { allowBypass: false } });
  assert.equal(S.getClaudeSettings(admin).allowBypass, false, '关掉不用 confirm');
  // 「敏感操作须本人批准」反过来：关掉才是放宽
  assert.equal(await code(run(admin, adminId, 'settings.claude_set', { values: { userOnlyCards: false } })), 'conflict');
  assert.equal(S.getClaudeSettings(admin).userOnlyCards, true);
});

// —— 助手要关掉「敏感操作须本人批准」：先由用户本人在发起的会话里点头 ——
const SID = '0123abcd-0000-4000-8000-0000000000aa';
const own = (ctx) => S.getClaudeSettings(ctx).userOnlyCards;
const VIA = {
  'settings.claude_set': (ctx, id, values, e = {}) => callOp(ctx, 'settings.claude_set', { values, confirm: true }, { ...env(id), sessionId: SID, ...e }).then(() => 'ok', (x) => x),
  'api.call': (ctx, id, patch, e = {}) => callOp(ctx, 'api.call', { path: '/api/claude/settings', body: { patch } }, { ...env(id), sessionId: SID, ...e }).then((r) => (r.ok ? 'ok' : r.json)),
};
const refusedText = (r) => String(r?.message || r?.error || r);
async function withGen(ctx, fn) {
  const { setCurrentGen, clearCurrentGenIfMatches } = await import('../runtime/gen.mjs');
  const gen = { sessionId: SID, events: [], subscribers: new Set(), abort: new AbortController(), done: false, cwd: tmp };
  setCurrentGen(ctx.key, gen);
  try { return await fn(gen); } finally { gen.done = true; clearCurrentGenIfMatches(ctx.key, gen); }
}
async function answerCard(gen, pick, nth = 0) {
  const { handleAnswer } = await import('../runtime/questions.mjs');
  let q = null;
  for (let i = 0; i < 200 && !q; i++) { q = gen.events.filter((e) => e.type === 'question')[nth]; if (!q) await new Promise((r) => setTimeout(r, 5)); }
  assert.ok(q, '弹了卡');
  const send = async (mark) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ qid: q.qid, answers: [{ selected: [pick] }] }))]), { headers: {}, ...mark });
    let status = 0;
    await handleAnswer(req, { writeHead: (c) => { status = c; }, end() {} }, { identify: () => adminId });
    return status;
  };
  assert.equal(await send({ [INTERNAL_IDENTITY]: adminId }), 403, '助手不能替用户答这张卡');
  assert.equal(await send({}), 200);
  return q;
}

for (const [name, call] of Object.entries(VIA)) {
  test(`${name} 关掉「敏感操作须本人批准」：弹仅限本人的卡，点允许才写、点不允许不写；开回来不问`, async () => {
    await withGen(admin, async (gen) => {
      const no = call(admin, adminId, { userOnlyCards: false, autoResumeOnRestart: false });
      const q = await answerCard(gen, '不允许');
      assert.match(q.questions[0].question, /关闭「敏感操作须本人批准」/);
      assert.match(refusedText(await no), /用户没有同意/);
      assert.equal(own(admin), true);
      assert.equal(S.getClaudeSettings(admin).autoResumeOnRestart, true, '整批不写');

      const yes = call(admin, adminId, { userOnlyCards: false });
      await answerCard(gen, '允许', 1);
      assert.equal(await yes, 'ok');
      assert.equal(own(admin), false);
      // 已经关着、开回来、改别的：都不问
      for (const v of [{ userOnlyCards: false }, { userOnlyCards: true }, { userOnlyCards: null }, { autoResumeOnRestart: true }]) assert.equal(await call(admin, adminId, v), 'ok');
      assert.equal(gen.events.filter((e) => e.type === 'question').length, 2);
      assert.equal(own(admin), true);
    });
  });

  test(`${name} 关掉它却没有能弹卡的会话：不写，说明由用户到设置里关`, async () => {
    for (const e of [{}, { sessionId: '' }, { instance: 'codex' }, { via: 'http', sessionId: '' }]) {
      assert.match(refusedText(await call(admin, adminId, { userOnlyCards: false }, e)), /设置 › 协作/, JSON.stringify(e));
      assert.equal(own(admin), true);
    }
    // 别人账号下同名的会话不算
    await withGen(admin, async (gen) => {
      assert.match(refusedText(await call(member, memberId, { userOnlyCards: false })), /设置 › 协作/);
      assert.equal(gen.events.length, 0);
    });
    assert.equal(own(member), true);
  });
}

test('同一个会话接连要关：只弹一张卡；本来就不合法的一批直接报错，不去问用户', async () => {
  await withGen(admin, async (gen) => {
    const both = [VIA['api.call'](admin, adminId, { userOnlyCards: false }), VIA['settings.claude_set'](admin, adminId, { userOnlyCards: false })];
    await answerCard(gen, '不允许');
    for (const r of await Promise.all(both)) assert.match(refusedText(r), /用户没有同意/);
    assert.match(refusedText(await VIA['api.call'](admin, adminId, { userOnlyCards: false, nope: 1 })), /unknown setting/);
    assert.equal(gen.events.filter((e) => e.type === 'question').length, 1);
    assert.equal(own(admin), true);
  });
});

test('用户自己在设置页上关：照旧当场写，不弹卡', async () => {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ patch: { userOnlyCards: false } }))]), { method: 'POST', url: '/api/claude/settings', headers: {}, fromUser: true });
  let status = 0;
  await new Promise((done) => {
    const res = { headersSent: false, writeHead(c) { status = c; this.headersSent = true; }, setHeader() {}, on() {}, end: done };
    router.dispatch(req, res);
  });
  assert.equal(status, 200);
  assert.equal(own(admin), false);
  S.setClaudeSettings(admin, { userOnlyCards: null });
});

test('成员：看不到主机级 / 管理员项，改不了；自己的项照改', async () => {
  const r = await run(member, memberId, 'settings.claude');
  assert.equal(item(r, 'allowBypass'), undefined);
  assert.equal(item(r, 'crossSessionInbound'), undefined);
  assert.ok(item(r, 'autoResumeOnRestart'));
  assert.equal(await code(run(member, memberId, 'settings.claude_set', { values: { allowBypass: true }, confirm: true })), 'forbidden');
  await run(member, memberId, 'settings.claude_set', { values: { autoResumeOnRestart: false } });
  assert.equal(S.getClaudeSettings(member).autoResumeOnRestart, false);
  assert.equal(S.getClaudeSettings(admin).autoResumeOnRestart, true, '各管各的');
});

test('chat.models：订阅模型 + 自己的自定义模型，Key 不出服务端，成员看不到主机的服务', async () => {
  P.createProvider({ name: '测试服务', baseUrl: 'https://api.example.com', apiKey: 'sk-secret-should-not-leak', models: [{ id: 'm-one', label: 'M One' }] });
  const r = await run(admin, adminId, 'chat.models');
  assert.ok(r.builtin.models.length > 0 && r.builtin.default);
  assert.equal(r.custom.length, 1);
  assert.match(r.custom[0].id, /^custom:p-[0-9a-f]+:m-one$/);
  assert.equal(r.custom[0].provider, '测试服务');
  assert.equal(r.services[0].hasKey, true);
  assert.doesNotMatch(JSON.stringify(r), /sk-secret|keyTail/);
  const m = await run(member, memberId, 'chat.models');
  assert.equal(m.custom.length, 0, '成员的注册表是自己那份');
  assert.equal(m.maxServices, P.MEMBER_MAX_PROVIDERS);
});

test('overview：被服务重启打断、还没人看过的会话列在 claude.interrupted', async () => {
  const root = path.join(tmp, 'inflight');
  mkdirSync(root, { recursive: true });
  const sid = '0123abcd-0000-4000-8000-000000000001';
  writeFileSync(path.join(root, 'inflight-runs.json'), JSON.stringify([{ key: admin.key, sessionId: sid, userText: '整理周报', startedAt: Date.now() - 5000, cwd: tmp }]));
  inflight.initInflight(root);
  const o = await run(admin, adminId, 'overview');
  assert.deepEqual(o.claude.interrupted.map((x) => [x.sessionId, x.prompt]), [[sid, '整理周报']]);
  inflight.setResuming(admin.key, sid, true);
  assert.equal((await run(admin, adminId, 'overview')).claude.interrupted[0].autoResume, true);
  assert.equal((await run(member, memberId, 'overview')).claude.interrupted, undefined, '别人的看不到');
});

test('死在启动准备阶段的会话：overview 与 chat.wait 都让调用方重新发送原消息，标记清掉后仍认得出', async () => {
  const root = path.join(tmp, 'inflight-prep');
  mkdirSync(root, { recursive: true });
  const dead = (sessionId, extra) => {
    const { file } = sessionPaths(sessionId, admin.cwd, admin.configDir);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, [
      { type: 'user', uuid: 'u-1', sessionId, message: { role: 'user', content: '早先的问题' } },
      { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', sessionId, message: { role: 'assistant', content: [{ type: 'text', text: '早先的回答' }] } },
    ].map((o) => JSON.stringify(o) + '\n').join(''));
    return { key: admin.key, sessionId, userText: '整理周报', startedAt: Date.now() - 5000, cwd: admin.cwd, configDir: admin.configDir, ...extra };
  };
  const [prep, mid] = ['0123abcd-0000-4000-8000-000000000002', '0123abcd-0000-4000-8000-000000000003'];
  writeFileSync(path.join(root, 'inflight-runs.json'), JSON.stringify([dead(prep, { prep: Date.now() }), dead(mid)]));
  inflight.initInflight(root);
  const o = await run(admin, adminId, 'overview');
  assert.deepEqual(o.claude.interrupted.filter((x) => [prep, mid].includes(x.sessionId)).map((x) => [x.sessionId, x.undelivered]).sort(), [[prep, true], [mid, undefined]]);
  for (const seen of [false, true]) {
    if (seen) for (const sid of [prep, mid]) inflight.clearInterrupted(admin.key, sid);
    const [p, m] = [await run(admin, adminId, 'chat.wait', { sessionId: prep, timeout: 0 }), await run(admin, adminId, 'chat.wait', { sessionId: mid, timeout: 0 })];
    assert.deepEqual([p.status, p.undelivered], ['interrupted', true]);
    assert.match(p.next, /重新发送/);
    assert.deepEqual([m.status, m.undelivered], ['interrupted', undefined]);
    assert.match(m.next, /继续/);
  }
});

test('whoami：带部署形态 hosting 与发行版品牌（本体不带 distro）', async () => {
  const w = await run(admin, adminId, 'whoami');
  assert.ok(['host', 'server'].includes(w.server.hosting));
  assert.equal(w.server.brand, 'The Bridge');
  assert.equal(w.server.distro, undefined);
});

// 会启动插件系统，放最后：前面各条按没启动（功能都算开着）跑
test('settings.claude：某个自带功能的设置，功能关着就不列，打开又列出来', async (t) => {
  const KEY = 'phoneOperatorMaxTurns', ID = 'phone-control';
  const { kernel } = await import('../plugins/state.mjs');
  kernel.register({ id: ID, name: ID, source: 'local', dir: tmp, pluginApi: 3, load: async () => ({ apply() {} }) });
  t.after(() => kernel.stop());
  await kernel.start();
  await kernel.setEnabled(ID, true);
  assert.equal(item(await run(admin, adminId, 'settings.claude'), KEY).value, 80);
  await kernel.setEnabled(ID, false);
  const off = await run(admin, adminId, 'settings.claude');
  assert.equal(item(off, KEY), undefined);
  assert.ok(item(off, 'questionTimeout'), '别的项照列');
  await kernel.setEnabled(ID, true);
  assert.ok(item(await run(member, memberId, 'settings.claude'), KEY));
});
