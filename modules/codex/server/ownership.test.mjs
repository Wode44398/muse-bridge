// 会话归属以号池目录里的台账为准：成员在自己工作空间里放一个别人线程 id 的 sidecar，不能借此读写、续上、删除别人的会话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './pool/accounts.mjs';
import { createHome } from './pool/homes.mjs';
import { ownsThread, claimThread, threadAccount, threadTraces, forgetThread, _resetOwnershipForTest } from './ownership.mjs';
import * as codexHist from './codex-history.mjs';
import { threadOf } from './threads/ops.mjs';
import { runCodexChat } from './agents/codex.mjs';
import { getAppServer } from './runtime/instances.mjs';

const TID = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0777';

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-own-'));
  accounts._setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  process.env.CODEX_HOME = path.join(dir, 'local');   // 本机账号的目录也用临时的：判断登录方式要看里面的登录文件
  _resetOwnershipForTest();
  const admin = { kind: 'admin', key: 'admin', codexHist: path.join(dir, 'admin-hist'), cwd: dir };
  const alice = { kind: 'user', key: 'u:alice', codexHist: path.join(dir, 'alice', '.bridge', 'codex-history'), cwd: path.join(dir, 'alice') };
  const bob = { kind: 'user', key: 'u:bob', codexHist: path.join(dir, 'bob', '.bridge', 'codex-history'), cwd: path.join(dir, 'bob') };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, admin, alice, bob };
}

// 成员自己的 sidecar 目录他写得到：直接放一个文件进去
function plant(ctx, id) {
  mkdirSync(ctx.codexHist, { recursive: true });
  writeFileSync(path.join(ctx.codexHist, id + '.json'), JSON.stringify({ id, title: 'x', turns: [] }));
}

test('台账：成员放进去的 sidecar 不算拥有；管理员的老会话按管理员补登；别的成员拿不到', (t) => {
  const { admin, alice, bob } = setup(t);
  plant(admin, TID);
  plant(alice, TID);
  assert.equal(ownsThread(alice, TID), false, '台账里没有：成员不算拥有');
  assert.equal(ownsThread(admin, TID), true, '台账之前的老会话：管理员数据根下的按管理员补登');
  assert.equal(ownsThread(alice, TID), false, '补登之后更不是她的');
  assert.throws(() => threadOf(alice, TID), (e) => e.status === 404);

  const mine = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0888';
  codexHist.ensureConversation(mine, alice.codexHist, { titleHint: 'a' });
  assert.ok(claimThread(alice, mine, 'cx-shared'));
  assert.equal(ownsThread(alice, mine), true);
  plant(bob, mine);
  assert.equal(ownsThread(bob, mine), false);
  assert.equal(claimThread(bob, mine, 'cx-shared'), false, '别人的记录不让覆盖');
  assert.equal(threadAccount(mine), 'cx-shared');
});

test('成员够不着没共享 / 停用的号——本机账号也一样', (t) => {
  const { alice } = setup(t);
  const id = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0999';
  codexHist.ensureConversation(id, alice.codexHist, { titleHint: 'a' });
  claimThread(alice, id, 'local');
  assert.throws(() => threadOf(alice, id), (e) => e.code === 'account-gone', '本机账号没共享');
  accounts.noteAccountInfo('local', { authMode: 'apiKey' });   // ChatGPT 登录的号另有一个总开关（pool/lend.mjs）
  accounts.updateAccount('local', { shared: true });
  assert.equal(threadOf(alice, id).accountId, 'local');
  accounts.updateAccount('local', { disabled: true });
  assert.throws(() => threadOf(alice, id), (e) => e.code === 'account-gone');
});

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = (code) => { res.statusCode = code; };
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = () => { res.writableEnded = true; };
  return res;
}

test('翻修前的老会话（台账与 sidecar 都没记号）续聊钉在本机账号，不按当前号 / 选号走', async (t) => {
  const { dir, admin } = setup(t);
  // 当前号换成别的号、开着选号：老会话也不能被送过去
  const home = createHome('cx-other');
  writeFileSync(path.join(home, 'auth.json'), '{}');
  accounts.upsertAccount({ id: 'cx-other', label: 'o', kind: 'chatgpt', home });
  accounts.setActive('cx-other');
  accounts.setRouterSettings({ enabled: true, strategy: 'primary' });
  codexHist.ensureConversation(TID, admin.codexHist, { titleHint: '老会话', projectId: 'p1' });
  const used = [];
  for (const id of ['local', 'cx-other']) {
    const s = getAppServer(id);
    s.ensureStarted = async () => {};
    s.runTurn = async (o) => { used.push(id); o.onSession?.(o.threadId); return { text: 'ok', threadId: o.threadId, status: 'completed', isError: false, errorMsg: '', usage: null }; };
  }
  t.after(() => { for (const id of ['local', 'cx-other']) { const s = getAppServer(id); delete s.runTurn; delete s.ensureStarted; } });
  await runCodexChat({}, fakeRes(), {
    message: '接着说', sessionId: TID, codexModel: 'gpt-x', codexProject: { id: 'p1', name: 'p', path: dir },
    attachments: [], attachmentMeta: [], ctx: { ...admin, shell: false },
  });
  assert.deepEqual(used, ['local']);
  assert.equal(threadAccount(TID), 'local', '第一次续聊顺手补登所属号');
});

test('threadTraces：查不到归属时，台账读不出来、台账或侧车里还有它的都不算删了；经 bridge 删掉的两样都没有', (t) => {
  const { dir, admin, alice, bob } = setup(t);
  const id = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0aaa', other = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0bbb';
  codexHist.ensureConversation(id, alice.codexHist, { titleHint: 'a' });
  claimThread(alice, id, 'cx-shared');
  assert.equal(threadTraces(alice, id), true);
  assert.equal(threadTraces(bob, id), false, '台账记着是别人的、自己这边没有侧车');
  codexHist.removeConversation(id, alice.codexHist);
  assert.equal(threadTraces(alice, id), true, '台账还记着：侧车所在的盘可能没挂上');
  forgetThread(id);
  assert.equal(threadTraces(alice, id), false);
  for (const f of ['threads.json', 'threads.json.bak']) writeFileSync(path.join(dir, 'pool', f), '{坏');
  _resetOwnershipForTest();
  assert.equal(threadTraces(alice, other), true, '台账与备份都读不出来');
  assert.equal(threadTraces(admin, other), true);
});
