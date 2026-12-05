// 会话跨号迁移与撞线换号的真进程集成测（BRIDGE_CODEX_IT=1 才跑）。两个号各一个 home、各一个假 Responses 接口。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome } from './homes.mjs';
import { migrateThread, findRollouts } from './migrate.mjs';
import { _setHostFactoryForTest, _resetHostsForTest, hostOf } from './hosts.mjs';
import { _resetLimitsForTest, cooling } from './limits.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import { startMockResponses, writeMockConfig, MOCK_ENV, mockText, mockReasoning } from '../testing/mock-responses.mjs';
import { runCodexChat } from '../agents/codex.mjs';
import * as codexHist from '../codex-history.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';

async function twoAccounts(t, scripts) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-mig-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetLimitsForTest();
  const ids = ['cx-mig-a', 'cx-mig-b'];
  const mocks = {};
  _setHostFactoryForTest((account) => getAppServer(account.id, { home: account.home, inherit: 'pool', env: MOCK_ENV, label: account.label }));
  for (const id of ids) {
    mocks[id] = await startMockResponses({ script: scripts[id] || null });
    const home = createHome(id);
    writeMockConfig(home, { baseUrl: mocks[id].baseUrl });
    writeFileSync(path.join(home, 'auth.json'), '{}');
    accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home });
  }
  t.after(async () => {
    for (const id of ids) { try { getAppServer(id).killSync(); } catch {} await removeAppServer(id, { graceful: false }); }
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    _resetLimitsForTest();
    for (const m of Object.values(mocks)) await m.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  return { dir, ids, mocks, work, home: (id) => accounts.getAccount(id).home };
}

const turn = (server, threadId, message, work) => server.runTurn({ message, threadId, cwd: work, sandbox: 'read-only', approvalPolicy: 'never', model: 'mock-model' });
const inputText = (body) => JSON.stringify(body?.input || []);

test('冷迁移剥掉推理、续聊带上历史；源号删掉线程；再迁回也能续', { skip, timeout: 180_000 }, async (t) => {
  const { mocks, work, home } = await twoAccounts(t, {
    'cx-mig-a': (body, n) => ({ items: [mockReasoning('想一想', 'ENC-A-' + n), mockText('A 的答复 ' + n)] }),
  });
  const A = hostOf('cx-mig-a');
  const r1 = await turn(A, undefined, '第一句', work);
  assert.equal(r1.status, 'completed', r1.errorMsg);
  const tid = r1.threadId;
  const srcFile = findRollouts(path.join(home('cx-mig-a'), 'sessions'), tid)[0];
  // 不等落盘直接迁：migrateThread 自己要等文件写稳，最后一轮的推理与答复都得在

  const m = await migrateThread({ threadId: tid, fromId: 'cx-mig-a', toId: 'cx-mig-b' });
  assert.ok(m.strippedReasoning);
  const moved = readFileSync(m.path, 'utf8');
  assert.doesNotMatch(moved, /ENC-A-/);
  assert.match(moved, /第一句/);
  const outline = (txt) => txt.split('\n').filter(Boolean).map((l) => { try { const o = JSON.parse(l); return `${o.type}:${o.payload?.type || ''}`; } catch { return l.slice(0, 60); } }).join(' | ');
  assert.match(moved, /A 的答复/, outline(moved));
  assert.ok(srcFile);
  assert.equal(findRollouts(path.join(home('cx-mig-a'), 'sessions'), tid).length, 0, '号池里的源号删掉线程（单写者）');

  const B = hostOf('cx-mig-b');
  const r2 = await turn(B, tid, '第二句', work);
  assert.equal(r2.status, 'completed', r2.errorMsg);
  assert.equal(r2.threadId, tid);
  const bodyB = mocks['cx-mig-b'].posts().at(-1).body;
  assert.match(inputText(bodyB), /第一句/);
  assert.match(inputText(bodyB), /A 的答复 \d/);
  assert.doesNotMatch(inputText(bodyB), /ENC-A-/);

  // 回迁：A 还在跑（热），线程已被删、不在内存里
  await migrateThread({ threadId: tid, fromId: 'cx-mig-b', toId: 'cx-mig-a' });
  const r3 = await turn(A, tid, '第三句', work);
  assert.equal(r3.status, 'completed', r3.errorMsg);
  const bodyA = mocks['cx-mig-a'].posts().at(-1).body;
  assert.match(inputText(bodyA), /第二句/);
});

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = (code) => { res.statusCode = code; };
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = (body) => { res.writableEnded = true; if (body) res.body = body; };
  return res;
}

test('撞线自动换号：A 报额度用尽 → 冷却 A、会话迁到 B 重跑，sidecar 记 B', { skip, timeout: 180_000 }, async (t) => {
  const { dir, work } = await twoAccounts(t, {
    'cx-mig-a': () => ({ status: 429, error: "You've hit your usage limit. Try again later.", errorType: 'usage_limit_reached', errorCode: 'usage_limit_reached' }),
    'cx-mig-b': () => ({ items: [mockText('B 接手了')] }),
  });
  accounts.updateAccount('local', { disabled: true });
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  const hist = path.join(dir, 'hist');
  const ctx = { kind: 'admin', key: 'admin-mig-it', shell: false, cwd: work, codexHist: hist };
  const res = fakeRes();
  await runCodexChat({}, res, {
    message: '你好', codexModel: 'mock-model', codexEffort: 'medium',
    codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx,
  });
  const types = res.events.map((e) => e.type);
  const sw = res.events.find((e) => e.type === 'account-switch');
  assert.ok(sw, '应发 account-switch：' + types.join(','));
  assert.equal(sw.from, 'cx-mig-a');
  assert.equal(sw.to, 'cx-mig-b');
  const done = res.events.find((e) => e.type === 'done');
  assert.ok(done, '换号后这一轮应完成：' + JSON.stringify(res.events.filter((e) => e.type === 'error')));
  assert.equal(done.result, 'B 接手了');
  assert.ok(cooling('cx-mig-a'));
  assert.equal(codexHist.readThreadMeta(done.sessionId, hist).accountId, 'cx-mig-b');
});
