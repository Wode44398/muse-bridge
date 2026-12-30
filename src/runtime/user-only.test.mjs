// 只能用户本人答的卡（userOnly）：谁算「助手」只看这次请求最后生效的那张凭据，次序与 auth.mjs 判管理员、identity.mjs 认账号一致。
// 两个方向都钉住：助手经接口来答一律拒、卡留着；本人（主令牌、扫码登录、成员账号、本机无鉴权控制台）照常能答。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const MASTER = 'user-only-master-token-0123456789';
process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'user-only-root-'));
after(() => { try { rmSync(process.env.BRIDGE_DATA_ROOT, { recursive: true, force: true }); } catch {} });
// 多用户开着才认成员账号的登录
writeFileSync(path.join(process.env.BRIDGE_DATA_ROOT, 'config.json'), JSON.stringify({ port: 8787, token: MASTER, features: { multiUser: true } }));
const users = await import('../users.mjs');
const { createAuth } = await import('../auth.mjs');
const { makeIdentify, INTERNAL_IDENTITY } = await import('./identity.mjs');
const { handleAnswer, waitForAnswer, pendingQuestions, sessionQuestions } = await import('./questions.mjs');
const U = await import('./user-only.mjs');

const auth = createAuth(MASTER, false, { isAdminSession: users.isAdminSession, isUserSession: (t) => !!users.getSession(t) });
const identify = makeIdentify(auth);
U.setEffectiveToken(auth.effectiveToken);

const nina = await users.createUser('nina', 'password-1234', 'user');
assert.ok(!nina.error, nina.error);
const ninaId = nina.id || nina.name;
const T = {
  master: MASTER,
  adminLogin: users.createAdminSession({ gen: auth.gen, label: 'phone' }),
  adminKey: users.createAgentKey({ admin: true, gen: auth.gen }, { label: 'bot' }).token,
  userLogin: users.createSession(ninaId),
  userKey: users.createAgentKey({ user: ninaId }, { label: 'bot' }).token,
};
const ck = (name, v) => `${name}=${encodeURIComponent(v)}`;
function reqOf({ bearer = '', cookies = [], internal = null } = {}, body = '') {
  const req = Readable.from([Buffer.from(body)]);
  Object.assign(req, { method: 'POST', url: '/api/answer', socket: {}, headers: { ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(cookies.length ? { cookie: cookies.join('; ') } : {}) } });
  if (internal) req[INTERNAL_IDENTITY] = internal;
  return req;
}
async function post(qid, who, extra = { decision: 'once' }) {
  let status = 0, text = '';
  await handleAnswer(reqOf(who, JSON.stringify({ qid, ...extra })), { writeHead: (c) => { status = c; }, end: (x) => { text = String(x || ''); } }, { identify });
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status, text, json };
}
let seq = 0;
function card(ownerKey, opts) {
  const qid = 'perm-uo' + (++seq);
  const got = { value: undefined };
  waitForAnswer(qid, undefined, 0, ownerKey, opts).then((v) => { got.value = v; }, () => {});
  return { qid, got };
}

