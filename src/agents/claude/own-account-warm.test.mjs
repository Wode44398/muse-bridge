// 停放着的 Claude 进程被下一条消息接走时，换了边照样在对话里说（真的 runClaudeChat，CLI 是按剧本的假的）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'own-warm-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });   // 最后再删一次：有的模块收尾后还会写日志
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), CLAUDE_CONFIG_DIR: path.join(root, 'no-login'), BRIDGE_CLAUDE_WARM_MS: '60000' });
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
for (const d of ['vault', 'users/_system']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2, claudeAccounts: [{ id: 'a-1', label: '服主的号', token: 'HOST-TOKEN' }], claudeActiveAccount: 'a-1' }));

const claude = await import('../claude.mjs');
const { makeFakeSdk } = await import('../testing/fake-claude-sdk.mjs');
const { closing, frames, startBackground } = await import('../testing/chat-kit.mjs');
const { contextFor } = await import('../../runtime/identity.mjs');
const { setPolicy } = await import('../../runtime/policy.mjs');
const { getLiveGens } = await import('../../runtime/gen.mjs');
const { warmRuns } = await import('./warm.mjs');
const users = await import('../../users.mjs');
const own = await import('../../runtime/member-accounts.mjs');
const box = await import('../../runtime/member-box.mjs');
const { _closeDoorForTest } = await import('../../runtime/member-box/door.mjs');

setPolicy({ member: { ownAccounts: true, hostSubscription: true } });
box._forceBoxForTest(true);
await box.ensureDoor();
const sdk = makeFakeSdk({ recorder: () => () => {}, snapshotOptions: () => null });
let started = 0;
claude._setQueryForTest((q) => { started++; return sdk.query(q); });
after(() => { _closeDoorForTest(); rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
await users.createUser('alice', 'pw-alice-123', 'pro', { trustAck: 1 });
const uid = users.accountId(users.getUser('alice'));
const ctx = () => contextFor({ kind: 'user', user: uid, name: 'alice', tier: 'pro' });

const running = [];
async function send(message, sessionId) {
  const events = [];
  const res = { headersSent: false, writableEnded: false, writeHead() { this.headersSent = true; }, setHeader() {}, on() {}, once() {}, off() {}, removeListener() {}, end(x) { if (x) this.write(x); this.writableEnded = true; },
    write(s) { for (const b of String(s).split('\n\n')) if (b.startsWith('data: ')) { try { events.push(JSON.parse(b.slice(6))); } catch {} } return true; } };
  // 进程停放期间这个调用一直不返回：不等它，等这一轮说完
  running.push(claude.runClaudeChat({ method: 'POST', url: '/api/chat', headers: {}, on() {} }, res, { message, sessionId, model: 'claude-opus-4-8', effort: 'high', ctx: ctx() }));
  for (let i = 0; i < 300 && !events.some((e) => e.type === 'done' || e.type === 'error'); i++) await new Promise((r) => setTimeout(r, 10));
  return events;
}
const said = (ev) => ev.filter((e) => e.type === 'sys_line' && e.tag === 'account').map((e) => e.text);

test('凭据没变、进程接着用，但这一条是因为自己的用不了才花服务器的：说一声；再下一条不重复', async () => {
  const sid = randomUUID(), f = frames(sid, { cwd: ctx().cwd });
  sdk.script(async function* (io) { for (let i = 0; i < 3; i++) { await io.user(); yield f.init(io); yield* closing(io, f, '好的'); } await io.user(); });
  const { id } = own.addOwn(uid, 'claude', { label: '一号', secret: { token: 'T-1' } });
  assert.deepEqual(said(await send('一')), [], '自己选的服务器账号，不用说');
  own.setOwnPrefs(uid, 'claude', { source: 'own', ownToShared: true });
  own.freezeOwn(uid, 'claude', id, { frozen: true });
  assert.deepEqual(said(await send('二', sid)), ['自己的账号不可用（均已冻结），已改用服务器账号。']);
  assert.deepEqual(said(await send('三', sid)), []);
  assert.equal(started, 1, '三条用的是同一个进程');
  await claude.releaseWarmOf('u:' + uid);
  await Promise.all(running);
});

test('服主那份认证换了种类：停放着的不接着用，另起一个；还在等后台任务的不插进去，说清楚', async () => {
  own.dropMember(uid);
  const sid = randomUUID(), f = frames(sid, { cwd: ctx().cwd }), n = started;
  const again = () => sdk.script(async function* (io) { await io.user(); yield f.init(io); yield* closing(io, f, '好的'); await io.user(); });
  try {
    // 从 API Key 换成网关令牌：两种都不带订阅令牌，地址也一样，全靠种类分得开
    process.env.ANTHROPIC_API_KEY = 'HOST-KEY';
    again(); await send('一', sid);
    delete process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_AUTH_TOKEN = 'HOST-GATE';
    again(); await send('二', sid);
    assert.equal(started, n + 2);
    await claude.releaseWarmOf('u:' + uid);
    const sid2 = randomUUID(), g = frames(sid2, { cwd: ctx().cwd });
    sdk.script(async function* (io) { await io.user(); yield g.init(io); yield* startBackground(io, g); await io.user(); });
    const held = send('起个后台任务', sid2);
    for (let i = 0; i < 200 && !getLiveGens('u:' + uid).some((x) => x.sessionId === sid2 && x.events.some((e) => e.type === 'bg_hold')); i++) await new Promise((r) => setTimeout(r, 10));
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    const no = (await send('再来一条', sid2)).find((e) => e.type === 'error');
    assert.equal(no?.kind, 'busy'); assert.match(no.message, /更换所用的 Claude 账号/);
    for (const x of getLiveGens('u:' + uid)) x.abort.abort();
    await held;
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN; }
  await Promise.all(running);
});

test('没进沙箱的成员：服主关掉「使用服务器的 Claude 订阅」，停放着的进程当场放掉', async () => {
  box._forceBoxForTest(false);
  try {
    const sid = randomUUID(), f = frames(sid, { cwd: ctx().cwd });
    let gone = false;
    sdk.script(async function* (io) { try { await io.user(); yield f.init(io); yield* closing(io, f, '好的'); await io.user(); } finally { gone = true; } });
    await send('一', sid);
    for (let i = 0; i < 200 && !warmRuns.size; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([warmRuns.size, gone], [1, false]);
    setPolicy({ member: { hostSubscription: false } });
    for (let i = 0; i < 300 && !gone; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([warmRuns.size, gone], [0, true]);
  } finally { box._forceBoxForTest(true); setPolicy({ member: { hostSubscription: true } }); }
  await Promise.all(running);
});
