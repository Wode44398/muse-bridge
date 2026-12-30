// ctx.chat.run({ agent: 'agy' }) 的核心一侧：授权与 Claude 分开、不认识的 agent 报错、会话映射与额度、归档只动自己的会话。
// 执行器是假的（真扩展那一侧连假 agy 进程走一遍，见 modules/agy/server/plugin-turn.test.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-agy-'));
for (const d of ['users', 'vault', 'claude']) mkdirSync(path.join(tmp, d), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 18990, token: 'plugin-agy-test-token-1234567890', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true } }));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.BRIDGE_PLUGINS_STATE = path.join(tmp, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(tmp, 'plugins');

const { kernel } = await import('./state.mjs');
const { installMixins } = await import('./host.mjs');
const { normalizeSchema } = await import('../kernel/schema.mjs');
const users = await import('../users.mjs');
const chat = await import('./chat.mjs');
const { contextFor, userIdentity } = await import('../runtime/identity.mjs');
const { localArchiveFlag } = await import('../runtime/session-archive.mjs');
const { clearBackgroundSession, isBackgroundSession, pluginSessions } = await import('../runtime/gen.mjs');
const { forgetArchived, getArchiveState, setArchived } = await import('../runtime/session-archive.mjs');
const { riskyGrants, builtinOptions, pluginView } = await import('../routes/plugins.mjs');
const { linkLocal, reloadPlugin } = await import('./discover.mjs');
const { setClaudeSettings } = await import('../runtime/claude-settings.mjs');
const { setInternalRouter } = await import('../agent-api/internal.mjs');
const { callOp } = await import('../agent-api/registry.mjs');
await import('../agent-api/ops/index.mjs');
let engines = {};
try { engines = await import('./chat-engine.mjs'); } catch {}

installMixins();
kernel.provide('router', { on: () => () => {}, use: () => () => {}, prefix: () => () => {}, has: () => false });

let n = 0;
async function addPlugin(schema, config) {
  const id = 'agy-' + (++n);
  let api;
  await kernel.register({ id, name: id, source: 'local', dir: tmp, pluginApi: 3, config: schema, load: async () => ({ apply: (ctx) => { api = ctx; } }) });
  if (config) await kernel.setConfig(id, config, { confirmGrant: true });
  return { id, get ctx() { return api; } };
}
const CHAT = { type: 'user', grant: 'chat', allowHost: true };
const AGY = { type: 'user', grant: 'chat.agy', allowHost: true };
const fail = (p) => p.then(() => null, (e) => e);

// 假 agy：记下每次收到什么
const agyCalls = [];
const archived = [];
const opened = [];
let nextRefusal = null;
let reply = null;
const fakeAgy = {
  refusal: () => nextRefusal,
  async run(uctx, o) {
    agyCalls.push({ user: uctx.user, kind: uctx.kind, ...o });
    if (reply) { const r = reply(o); if (r) return r; }
    const sid = o.resume || 'agy-sess-' + agyCalls.length;
    opened.push([uctx.user, sid, o.plugin]);
    o.onInit?.(sid);
    o.onEvent?.({ type: 'text', text: '在想' });
    return { sessionId: sid, isError: false, answer: '答：' + o.prompt, text: '在想答：' + o.prompt, notes: [], files: [], costUsd: 0 };
  },
  opened: (uctx, sid, plugin) => opened.some((x) => x[0] === uctx.user && x[1] === sid && x[2] === plugin),
  async archive(uctx, sid, on) { archived.push([uctx.user || uctx.kind, sid, on]); return true; },
};
const claudeCalls = [];
async function claudeRunner(uctx, o) {
  claudeCalls.push(o);
  const sid = o.resume || '00000000-0000-4000-8000-' + String(claudeCalls.length).padStart(12, '0');
  o.onInit?.(sid);
  return { sessionId: sid, text: '答', answer: '答', isError: false, files: [], costUsd: 0.5 };
}

test.before(async () => {
  await kernel.start();
  engines._setTestEngine?.('agy', fakeAgy);
  chat._setTestRunner(claudeRunner);
  await users.createUser('alice', 'alice-pass-123', 'user');
  await users.createUser('bob', 'bob-pass-123', 'user');
  await users.createUser('boss', 'boss-pass-123', 'pro');
});
test.after(async () => { await kernel.stop(); chat._setTestRunner(null); engines._setTestEngine?.('agy', null); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('授权字段：chat.agy 是单独的一种，写别的照旧报错', () => {
  assert.doesNotThrow(() => normalizeSchema({ x: { type: 'user', grant: 'chat.agy' } }));
  assert.doesNotThrow(() => normalizeSchema({ x: { type: 'array', items: { type: 'user', grant: 'chat.agy' } } }));
  assert.throws(() => normalizeSchema({ x: { type: 'user', grant: 'chat.codex' } }), /grant/);
});

test('只授权过 Claude 的账号跑不了 Antigravity，只授权过 Antigravity 的也跑不了 Claude', async () => {
  const old = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  assert.throws(() => old.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }), /没有授权.*Antigravity.*chat\.agy/s);
  const only = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  assert.throws(() => only.ctx.chat.run({ as: 'alice', message: 'hi' }), /没有授权/);
  assert.throws(() => only.ctx.files.root('alice'), /没有授权/, '工作区文件仍按 chat 授权');
  assert.equal((await only.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }).result).ok, true);
});

