// Claude 订阅号池「冻结」：激活号恒不冻结、最后一个没冻结的号不许冻、冻结的号不进路由候选（连「各号都满了」的退路也不退到它）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'claude-freeze-'));
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
  token: 'test-token-0123456789abcdef0123456789',
  claudeAccounts: [
    { id: 'a1', label: 'A', token: 'tokA' },
    { id: 'a2', label: 'B', token: 'tokB' },
    { id: 'a3', label: 'C', token: 'tokC', freeze: { at: Date.now() - 7200_000, until: Date.now() - 1000 } },
  ],
  claudeActiveAccount: 'a1',
  claudeAutoSwitch: { enabled: true, strategy: 'fill', seamless: false },
}));
process.env.BRIDGE_DATA_ROOT = dir;

const acc = await import('./claude-account.mjs');
const router = await import('./account-router.mjs');
const { applyProbedLimits } = await import('./status.mjs');
const { isFrozen, makeFreeze, normFreeze } = await import('./pool-freeze.mjs');
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('口径：过期的冻结读回来当没冻结；时长夹在 1 分钟到 90 天', () => {
  assert.equal(normFreeze({ at: 1, until: Date.now() - 1 }), null);
  assert.equal(isFrozen({ freeze: { at: 1, until: 0 } }), true);
  const f = makeFreeze(5);
  assert.ok(f.until - f.at >= 60_000);
  assert.equal(makeFreeze(0).until, 0);
  assert.equal(acc.listAccounts().find((a) => a.id === 'a3').frozen, false, '配置里过期的冻结不生效');
});

test('冻结激活号：当场换走；冻结的号切不过去；最后一个没冻结的号不许冻', () => {
  const r = acc.setFreeze('a1', { frozen: true, forMs: 3600_000 });
  assert.equal(r.ok, true);
  assert.equal(r.switchedTo, 'a2');
  assert.equal(acc.activeAccountId(), 'a2');
  assert.equal(acc.setActive('a1').error, '该账号已冻结，请先解冻，再切换');
  assert.deepEqual(acc.routableAccounts().map((a) => a.id), ['a2', 'a3']);
  assert.equal(acc.setFreeze('a3', { frozen: true }).ok, true);
  assert.equal(acc.setFreeze('a2', { frozen: true }).error, '至少保留一个未冻结的账号');
  assert.equal(acc.deleteAccount('a2').error, '删除后账号池中将只剩已冻结的账号，请先解冻一个账号');
  const saved = JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8'));
  assert.equal(saved.claudeAccounts.find((a) => a.id === 'a3').freeze.until, 0, '直到手动解冻 = until 0');
  acc.setFreeze('a3', { frozen: false });
});

test('路由：当前号用满时不换到冻结的号；最早恢复时刻也不算它', async () => {
  // a2 在用且用满；a1 冻结着但额度全空；a3 也用满、更晚恢复
  const soon = Date.now() + 3600_000, later = Date.now() + 5 * 3600_000;
  applyProbedLimits({ five_hour: { pct: 100, status: 'rejected', resetsAt: soon }, seven_day: { pct: 10 } }, 'a2');
  applyProbedLimits({ five_hour: { pct: 0 }, seven_day: { pct: 0 } }, 'a1');
  applyProbedLimits({ five_hour: { pct: 100, status: 'rejected', resetsAt: later }, seven_day: { pct: 10 } }, 'a3');
  const sw = await router.routeBeforeQuery({ model: 'claude-opus-5-5' });
  assert.equal(sw, null, '只剩冻结的号有余量：不换');
  assert.equal(acc.activeAccountId(), 'a2');
  const at = router.poolAvailableAt('claude-opus-5-5');
  assert.ok(at >= soon - 1000 && at < later, '最早恢复的是 a2，不是冻结着、此刻就空的 a1');
  // 解冻后马上就能换过去
  acc.setFreeze('a1', { frozen: false });
  const sw2 = await router.routeBeforeQuery({ model: 'claude-opus-5-5' });
  assert.equal(sw2?.to, 'a1');
});