// [说明, 凭据, 卡属于谁]
const ASSISTANTS = [
  ['进程内请求（管理员）', { internal: { kind: 'admin', user: null } }, 'admin'],
  ['进程内请求（成员）', { internal: { kind: 'user', user: ninaId } }, 'u:' + ninaId],
  ['管理员的 agent 密钥走 Bearer', { bearer: T.adminKey }, 'admin'],
  ['管理员的 agent 密钥放在登录 cookie 里', { cookies: [ck('bridge_auth', T.adminKey)] }, 'admin'],
  ['成员的 agent 密钥走 Bearer', { bearer: T.userKey }, 'u:' + ninaId],
  ['成员的 agent 密钥放在登录 cookie 里', { cookies: [ck('bridge_user', T.userKey)] }, 'u:' + ninaId],
  ['agent 密钥走 Bearer，浏览器里另有正常登录', { bearer: T.adminKey, cookies: [ck('bridge_auth', T.adminLogin)] }, 'admin'],
  ['Bearer 已失效、回落到 agent 密钥 cookie', { bearer: 'stale', cookies: [ck('bridge_auth', T.adminKey)] }, 'admin'],
];
const PEOPLE = [
  ['主令牌', { bearer: T.master }, 'admin'],
  ['管理员登录走 Bearer', { bearer: T.adminLogin }, 'admin'],
  ['管理员登录走 cookie', { cookies: [ck('bridge_auth', T.adminLogin)] }, 'admin'],
  ['成员登录走 Bearer', { bearer: T.userLogin }, 'u:' + ninaId],
  ['成员登录走 cookie', { cookies: [ck('bridge_user', T.userLogin)] }, 'u:' + ninaId],
  ['管理员登录，残留管理员 agent 密钥 cookie', { bearer: T.adminLogin, cookies: [ck('bridge_auth', T.adminKey)] }, 'admin'],
  ['管理员登录 cookie，残留成员 agent 密钥 cookie', { cookies: [ck('bridge_user', T.userKey), ck('bridge_auth', T.adminLogin)] }, 'admin'],
  ['成员登录，残留管理员 agent 密钥 cookie', { bearer: T.userLogin, cookies: [ck('bridge_auth', T.adminKey)] }, 'u:' + ninaId],
  ['成员登录，残留成员 agent 密钥 cookie', { bearer: T.userLogin, cookies: [ck('bridge_user', T.userKey)] }, 'u:' + ninaId],
];

for (const [what, who, owner] of ASSISTANTS) {
  test('助手答 userOnly 卡被拒、卡还在：' + what, async () => {
    const c = card(owner, { userOnly: true });
    for (const extra of [{ decision: 'once' }, { decision: 'always' }, { decision: 'deny' }, { cancelled: true }]) {
      const r = await post(c.qid, who, extra);
      assert.equal(r.status, 403);
      assert.deepEqual([r.json?.ok, r.json?.code, r.json?.error], [false, 'user_only', who.internal ? U.USER_ONLY_REASON : U.USER_ONLY_KEY_REASON]);
    }
    assert.ok(pendingQuestions.has(c.qid));
    assert.equal(c.got.value, undefined);
    pendingQuestions.get(c.qid).settle(null);
  });
  test('助手答普通卡照旧：' + what, async () => {
    const c = card(owner);
    assert.equal((await post(c.qid, who)).status, 200);
    assert.equal(c.got.value?.decision, 'once');
  });
}
for (const [what, who, owner] of PEOPLE) {
  test('本人答 userOnly 卡照常：' + what, async () => {
    const c = card(owner, { userOnly: true });
    assert.equal((await post(c.qid, who)).status, 200);
    assert.equal(c.got.value?.decision, 'once');
  });
}

test('给会话里助手看的拒绝文案不教换登录方式；拿 agent 密钥登录的界面才提示', () => {
  assert.match(U.USER_ONLY_REASON, /请提醒用户打开该会话处理/);
  assert.doesNotMatch(U.USER_ONLY_REASON, /登录|令牌|扫码|密钥/);
  assert.match(U.USER_ONLY_KEY_REASON, /扫码或访问令牌登录/);
});

test('本机无鉴权控制台：网络来的算本人，进程内请求仍算助手', () => {
  const open = createAuth('', true);
  U.setEffectiveToken(open.effectiveToken);
  try {
    assert.equal(open.effectiveToken(reqOf({ cookies: [ck('bridge_auth', T.adminKey)] })), '', '无鉴权时谁的凭据都不看');
    assert.equal(U.assistantCaller(reqOf({ cookies: [ck('bridge_auth', T.adminKey)] })), false);
    assert.equal(U.assistantCaller(reqOf({ internal: { kind: 'admin' } })), true);
  } finally { U.setEffectiveToken(auth.effectiveToken); }
});

test('只登记在会话表里的 userOnly（其它页自己的同意卡）同样拦；归属不对的本人照旧 403', async () => {
  const c = card('admin');
  sessionQuestions.set('s-table', { qid: c.qid, ownerKey: 'admin', userOnly: true, questions: [] });
  assert.equal((await post(c.qid, { bearer: T.adminKey })).json?.code, 'user_only');
  assert.equal((await post(c.qid, { bearer: T.adminLogin })).status, 200);
  sessionQuestions.clear();
  const d = card('admin', { userOnly: true });
  const r = await post(d.qid, { bearer: T.userLogin });
  assert.deepEqual([r.status, r.text], [403, 'forbidden']);
  pendingQuestions.get(d.qid).settle(null);
});