test('插件动不了没授权的账号：成员自己的账号、主机、别人的会话都碰不到', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const before = agyCalls.length;
  assert.throws(() => p.ctx.chat.run({ as: 'bob', message: 'hi', agent: 'agy' }), /没有授权/);
  assert.throws(() => p.ctx.chat.run({ as: '@host', message: 'hi', agent: 'agy' }), /没有授权/);
  assert.throws(() => p.ctx.chat.run({ as: p.ctx.sandbox('x'), message: 'hi', agent: 'agy' }), /沙箱.*账号/s);
  assert.throws(() => p.ctx.chat.sessionOf('bob', 'default', { agent: 'agy' }), /没有授权/);
  assert.throws(() => p.ctx.chat.reset('bob', 'default', { agent: 'agy' }), /没有授权/);
  assert.match((await fail(p.ctx.chat.archive('bob', 'default', { agent: 'agy' }))).message, /没有授权/);
  assert.equal(agyCalls.length, before, '一次都没真跑');
});

test('不认识的 agent 当场报错，不当成 Claude', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  const before = claudeCalls.length;
  for (const agent of ['codex', 'AGY', 'x', 1, {}]) assert.throws(() => p.ctx.chat.run({ as: 'alice', message: 'hi', agent }), /不支持.*claude.*agy/s);
  assert.equal(claudeCalls.length, before);
  for (const agent of [undefined, null, 'claude']) assert.equal((await p.ctx.chat.run({ as: 'alice', message: 'hi', agent }).result).ok, true);
});

test('agy 用不上的参数当场报错；history 明确报不支持', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const run = (o) => () => p.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy', ...o });
  assert.throws(run({ tools: [{ name: 't', description: 'd', schema: {}, handler: () => '' }] }), /tools/);
  assert.throws(run({ clean: true }), /clean/);
  assert.throws(run({ fast: true }), /fast/);
  assert.match((await fail(p.ctx.chat.history('alice', 'default', { agent: 'agy' }))).message, /不支持/);
});

test('同一个 session 键下 Claude 与 Antigravity 各记各的会话，续写互不串', async () => {
  const p = await addPlugin({ runAs: CHAT, agyAs: AGY }, { runAs: 'alice', agyAs: 'alice' });
  const c = await p.ctx.chat.run({ as: 'alice', session: 's', message: '1' }).result;
  const evs = [];
  const t = p.ctx.chat.run({ as: 'alice', session: 's', message: '2', agent: 'agy', model: 'm1', effort: 'high', format: 'plain', prompt: '补充说明' });
  for await (const e of t.events) evs.push(e.type);
  const a = await t.result;
  assert.deepEqual(evs, ['queued', 'start', 'text', 'done']);
  assert.equal(a.text, '答：2');
  assert.notEqual(a.sessionId, c.sessionId);
  assert.equal(p.ctx.chat.sessionOf('alice', 's'), c.sessionId);
  assert.equal(p.ctx.chat.sessionOf('alice', 's', { agent: 'agy' }), a.sessionId);
  const first = agyCalls.at(-1);
  assert.equal(first.model, 'm1');
  assert.equal(first.effort, 'high');
  assert.equal(first.plugin, p.id);
  assert.match(first.append, /无人|不在 bridge 界面/);
  assert.match(first.append, /纯文本/);
  assert.match(first.append, /补充说明/);
  await p.ctx.chat.run({ as: 'alice', session: 's', message: '3', agent: 'agy' }).result;
  assert.equal(agyCalls.at(-1).resume, a.sessionId, '同键续写');
  assert.equal(p.ctx.chat.reset('alice', 's', { agent: 'agy' }), true);
  assert.equal(p.ctx.chat.sessionOf('alice', 's', { agent: 'agy' }), null);
  assert.equal(p.ctx.chat.sessionOf('alice', 's'), c.sessionId, '忘掉 agy 的不影响 Claude 的');
  // 拿 session 名拼不出另一家的键
  assert.equal(p.ctx.chat.sessionOf('alice', 'agy\u0000alice\u0000s'), null);
});

