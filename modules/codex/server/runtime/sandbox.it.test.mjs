// 已加载的线程换沙箱档：下一轮要真的生效（看 rollout 里这一轮的 turn_context）。BRIDGE_CODEX_IT=1 才跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { startHarness } from '../testing/app-server-harness.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';

function turnPolicies(home) {
  const walk = (d) => { try { return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])); } catch { return []; } };
  const out = [];
  for (const f of walk(path.join(home, 'sessions'))) {
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.includes('"turn_context"')) continue;
      try { const o = JSON.parse(line); if (o.type === 'turn_context') out.push(o.payload?.sandbox_policy?.type || o.payload?.sandbox_policy); } catch {}
    }
  }
  return out;
}

test('已加载的线程换沙箱档：danger-full-access → read-only → danger-full-access 逐轮生效', { skip, timeout: 120_000 }, async () => {
  const h = await startHarness({});
  try {
    const run = (threadId, sandbox) => h.client.runTurn({ message: 'hi', threadId, cwd: h.workDir, sandbox, approvalPolicy: 'never', model: 'mock-model' });
    const a = await run(undefined, 'danger-full-access');
    assert.equal(a.status, 'completed', a.errorMsg);
    const b = await run(a.threadId, 'read-only');
    assert.equal(b.status, 'completed', b.errorMsg);
    const c = await run(a.threadId, 'danger-full-access');
    assert.equal(c.status, 'completed', c.errorMsg);
    await new Promise((r) => setTimeout(r, 300));
    const policies = turnPolicies(h.home).map((p) => String(p).toLowerCase().replace(/[-_]/g, ''));
    assert.equal(policies.length, 3, JSON.stringify(policies));
    assert.match(policies[0], /dangerfullaccess/);
    assert.match(policies[1], /readonly/);
    assert.match(policies[2], /dangerfullaccess/);
  } finally { await h.cleanup(); }
});
