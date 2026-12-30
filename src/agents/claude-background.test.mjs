// Claude 后台会话在一轮里：跑真的 runClaudeChat 与 /api/chat（假 SDK，见 testing/fake-claude-sdk.mjs）。
// 钉住：标记早于 run.start 记上；预热好的 CLI 留给用户；取消后台后停放的 CLI 接着跑不会再标回去；跑完不通知；
// 只有用户本人发话才转为普通会话。
//

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-background-')));
const dirs = {
  tmp,
  data: path.join(tmp, 'data'),
  vault: path.join(tmp, 'vault'),
  users: path.join(tmp, 'users'),
  claude: path.join(tmp, 'claude'),
  home: path.join(tmp, 'home'),
};
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
// 从启动它的环境里继承来的开关与凭据一律清掉，数据一律落临时目录
for (const k of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|_CLAUDE_|CLAUDE|BRIDGE_|VERTEX_|GEMINI_|OPENROUTER_|GIT_)/i.test(k) || ['PORT', 'VAULT_PATH', 'PYTHONIOENCODING', 'CODEX_BIN', 'PV_PUBLIC_DOMAIN'].includes(k)) delete process.env[k];
}
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data,
  VAULT_PATH: dirs.vault,
  BRIDGE_USERS_ROOT: dirs.users,
  CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home,
  HOME: dirs.home,
  APPDATA: path.join(dirs.home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(dirs.home, 'AppData', 'Local'),
  BRIDGE_MODULES_SKIP: 'all',
  BRIDGE_CLAUDE_IN_CHROME: '0',
  BRIDGE_NO_ROUTINES: '1',
  BRIDGE_DESKTOP_MIRROR: '0',
  BRIDGE_CLAUDE_CLI_DOWNLOAD: '0',
  BRIDGE_PLUGINS_STATE: path.join(dirs.data, 'plugins.json'),
  BRIDGE_PLUGINS_DIR: path.join(dirs.data, 'plugins'),
});

const { makeChatHarness } = await import('./testing/chat-harness.mjs');
const { frames, closing, CONTROL, chatArgs } = await import('./testing/chat-kit.mjs');
const { randomUUID } = await import('node:crypto');
const { writeFileSync } = await import('node:fs');
const { Readable } = await import('node:stream');
const { spareRuns } = await import('./claude/warm.mjs');
const { busTap } = await import('../runtime/bus.mjs');
const { clearBackgroundSession, initSessionStores, isBackgroundSession, markBackgroundSession, tryStartGen } = await import('../runtime/gen.mjs');
const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { recentNotices } = await import('../runtime/notices.mjs');
const { enqueue } = await import('../runtime/claude-queue.mjs');
const { registerChatRoutes } = await import('../routes/chat.mjs');
const { setClaudeSettings } = await import('../runtime/claude-settings.mjs');

initSessionStores(dirs.data);
const harness = makeChatHarness({ dirs });
test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const bus = [];
busTap((...a) => bus.push(a.find((x) => x && x.type)));
const framesOf = (sid, type) => bus.filter((e) => e && e.type === type && e.sessionId === sid);