test('后台会话：新开时把标记交给 Antigravity；续聊忽略并说明；没传就不提', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const run = (o) => p.ctx.chat.run({ as: 'alice', session: 'bg', message: 'hi', agent: 'agy', ...o }).result;
  const a = await run({ background: true });
  assert.deepEqual([agyCalls.at(-1).background, a.background, 'note' in a], [true, true, false]);
  const b = await run({ background: true });
  assert.equal(b.ok, true, '续聊不报错');
  assert.deepEqual([agyCalls.at(-1).resume, !!agyCalls.at(-1).background, b.background], [a.sessionId, false, false]);
  assert.match(b.note, /background/);
  const c = await run({});
  assert.deepEqual(['background' in c, 'note' in c], [false, false]);
  reply = (o) => (o.resume ? { sessionId: null, isError: true, text: '会话找不到了', startupReason: 'resume_target_not_found' } : null);
  const d = await run({ background: true });
  reply = null;
  assert.deepEqual([agyCalls.at(-1).background, d.background], [true, true], '记着的会话没了、重新开的也在后台');
  assert.equal(p.ctx.has('chat.background'), true);
});

test('用户关闭了后台会话：两家都照常执行、开成普通会话并说明，标记没记上；重新打开后新开的才在后台', async () => {
  const p = await addPlugin({ runAs: CHAT, agyAs: AGY }, { runAs: 'alice', agyAs: 'alice' });
  const alice = contextFor(userIdentity(users.accountId(users.getUser('alice'))));
  const run = (agent, o) => p.ctx.chat.run({ as: 'alice', session: 'sw', message: 'hi', background: true, agent, ...o }).result;
  setClaudeSettings(alice, { backgroundSessions: false });
  try {
    for (const agent of ['claude', 'agy']) {
      const r = await run(agent);
      assert.deepEqual([r.ok, r.background], [true, false], agent);
      assert.match(r.note, /用户关闭了后台会话/);
      assert.match((await run(agent)).note, /续聊/, agent);
      if (agent === 'claude') assert.equal(isBackgroundSession(r.sessionId), false); else assert.equal('background' in agyCalls.at(-2), false);
    }
  } finally { setClaudeSettings(alice, { backgroundSessions: true }); }
  for (const agent of ['claude', 'agy']) assert.equal((await run(agent, { session: 'sw2' })).background, true, agent);
});

test('Claude 后台会话：开出来就记成后台；续聊不改动并说明；没传、传错的不记', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  const run = (o) => p.ctx.chat.run({ as: 'alice', session: 'bg', message: 'hi', ...o }).result;
  const a = await run({ background: true });
  assert.deepEqual([a.ok, a.background, 'note' in a, isBackgroundSession(a.sessionId)], [true, true, false, true]);
  // 用户取消过后台：插件接着续聊不会又标回去
  clearBackgroundSession(a.sessionId);
  const b = await run({ background: true });
  assert.deepEqual([b.sessionId, b.ok, b.background, isBackgroundSession(a.sessionId)], [a.sessionId, true, false, false]);
  assert.match(b.note, /background/);
  const c = await run({ session: 'plain', background: false });
  assert.deepEqual([c.ok, 'background' in c, isBackgroundSession(c.sessionId)], [true, false, false]);
  assert.throws(() => run({ background: 'yes' }), /background/);
});

