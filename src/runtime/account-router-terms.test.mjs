// 号池「待同意条款」（account-router.mjs noteLimitHit kind:'terms' / clearTermsHold）：
//   · 路由关着也记下（号池卡要标出来），但不换号；
//   · 路由开着：挡整个号、换到别的号，切换理由 'terms'；
//   · 这个号跑通一轮（clearTermsHold）或手动切到它（clearCooldown）就撤掉，额度类冷却不受影响。
// 数据根在临时目录；每种形态一个子进程（路由设置在模块加载时读）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mod = (rel) => JSON.stringify(pathToFileURL(path.join(HERE, rel)).href);

function run(script, { enabled }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'router-terms-'));
  try {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      token: 'test-token-0123456789abcdef0123456789',
      claudeAccounts: [{ id: 'k', label: 'K', token: 'tokK' }, { id: 'p', label: 'P', token: 'tokP' }],
      claudeActiveAccount: 'k',
      claudeAutoSwitch: { enabled, strategy: 'fill' },
    }));
    const env = { ...process.env, BRIDGE_DATA_ROOT: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'claude-home') };
    for (const k of ['BRIDGE_OVERLAY_DIR', 'BRIDGE_NO_AUTH', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch {} }
}

test('路由关着：记下待同意条款（号池卡标出来），不换号；跑通一轮即撤掉', () => {
  const out = run(`
    const router = await import(${mod('account-router.mjs')});
    const acc = await import(${mod('claude-account.mjs')});
    const o = {};
    o.sw = await router.noteLimitHit('k', { kind: 'terms', model: 'claude-opus-5-5' });
    o.block = router.routerStatus().blocks.k || null;
    o.active = acc.activeAccountId();
    o.rateOff = await router.noteLimitHit('p', { kind: 'rate_limit', model: 'claude-opus-5-5' });
    o.pBlocked = !!router.routerStatus().blocks.p;
    router.clearTermsHold('k');
    o.after = router.routerStatus().blocks.k || null;
    console.log(JSON.stringify(o));
  `, { enabled: false });
  assert.equal(out.sw, null);
  assert.equal(out.block.type, 'terms');
  assert.equal(out.block.terms, true);
  assert.equal(out.active, 'k');
  assert.equal(out.rateOff, null);
  assert.equal(out.pBlocked, false, '额度类照旧：路由关着不记冷却');
  assert.equal(out.after, null);
});

test('路由开着：换到别的号，理由 terms；同号的额度冷却不随条款标记一起撤', () => {
  const out = run(`
    const router = await import(${mod('account-router.mjs')});
    const acc = await import(${mod('claude-account.mjs')});
    const o = {};
    o.sw = await router.noteLimitHit('k', { kind: 'terms', model: 'claude-opus-5-5' });
    o.active = acc.activeAccountId();
    o.why = router.reasonText(o.sw && o.sw.reason);
    await router.noteLimitHit('k', { kind: 'rate_limit', type: 'five_hour', resetsAt: Date.now() + 3600000, model: 'claude-opus-5-5' });
    router.clearTermsHold('k');
    const b = router.routerStatus().blocks.k || null;
    o.after = b ? { type: b.type, terms: !!b.terms } : null;
    console.log(JSON.stringify(o));
  `, { enabled: true });
  assert.equal(out.sw.to, 'p');
  assert.equal(out.sw.reason, 'terms');
  assert.equal(out.active, 'p');
  assert.equal(out.why, '需在 claude.ai 同意新版条款');
  assert.deepEqual(out.after, { type: 'five_hour', terms: false });
});