const admin = contextFor({ kind: 'admin' });
const routes = {};
registerChatRoutes({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
/** 走真的接口发一条。internal = 进程内请求（bridge 操作、插件） */
function post(url, body, { internal = false } = {}) {
  return new Promise((resolve, reject) => {
    const out = { code: 0, body: '' };
    const res = {
      headersSent: false, writableEnded: false,
      writeHead(c) { out.code = c; res.headersSent = true; return res; }, setHeader() {}, flushHeaders() {}, on() { return res; }, once() { return res; }, off() { return res; }, removeListener() { return res; }, emit() { return false; },
      write(s) { out.body += s; return true; }, end(s) { out.body += s || ''; res.writableEnded = true; resolve(out); },
    };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {}, method: 'POST', url }, internal ? { [INTERNAL_IDENTITY]: { kind: 'admin' } } : {});
    Promise.resolve(routes['POST ' + url](req, res)).catch(reject);
  });
}
/** 脚本化一轮，经接口发出去跑完 */
async function turn(h, sid, body, opts) {
  const f = frames(sid, { cwd: admin.cwd });
  const cli = h.script(async function* (io) {
    await io.user();
    yield f.init(io);
    yield* closing(io, f, '好的。');
    await io.user();
  }, CONTROL);
  const call = post('/api/chat', { message: '跑一遍', agent: 'claude', ...body }, opts);
  await h.at(cli, 'user#2');
  await h.releaseWarm(admin.key, sid);
  return call;
}
function transcript(sid) {
  const dir = path.join(dirs.claude, 'projects', admin.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${sid}.jsonl`), JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, sessionId: sid, cwd: admin.cwd, message: { role: 'user', content: '跑一遍' } }) + '\n');
}

test('进程内开的新会话带 background：run.start 就带着标记，跑完不通知', async () => {
  let sid;
  await harness.run('开成后台', async (h) => { sid = h.sid(); await turn(h, sid, { background: true }, { internal: true }); });
  assert.equal(isBackgroundSession(sid), true);
  assert.equal(framesOf(sid, 'run.start')[0]?.background, true);
  assert.equal(recentNotices(admin.key).filter((n) => n.sessionId === sid).length, 0);
});

test('网络上来的请求自己写 background 不算；普通一轮照旧', async () => {
  let sid;
  await harness.run('外部', async (h) => { sid = h.sid(); await turn(h, sid, { background: true }); });
  assert.equal(isBackgroundSession(sid), false);
  assert.equal('background' in framesOf(sid, 'run.start')[0], false);
});

test('预热好的 CLI 留给用户：后台会话不接也不关', async () => {
  const seen = [];
  const entry = { sig: 'x', close: () => seen.push('close'), take: async () => { seen.push('take'); return false; } };
  await harness.run('预热', async (h) => {
    spareRuns.set(admin.key, entry);
    try { await turn(h, h.sid(), { background: true }, { internal: true }); } finally { spareRuns.delete(admin.key); }
  });
  assert.deepEqual(seen, []);
});

test('取消后台后，停放的 CLI 接着跑下一轮不会再标回去', async () => {
  let sid;
  await harness.run('停放接管', async (h) => {
    const ctx = h.ctx();
    sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      for (let i = 0; i < 2; i++) {
        await io.user();
        yield f.init(io);
        yield* closing(io, f, '好的。');
      }
      await io.user();
    }, CONTROL);
    const a = h.chat(chatArgs(ctx, '跑一遍', { background: true }));
    await h.at(cli, 'user#2');
    assert.equal(isBackgroundSession(sid), true);
    clearBackgroundSession(sid);
    const b = h.chat(chatArgs(ctx, '接着说', { sessionId: sid }));
    await h.at(cli, 'user#3');
    await h.releaseWarm(ctx.key, sid);
    await h.done(a); await h.done(b);
  });
  assert.equal(framesOf(sid, 'run.start').length, 2);
  assert.equal(isBackgroundSession(sid), false);
});

test('续聊被分叉成新会话：标记跟到新 id', async () => {
  let old, sid;
  await harness.run('分叉', async (h) => {
    old = h.sid('A'); sid = h.sid('B');
    transcript(old);
    markBackgroundSession(old);
    await turn(h, sid, { sessionId: old }, { internal: true });
  });
  assert.equal(isBackgroundSession(sid), true);
});

test('用户在后台会话里接着聊：转为普通会话并通知各端；助手发的、自动续跑的不算', async () => {
  const cases = [
    ['页面发的（每条都带 autoRetry）', { autoRetry: true }, {}, false],
    ['助手经操作发的', {}, { internal: true }, true],
    ['限额重置后自动继续', { limitResume: true }, {}, true],
    ['重启后自动继续', { restartResume: 1 }, {}, true],
  ];
  for (const [name, body, opts, stays] of cases) {
    let sid;
    await harness.run(name, async (h) => {
      sid = h.sid();
      transcript(sid);
      markBackgroundSession(sid);
      await turn(h, sid, { sessionId: sid, ...body }, opts);
    });
    assert.equal(isBackgroundSession(sid), stays, name);
    assert.equal(framesOf(sid, 'session.background').length, stays ? 0 : 1, name);
  }
});

test('插话、排队、立即发送也算发话；插不进（本轮已结束）不算', async () => {
  const live = () => {
    const sid = randomUUID();
    const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, steer: () => randomUUID(), steerPin: async () => null };
    tryStartGen(admin.key, g);
    markBackgroundSession(sid);
    return { sid, g };
  };
  const send = (sid, priority, opts) => post('/api/chat', { message: '补一句', agent: 'claude', sessionId: sid, priority, autoRetry: true }, opts);
  for (const priority of ['next', 'later']) {
    const s = live();
    await send(s.sid, priority, { internal: true });
    assert.equal(isBackgroundSession(s.sid), true, '助手的 ' + priority);
    assert.equal((await send(s.sid, priority)).code, 200);
    assert.equal(isBackgroundSession(s.sid), false, priority);
    s.g.done = true;
  }
  const p = live();
  const { item } = enqueue(admin.key, p.sid, { message: '排着的', attachments: [], body: { message: '排着的' }, headers: {} });
  assert.equal((await post('/api/claude/queue', { op: 'promote', session: p.sid, id: item.id })).code, 200);
  assert.equal(isBackgroundSession(p.sid), false, '立即发送');
  p.g.done = true;
  const gone = randomUUID();
  markBackgroundSession(gone);
  assert.equal((await send(gone, 'next')).code, 409);
  assert.equal(isBackgroundSession(gone), true);
});

test('用户关闭了后台会话：带 background 开的照常执行，是普通会话；已在后台的那条照常通知，run.start 不带标记，标记留着', async () => {
  setClaudeSettings(admin, { backgroundSessions: false });
  let fresh, old, forked;
  try {
    await harness.run('关着时新开', async (h) => { fresh = h.sid(); await turn(h, fresh, { background: true }, { internal: true }); });
    assert.equal(isBackgroundSession(fresh), false);
    assert.equal('background' in framesOf(fresh, 'run.start')[0], false);
    assert.equal(recentNotices(admin.key).filter((n) => n.sessionId === fresh && n.kind === 'done').length, 1);

    await harness.run('关着时续聊被分叉', async (h) => {
      old = h.sid('A'); forked = h.sid('B');
      transcript(old);
      markBackgroundSession(old);
      await turn(h, forked, { sessionId: old }, { internal: true });
    });
    assert.equal('background' in framesOf(forked, 'run.start')[0], false);
    assert.equal(recentNotices(admin.key).filter((n) => n.sessionId === forked && n.kind === 'done').length, 1);
    assert.equal(isBackgroundSession(forked), true, '标记照样跟到新 id：重新打开开关后它仍是后台会话');
  } finally { setClaudeSettings(admin, { backgroundSessions: true }); }
});