test('用不了时给 forbidden：不跑、不记用量、不动账号额度', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const quota = () => JSON.stringify(users.getUser('alice').usage || null);
  const q0 = quota();
  const n0 = agyCalls.length;
  nextRefusal = { title: '用不了', message: '改用服务账号' };
  const r = await p.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }).result;
  nextRefusal = null;
  assert.equal(r.code, 'forbidden');
  assert.equal(r.ok, false);
  assert.match(r.text, /用不了.*改用服务账号/s);
  assert.equal(agyCalls.length, n0);
  assert.equal(p.ctx.chat.usage().today.turns, 0);
  assert.equal(quota(), q0);
  assert.equal((await p.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }).result).ok, true);
  assert.equal(p.ctx.chat.usage().today.turns, 1, '一轮只记一次');
});

test('记着的会话没了：忘掉它开新对话；引擎抛错算 engine', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const a = await p.ctx.chat.run({ as: 'alice', message: '1', agent: 'agy' }).result;
  reply = (o) => (o.resume ? { sessionId: null, isError: true, text: '会话找不到了', startupReason: 'resume_target_not_found' } : null);
  const b = await p.ctx.chat.run({ as: 'alice', message: '2', agent: 'agy' }).result;
  assert.equal(b.ok, true);
  assert.notEqual(b.sessionId, a.sessionId);
  reply = () => { throw new Error('坏了'); };
  const c = await p.ctx.chat.run({ as: 'alice', message: '3', agent: 'agy' }).result;
  reply = null;
  assert.deepEqual([c.code, c.text], ['engine', '坏了']);
});

test('归档：只动本插件登记过的会话，别的插件的同名会话碰不到', async () => {
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const q = await addPlugin({ agyAs: AGY }, { agyAs: 'alice' });
  const a = await p.ctx.chat.run({ as: 'alice', session: 's', message: '1', agent: 'agy' }).result;
  archived.length = 0;
  assert.equal(await q.ctx.chat.archive('alice', 's', { agent: 'agy' }), false, '别的插件没有这段会话');
  assert.equal(await p.ctx.chat.archive('alice', a.sessionId, { agent: 'agy' }), false, '真实会话 id 当键用不算');
  assert.equal(await q.ctx.chat.archive('alice', { sessionId: a.sessionId }, { agent: 'agy' }), false, '别的插件拿着会话 id 也不行');
  assert.deepEqual(archived, []);
  assert.equal(await p.ctx.chat.archive('alice', 's', { agent: 'agy' }), true);
  assert.equal(await p.ctx.chat.archive('alice', 's', { agent: 'agy', archived: false }), true);
  assert.deepEqual(archived.map((x) => x.slice(1)), [[a.sessionId, true], [a.sessionId, false]]);
  assert.match((await fail(p.ctx.chat.archive('alice', 's', { agent: 'zz' }))).message, /不支持/);
});

test('归档 Claude 会话：记进该账号的归档；续写就取消归档；沙箱会话说明不支持', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  const uctx = contextFor(userIdentity(users.accountId(users.getUser('alice'))));
  const c = await p.ctx.chat.run({ as: 'alice', session: 's', message: '1' }).result;
  assert.equal(await p.ctx.chat.archive('alice', 's'), true);
  assert.equal(!!localArchiveFlag(uctx, c.sessionId), true);
  await p.ctx.chat.run({ as: 'alice', session: 's', message: '2' }).result;
  assert.equal(!!localArchiveFlag(uctx, c.sessionId), false);
  assert.match((await fail(p.ctx.chat.archive(p.ctx.sandbox('k'), 's'))).message, /沙箱/);
});

test('给有命令行的账号新授权 Antigravity 要确认，哪怕它已经授权过 Claude', async () => {
  const p = await addPlugin({ runAs: CHAT, agyAs: AGY, more: { type: 'array', items: { type: 'user', grant: 'chat.agy' } } }, { runAs: 'boss' });
  assert.deepEqual(riskyGrants(p.id, { runAs: 'boss' }), []);
  const bossId = users.accountId(users.getUser('boss'));
  assert.deepEqual(riskyGrants(p.id, { runAs: 'boss', agyAs: 'boss' }), [{ id: bossId, name: 'boss', host: false, grant: 'chat.agy' }]);
  assert.deepEqual(riskyGrants(p.id, { runAs: '@host', more: ['@host'] }).map((x) => [x.id, x.grant]), [['@host', 'chat'], ['@host', 'chat.agy']]);
  assert.deepEqual(builtinOptions('users', { grant: 'chat.agy', allowHost: true })[0].value, '@host');
});

