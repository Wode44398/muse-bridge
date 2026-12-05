// 注册表 / 台账读不出来时不当空表：不写盘、启动清理不动 home；读得出来时每次写前留备份，主文件坏了用备份。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome, homesRoot } from './homes.mjs';
import { startPool } from './index.mjs';
import { ownsThread, claimThread, _resetOwnershipForTest } from '../ownership.mjs';
import * as codexHist from '../codex-history.mjs';
import { CodexAppServer } from '../runtime/turn.mjs';
import { pickAccount, setModelSupport } from './router.mjs';
import { reserveRun, reservedRuns } from '../agents/codex/adopt.mjs';

function freshDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('注册表与备份都读不出来：内存里按空表用，但不写盘；启动清理不删任何 home', async (t) => {
  const dir = freshDir(t);
  const file = path.join(dir, 'accounts.json');
  accounts._setRegistryFileForTest(file);
  const home = createHome('cx-real');
  writeFileSync(path.join(home, 'auth.json'), '{}');
  mkdirSync(path.join(home, 'sessions'), { recursive: true });
  writeFileSync(file, '{ 截断了');
  accounts._setRegistryFileForTest(file);
  assert.equal(accounts.registryBroken(), true);
  accounts.updateAccount('local', { label: '改名' });
  assert.equal(readFileSync(file, 'utf8'), '{ 截断了', '坏了就不覆盖');
  await startPool();
  assert.ok(existsSync(home), '注册表坏了时启动清理不动 home');
});

test('读得出来：写前留备份；主文件坏了用备份恢复；清理只清空壳 home', (t) => {
  const dir = freshDir(t);
  const file = path.join(dir, 'accounts.json');
  accounts._setRegistryFileForTest(file);
  const home = createHome('cx-a');
  accounts.upsertAccount({ id: 'cx-a', label: 'A', kind: 'chatgpt', home });
  accounts.updateAccount('cx-a', { label: 'A2' });
  assert.ok(existsSync(file + '.bak'));
  writeFileSync(file, '坏的');
  accounts._setRegistryFileForTest(file);
  assert.equal(accounts.registryBroken(), false);
  assert.ok(accounts.getAccount('cx-a'), '从备份恢复');
  assert.ok(homesRoot());
});

test('台账读不出来：不当空表回写；管理员的老会话照旧认', (t) => {
  const dir = freshDir(t);
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetOwnershipForTest();
  const member = { kind: 'user', key: 'u:a', codexHist: path.join(dir, 'm') };
  const id = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0aaa';
  codexHist.ensureConversation(id, member.codexHist, { titleHint: 'x' });
  claimThread(member, id, 'cx-s');
  const ledger = path.join(dir, 'threads.json');
  writeFileSync(ledger, '{坏');
  writeFileSync(ledger + '.bak', '{也坏');
  _resetOwnershipForTest();
  assert.equal(ownsThread(member, id), false, '读不出来时认不出成员的会话');
  claimThread(member, '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0bbb', 'cx-s');
  assert.equal(readFileSync(ledger, 'utf8'), '{坏', '不拿只剩一条的表覆盖');
});

test('沙箱：只学「workspace-write 被降成只读」；回包更宽不学；线程按回包实际类型记；换档等 turn/start 成功才记', () => {
  const s = new CodexAppServer({ id: 'sb-test' });
  s.noteThreadSandbox('t1', 'workspace-write', { type: 'readOnly', networkAccess: false });
  assert.deepEqual(s.effectiveSandbox.get('workspace-write'), { type: 'readOnly', networkAccess: false });
  assert.equal(s.threadSandbox.get('t1'), 'workspace-write');
  // 重新加入：要只读，回包是线程原来的完全访问——线程记成完全访问，且不学
  s.noteThreadSandbox('t2', 'read-only', { type: 'dangerFullAccess' });
  assert.equal(s.threadSandbox.get('t2'), 'danger-full-access');
  assert.equal(s.effectiveSandbox.has('read-only'), false);
  const change = s._sandboxOverride('t2', 'read-only');
  assert.deepEqual(change.params, { sandboxPolicy: { type: 'readOnly' } });
  assert.equal(s.threadSandbox.get('t2'), 'danger-full-access', '还没成功就不记');
  change.commit();
  assert.equal(s.threadSandbox.get('t2'), 'read-only');
  assert.deepEqual(s._sandboxOverride('t2', 'read-only').params, {});
  assert.deepEqual(s._sandboxOverride('t2', 'workspace-write').params, { sandboxPolicy: { type: 'readOnly', networkAccess: false } }, '学到的降级照给');
});

test('选号：哪个号都没有这个模型时不按模型筛', (t) => {
  const dir = freshDir(t);
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  t.after(() => setModelSupport(() => true));
  setModelSupport(() => false);
  const member = { kind: 'user', key: 'u:x' };
  const home = createHome('cx-s');
  writeFileSync(path.join(home, 'auth.json'), '{}');
  accounts.upsertAccount({ id: 'cx-s', label: 's', kind: 'chatgpt', home, shared: true });
  assert.equal(pickAccount(member, { model: 'gpt-6.1-sol' }).accountId, 'cx-s');
});

test('开跑名额：占着的名额算进并发，同一会话自己的不算', () => {
  reserveRun('u:r', 't-a');
  reserveRun('u:r', 't-b');
  assert.equal(reservedRuns('u:r'), 2);
  assert.equal(reservedRuns('u:r', 't-a'), 1);
});
