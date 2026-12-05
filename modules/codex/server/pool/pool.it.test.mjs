// 号池真进程集成测（BRIDGE_CODEX_IT=1 才跑）：两个号各一个 home、各一个 app-server，同时各跑一轮互不干扰；
// 空闲回收能停掉非本机号的进程。模型用假 Responses 接口，不花额度、不需要登录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome } from './homes.mjs';
import { serverForTurn } from './index.mjs';
import { reapIdle, _setHostFactoryForTest, _resetHostsForTest } from './hosts.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import { startMockResponses, writeMockConfig, MOCK_ENV } from '../testing/mock-responses.mjs';
import { pidAlive } from '../testing/app-server-harness.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';
const ADMIN = { kind: 'admin', key: 'admin' };

function rolloutsUnder(home) {
  const out = [];
  const walk = (d) => { let es = []; try { es = readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/^rollout-.*\.jsonl/.test(e.name)) out.push(p); } };
  walk(path.join(home, 'sessions'));
  return out;
}

test('两个号并行各跑一轮：进程与 home 隔离；空闲回收停掉非本机号', { skip, timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-pool-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  const mock = await startMockResponses({});
  // 与默认工厂相同，只多给假接口的 key（号池进程的环境是白名单，不继承测试进程的变量）
  _setHostFactoryForTest((account) => getAppServer(account.id, { home: account.home, inherit: 'pool', env: MOCK_ENV, label: account.label }));
  const ids = ['cx-it-a', 'cx-it-b'];
  t.after(async () => {
    for (const id of ids) { try { getAppServer(id).killSync(); } catch {} await removeAppServer(id, { graceful: false }); }
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    await mock.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  for (const id of ids) {
    const home = createHome(id);
    writeMockConfig(home, { baseUrl: mock.baseUrl });
    writeFileSync(path.join(home, 'auth.json'), '{}');
    accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home });
  }
  const work = path.join(dir, 'work');
  const routes = await Promise.all(ids.map((id) => serverForTurn(ADMIN, { accountId: id })));
  const results = await Promise.all(routes.map((r, i) => r.server.runTurn({
    message: 'hi ' + i, cwd: work, sandbox: 'read-only', approvalPolicy: 'never', model: 'mock-model',
  })));
  for (const r of results) assert.equal(r.status, 'completed', r.errorMsg);
  const pids = routes.map((r) => r.server.proc?.pid);
  assert.ok(pids[0] && pids[1] && pids[0] !== pids[1], '每个号一个进程');
  for (const [i, r] of routes.entries()) {
    const files = rolloutsUnder(r.home);
    assert.equal(files.length, 1, `${ids[i]} 的会话记录应只在它自己的 home 里`);
    assert.ok(files[0].includes(results[i].threadId));
  }
  assert.equal(existsSync(path.join(os.homedir(), '.codex', 'sessions', 'never-here')), false);

  accounts.setPoolSettings({ idleStopMinutes: 1 });
  const stopped = await reapIdle(Date.now() + 2 * 60_000);
  assert.deepEqual(stopped.sort(), [...ids].sort());
  for (const [i, r] of routes.entries()) {
    assert.equal(r.server.proc, null);
    assert.equal(pidAlive(pids[i]), false);
  }
});