test('普通档账号授权 Antigravity 也要确认；插件不能给自己授权，也不能预选账号', async () => {
  const schema = { runAs: CHAT, agyAs: AGY, more: { type: 'array', items: { type: 'user', grant: 'chat.agy' }, default: [] } };
  const p = await addPlugin(schema, { agyAs: 'alice', more: ['alice'] });
  const bobId = users.accountId(users.getUser('bob'));
  assert.deepEqual(riskyGrants(p.id, { runAs: 'bob', agyAs: 'bob' }), [{ id: bobId, name: 'bob', host: false, grant: 'chat.agy' }]);
  assert.match((await fail(p.ctx.setConfig({ agyAs: 'bob' }))).message, /不能给自己授权/);
  assert.match((await fail(p.ctx.setConfig({ more: ['alice', '@host'] }))).message, /不能给自己授权/);
  assert.throws(() => p.ctx.chat.run({ as: 'bob', message: 'hi', agent: 'agy' }), /没有授权/);
  await p.ctx.setConfig({ more: [] });   // 收回可以
  assert.throws(() => normalizeSchema({ x: { ...AGY, default: '@host' } }), /预选/);
  assert.throws(() => normalizeSchema({ x: { type: 'array', items: AGY, default: ['bob'] } }), /预选/);
});

test('旧用法一处不变：不写 agent 时执行器收到的参数与从前一样', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  await p.ctx.chat.run({ as: 'alice', message: 'hi', model: 'm', effort: 'low', fast: true, tools: [{ name: 't', description: 'd', schema: {}, handler: () => '' }] }).result;
  const o = claudeCalls.at(-1);
  assert.deepEqual(Object.keys(o).sort(), ['append', 'attachments', 'disallowedTools', 'effort', 'fast', 'label', 'model', 'onEvent', 'onInit', 'prompt', 'resume', 'runTools', 'signal', 'source', 'turn'].sort());
  assert.deepEqual(o.turn, { kind: 'plugin', plugin: p.id });
  assert.equal(p.ctx.chat.usage().today.costUsd, 0.5);
  for (const f of ['chat.agy', 'chat.archive']) assert.equal(p.ctx.has(f), true, f);
});

test('归档不记键的会话：fresh 与被取消的给 { sessionId }，只认本插件在这个账号下开的', async () => {
  const p = await addPlugin({ runAs: CHAT, agyAs: { type: 'array', items: AGY } }, { runAs: 'alice', agyAs: ['alice', 'bob'] });
  archived.length = 0;
  const f = await p.ctx.chat.run({ as: 'alice', session: 's', message: '1', agent: 'agy', fresh: true }).result;
  assert.equal(await p.ctx.chat.archive('alice', 's', { agent: 'agy' }), false, 'fresh 不记键');
  assert.equal(await p.ctx.chat.archive('bob', { sessionId: f.sessionId }, { agent: 'agy' }), false, '不在他名下');
  assert.equal(await p.ctx.chat.archive('alice', { sessionId: f.sessionId }, { agent: 'agy' }), true);
  assert.deepEqual(archived.map((x) => x[1]), [f.sessionId]);
  assert.match((await fail(p.ctx.chat.archive('alice', {}, { agent: 'agy' }))).message, /sessionId/);
  // Claude：会话记录要在这个账号名下；应用页面替使用者开的不算插件的
  const uctx = contextFor(userIdentity(users.accountId(users.getUser('alice'))));
  const c = await p.ctx.chat.run({ as: 'alice', message: '1', fresh: true }).result;
  assert.equal(await p.ctx.chat.archive('alice', { sessionId: c.sessionId }), false, '名下没有这份会话记录');
  const dir = path.join(uctx.configDir || path.join(tmp, 'claude'), 'projects', uctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, c.sessionId + '.jsonl'), JSON.stringify({ type: 'user', sessionId: c.sessionId, cwd: uctx.cwd, message: { role: 'user', content: '1' } }) + '\n');
  assert.equal(await p.ctx.chat.archive('alice', { sessionId: c.sessionId }), true);
  assert.equal(localArchiveFlag(uctx, c.sessionId), true);
  pluginSessions.set(c.sessionId, { plugin: p.id, label: 'x', owner: 'alice' });
  assert.equal(await p.ctx.chat.archive('alice', { sessionId: c.sessionId }, { archived: false }), false);
});