test('isAgentKey：只认在册的 agent 密钥，不改「最近使用」', () => {
  const file = path.join(process.env.BRIDGE_DATA_ROOT, 'sessions.json');
  let before = null; try { before = readFileSync(file, 'utf8'); } catch {}
  assert.deepEqual([T.adminKey, T.userKey, T.adminLogin, T.userLogin, MASTER, 'bak_unknown', '', undefined].map((x) => users.isAgentKey(x)),
    [true, true, false, false, false, false, false, false]);
  let after = null; try { after = readFileSync(file, 'utf8'); } catch {}
  assert.equal(after, before);
});

test('服务端入口把生效凭据的读法接上了（没接上时 agent 密钥会被当成本人）', () => {
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(src, /setEffectiveToken\(effectiveToken\)/);
});

test('助手的三条现成入口（会话协作的 answer、chat.answer、直接答）都说清是 user_only，普通卡照旧能答', async () => {
  const { setInternalRouter } = await import('../agent-api/internal.mjs');
  const { answerCard, pendingOf } = await import('./claude-pending.mjs');
  const { claudeActions } = await import('../collab/claude-manage.mjs');
  await import('../agent-api/ops/chat.mjs');
  const { getOp } = await import('../agent-api/registry.mjs');
  setInternalRouter({ dispatch: async (req, res) => { await handleAnswer(req, res, { identify }); return true; } });
  const ctx = { kind: 'admin', key: 'admin' };
  const sid = 'aaaaaaaa-bbbb-4ccc-8ddd-00000000uo01';
  const put = (opts) => {
    const c = card('admin', opts);
    sessionQuestions.set(sid, { qid: c.qid, kind: 'permission', ownerKey: 'admin', questions: [], ts: Date.now(), ...opts });
    return c;
  };
  const locked = put({ userOnly: true });
  assert.deepEqual(pendingOf(ctx, sid), [], '不列给助手看');
  for (const decision of ['once', 'always', 'auto', 'deny']) {
    const m = await claudeActions.answer(ctx, sid, { id: locked.qid, decision });
    assert.deepEqual([m.ok, m.code, m.reason], [false, 'user_only', U.USER_ONLY_REASON]);
    const a = await answerCard(ctx, { id: locked.qid, decision });
    assert.deepEqual([a.ok, a.code], [false, 'user_only']);
    await assert.rejects(getOp('chat.answer').handler(ctx, { id: locked.qid, decision }, {}), (e) => e.code === 'forbidden' && e.message === U.USER_ONLY_REASON);
  }
  assert.equal(locked.got.value, undefined);
  pendingQuestions.get(locked.qid).settle(null);
  sessionQuestions.clear();
  const c1 = put({}), c2 = put({});
  assert.equal((await claudeActions.answer(ctx, sid, { id: c1.qid, decision: 'once' })).ok, true);
  assert.equal((await getOp('chat.answer').handler(ctx, { id: c2.qid, decision: 'always' }, {})).answered, true);
  assert.deepEqual([c1.got.value?.decision, c2.got.value?.decision], ['once', 'always']);
  sessionQuestions.clear();
});

test('设置「敏感操作须本人批准」：缺省开；关掉才不区分；读不出来按开着算', async () => {
  const { setClaudeSettings } = await import('./claude-settings.mjs');
  const ctx = { kind: 'user', key: 'u:switch', dataDir: mkdtempSync(path.join(process.env.BRIDGE_DATA_ROOT, 'sw-')) };
  assert.equal(U.userOnlyOn(ctx), true);
  setClaudeSettings(ctx, { userOnlyCards: false });
  assert.equal(U.userOnlyOn(ctx), false);
  setClaudeSettings(ctx, { userOnlyCards: true });
  assert.equal(U.userOnlyOn(ctx), true);
  for (const bad of [null, undefined, {}]) assert.equal(U.userOnlyOn(bad), true);
});
