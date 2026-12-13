// agy 出错分支补收工回调（协作第 3 期 S0-b）：runPrompt 抛错时轮末钩子（onAgyTurnEnd）也要调，且只调一次。
// 测试环境照 turn-events.test.mjs：假 ACP agent + 隔离数据根。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.join(HERE, 'testing', 'fake-acp-agent.mjs');

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-turn-end-hooks-'));
const dataRoot = path.join(tmp, 'data');
const usersRoot = path.join(tmp, 'users');
const vaultDir = path.join(tmp, 'vault');
const projectDir = path.join(tmp, 'my-project');
const stateFile = path.join(tmp, 'fake-acp-state.json');

mkdirSync(dataRoot, { recursive: true });
mkdirSync(usersRoot, { recursive: true });
mkdirSync(vaultDir, { recursive: true });
mkdirSync(projectDir, { recursive: true });

process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.BRIDGE_USERS_ROOT = usersRoot;
process.env.VAULT_PATH = vaultDir;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'studio,codex,dimensio';
process.env.AGY_BIN = FAKE_AGENT;
process.env.AGY_NO_WARMUP = '1';
process.env.FAKE_ACP_STATE_FILE = stateFile;

writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({
  port: 18997,
  token: 'agy-test-master-token-0123456789',
  vaultPath: vaultDir,
  usersRoot,
  features: { multiUser: true },
}, null, 2));

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();

const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerAuthRoutes } = await import('@bridge/core/routes/auth.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { registerOverviewRoutes } = await import('@bridge/core/routes/overview.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify } = await import('@bridge/core/runtime/identity.mjs');
const { agentAuthed } = await import('@bridge/core/runtime/agent-status.mjs');
const users = await import('@bridge/core/users.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('./acp/index.mjs');

const testClient = new AcpClient({
  daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd'),
  logFile: null,
  env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile },
});
setAcpClientForTest(testClient);

const MASTER = 'agy-test-master-token-0123456789';
const auth = createAuth(MASTER, false, {
  isAdminSession: (t, g) => users.isAdminSession(t, g),
  isUserSession: (t) => !!users.getSession(t),
});
const identify = makeIdentify({
  authOk: auth.authOk,
  getCookie: auth.getCookie,
  bearerToken: auth.bearerToken,
  queryToken: auth.queryToken,
});

const router = createRouter();
registerAuthRoutes(router, { ...auth, adminGen: auth.gen, identify });
registerChatRoutes(router, { authOk: auth.authOk, identify });
registerOverviewRoutes(router, { authOk: auth.authOk, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });

const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
server.unref();
const BASE = `http://127.0.0.1:${server.address().port}`;
const ADMIN_HEADERS = {
  authorization: `Bearer ${MASTER}`,
  'content-type': 'application/json',
  connection: 'close',
};

const activeControllers = new Set();
const rawFetch = globalThis.fetch;
function fetch(url, init = {}) {
  const ctl = new AbortController();
  activeControllers.add(ctl);
  return rawFetch(url, { ...init, signal: ctl.signal });
}

function cleanupTempTree() {
  // users.mjs 对 usersRoot/_system 挂了 fs.watch：Windows Node 24 下在起过 http.Server 后直接删除被监视目录本身，
  // 会触发 libuv uv_fs_event 句柄不释放导致进程无法退出，因此只清空 _system 目录内容而保留空壳目录。
  try {
    for (const top of readdirSync(tmp)) {
      const fullTop = path.join(tmp, top);
      if (top === 'users') {
        for (const entry of readdirSync(fullTop)) {
          const full = path.join(fullTop, entry);
          if (entry === '_system') {
            for (const sub of readdirSync(full)) {
              rmSync(path.join(full, sub), { recursive: true, force: true });
            }
          } else {
            rmSync(full, { recursive: true, force: true });
          }
        }
      } else {
        rmSync(fullTop, { recursive: true, force: true });
      }
    }
  } catch {}
}

after(async () => {
  for (const ctl of [...activeControllers]) {
    try { ctl.abort(); } catch {}
  }
  activeControllers.clear();
  shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  cleanupTempTree();
});

function parseSseFrames(rawText) {
  const frames = [];
  for (const chunk of String(rawText).split('\n\n')) {
    const dataLines = chunk
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6));
    if (!dataLines.length) continue;
    try { frames.push(JSON.parse(dataLines.join('\n'))); } catch {}
  }
  return frames;
}

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timed out');
}

// —— 以下是本文件自己的部分 ——

const startChat = (body) => fetch(`${BASE}/api/chat`, {
  method: 'POST', headers: ADMIN_HEADERS, body: JSON.stringify({ agent: 'agy', ...body }),
}).then((r) => r.text());

const { onAgyTurnEnd } = await import('./turn-hooks.mjs');
const ends = [];
const offEnd = onAgyTurnEnd((ctx, gen, info) => { ends.push({ sid: gen.sessionId, info }); });
after(() => offEnd());

test('正常收尾：轮末钩子恰好一次（回归）', async () => {
  ends.length = 0;
  const frames = parseSseFrames(await startChat({ cwd: projectDir, message: '你好' }));
  const done = frames.find((f) => f.type === 'done');
  assert.ok(done, '正常完成');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ends.length, 1);
  assert.equal(ends[0].sid, done.sessionId);
  assert.equal(ends[0].info.status, 'completed');
});

test('runPrompt 抛错（崩溃）：出错分支补调轮末钩子，status=failed，只一次', async () => {
  ends.length = 0;
  const orig = testClient.runPrompt;
  // 会话照常挂上、轮跑完之后才抛：出错分支拿得到会话 id
  testClient.runPrompt = async function (o) { await orig.call(this, o); throw new Error('假 ACP 崩溃'); };
  try {
    const frames = parseSseFrames(await startChat({ cwd: projectDir, message: '会崩的一轮' }));
    const err = frames.find((f) => f.type === 'error');
    assert.ok(err, '出错分支发 error 事件');
    assert.match(err.message, /假 ACP 崩溃/);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(ends.length, 1, '轮末钩子只调一次');
    assert.ok(ends[0].sid, '带会话 id');
    assert.deepEqual(ends[0].info, { status: 'failed', text: '' });
  } finally {
    testClient.runPrompt = orig;
  }
});