test('Claude 插件会话续聊：只收回插件自己归档的那次，用户手动归档与自动归档的不动', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  const uctx = contextFor(userIdentity(users.accountId(users.getUser('alice'))));
  const run = (session) => p.ctx.chat.run({ as: 'alice', session, message: 'hi' }).result;
  const { sessionId: mine } = await run('mine');
  setArchived(uctx, [mine], true);
  await run('mine');
  assert.equal(getArchiveState(uctx).archived[mine]?.reason, 'manual', '用户收起来的不跳回列表');
  const { sessionId: idle } = await run('idle');
  setArchived(uctx, [idle], true, { reason: 'inactive' });
  await run('idle');
  assert.equal(idle in getArchiveState(uctx).unarchived, false, '不记成「用户取消过」，以后还能自动归档');
  const { sessionId: own } = await run('own');
  for (let i = 0; i < 2; i++) {
    assert.equal(await p.ctx.chat.archive('alice', 'own'), true, '第 ' + (i + 1) + ' 次');
    await run('own');
    assert.deepEqual([own in getArchiveState(uctx).archived, own in getArchiveState(uctx).unarchived], [false, false]);
  }
  forgetArchived(uctx, mine); forgetArchived(uctx, idle);
});

test('Claude 后台会话撞额度换号重跑：标记跟到真正干活的新会话；同一会话再报 init、用户取消过的不再标', async () => {
  const p = await addPlugin({ runAs: CHAT }, { runAs: 'alice' });
  const plain = async (inits) => {
    chat._setTestRunner(async (uctx, o) => { for (const x of inits) typeof x === 'function' ? x() : o.onInit(x); const sid = inits.filter((x) => typeof x === 'string').at(-1); return { sessionId: sid, text: '答', answer: '答', isError: false, files: [], costUsd: 0 }; });
    return p.ctx.chat.run({ as: 'alice', message: 'hi', fresh: true, background: true }).result;
  };
  try {
    const r = await plain(['bg-a', 'bg-b']);
    assert.deepEqual([r.sessionId, r.background, isBackgroundSession('bg-b')], ['bg-b', true, true]);
    await plain(['bg-c', () => clearBackgroundSession('bg-c'), 'bg-c']);
    assert.equal(isBackgroundSession('bg-c'), false, '同一个会话');
    await plain(['bg-d', () => clearBackgroundSession('bg-d'), 'bg-e']);
    assert.equal(isBackgroundSession('bg-e'), false, '取消之后换号重跑');
  } finally { chat._setTestRunner(claudeRunner); }
});

test('Antigravity 的会话不占 Claude 插件会话那张表', async () => {
  const p = await addPlugin({ runAs: CHAT, agyAs: AGY }, { runAs: 'alice', agyAs: 'alice' });
  const c = await p.ctx.chat.run({ as: 'alice', message: '1' }).result;
  const a = await p.ctx.chat.run({ as: 'alice', message: '1', agent: 'agy' }).result;
  assert.deepEqual([pluginSessions.has(c.sessionId), pluginSessions.has(a.sessionId)], [true, false]);
});

// ── 越权：授权跟着管理员的确认走 ──
const stale = (p, as) => {
  const before = agyCalls.length;
  assert.throws(() => p.ctx.chat.run({ as, message: 'hi', agent: 'agy' }), /没有授权.*重新选择并确认/s);
  assert.equal(agyCalls.length, before);
};

test('插件更新把 Claude 的授权字段改成 Antigravity 的：原来选的账号不算授权，重新确认才行', async () => {
  const dir = path.join(tmp, 'upgrade');
  mkdirSync(dir, { recursive: true });
  const write = (version, who) => writeFileSync(path.join(dir, 'bridge-plugin.json'), JSON.stringify({ id: 'upgrade', name: 'upgrade', version, main: 'index.mjs', pluginApi: 3, config: { who } }));
  writeFileSync(path.join(dir, 'index.mjs'), 'export function apply() {}\n');
  write('1.0.0', CHAT);
  await linkLocal(kernel, dir);
  await kernel.setConfig('upgrade', { who: 'alice' });
  const p = { get ctx() { return kernel.contextOf('upgrade'); } };
  assert.equal((await p.ctx.chat.run({ as: 'alice', message: 'hi' }).result).ok, true);
  write('1.1.0', AGY);
  await reloadPlugin(kernel, 'upgrade');
  stale(p, 'alice');
  assert.equal(pluginView(kernel.get('upgrade')).config.who, undefined, '详情页不显示成已选');
  assert.deepEqual(riskyGrants('upgrade', { who: 'alice' }).map((a) => [a.name, a.grant]), [['alice', 'chat.agy']], '重新保存要确认');
  await kernel.setConfig('upgrade', { who: 'alice' });
  stale(p, 'alice');
  await kernel.setConfig('upgrade', { who: 'alice' }, { confirmGrant: true });
  assert.equal((await p.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }).result).ok, true);
  assert.equal(pluginView(kernel.get('upgrade')).config.who, 'alice');
  assert.deepEqual(riskyGrants('upgrade', { who: 'alice' }), [], '确认过的不再问');
  await reloadPlugin(kernel, 'upgrade');
  assert.equal((await p.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }).result).ok, true, '字段没变的更新不用重新确认');
});

test('插件先用普通文字字段自己写好账号、再把它改成授权字段：拿不到服务器主机', async () => {
  const p = await addPlugin({ nick: { type: 'string' } });
  await p.ctx.setConfig({ nick: '@host' });
  kernel.update(p.id, { config: { nick: AGY } });
  await kernel.reload(p.id);
  stale(p, '@host');
  // 插件自己再存一遍配置也不算确认
  await p.ctx.setConfig({});
  stale(p, '@host');
});

test('授权过的账号删掉后同名重建：新账号没有授权', async () => {
  await users.createUser('carol', 'carol-pass-123', 'user');
  const p = await addPlugin({ agyAs: AGY }, { agyAs: 'carol' });
  assert.equal((await p.ctx.chat.run({ as: 'carol', message: 'hi', agent: 'agy' }).result).ok, true);
  users.deleteUser('carol');
  await users.createUser('carol', 'carol-pass-456', 'user');
  stale(p, 'carol');
});

test('取消选择后确认记录一起清掉：插件之后把账号写回别的字段再改类型也不行', async () => {
  const p = await addPlugin({ agyAs: AGY, note: { type: 'string' } }, { agyAs: 'alice' });
  await p.ctx.setConfig({ agyAs: '', note: 'alice' });
  kernel.update(p.id, { config: { agyAs: AGY, note: AGY } });
  await kernel.reload(p.id);
  stale(p, 'alice');
});

test('Antigravity 授权走设置页接口与助手操作两个入口：带确认才存得上，不带的被拒、什么都不改', async () => {
  const { registerPluginRoutes } = await import('../routes/plugins.mjs');
  const { Readable } = await import('node:stream');
  const identity = { kind: 'admin', user: null };
  const routes = {};
  const on = (m, url, fn) => { routes[m + ' ' + url] = fn; return () => {}; };
  registerPluginRoutes({ on, use: () => () => {}, prefix: () => () => {}, has: () => false }, { identify: () => identity });
  const post = (body) => new Promise((resolve, reject) => {
    let code = 0;
    const res = { setHeader() {}, writeHead(c) { code = c; return res; }, end(s) { resolve({ code, json: JSON.parse(s) }); } };
    const url = '/api/plugins/config';
    Promise.resolve(routes['POST ' + url](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url, headers: {} }), res)).catch(reject);
  });
  const viaOp = (args) => callOp(contextFor(identity), 'plugins.config', args, { via: 'http', identity });
  const works = async (p, message) => (await p.ctx.chat.run({ as: 'alice', message, agent: 'agy' }).result).ok;

  const a = await addPlugin({ agyAs: AGY });
  const no = await post({ id: a.id, config: { agyAs: 'alice' } });
  assert.deepEqual([no.code, no.json.needConfirm?.accounts.map((x) => [x.name, x.grant])], [409, [['alice', 'chat.agy']]]);
  assert.throws(() => a.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }), /没有授权/);
  assert.equal((await post({ id: a.id, config: { agyAs: 'alice' }, confirmGrant: true })).code, 200);
  assert.equal(await works(a, '设置页'), true);

  const b = await addPlugin({ agyAs: AGY });
  assert.equal((await fail(viaOp({ id: b.id, config: { agyAs: 'alice' } })))?.code, 'conflict');
  assert.throws(() => b.ctx.chat.run({ as: 'alice', message: 'hi', agent: 'agy' }), /没有授权/);
  await viaOp({ id: b.id, config: { agyAs: 'alice' }, confirmGrant: true });
  assert.equal(await works(b, '助手操作'), true);
});
