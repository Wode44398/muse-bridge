// 上次意外退出留下的备用会话：没用过的清掉，用过的一律留着。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-spare-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.AGY_HOME_DIR = path.join(tmp, 'home');
delete process.env.AGY_APP_DATA_DIR;
process.env.AGY_NO_WARMUP = '1';

const { agyDataDirsOf, setAcpClientForTest } = await import('./acp/index.mjs');
const { AcpClient } = await import('./acp/client.mjs');
const { MAX_TRANSCRIPT_BYTES } = await import('./disk-history.mjs');
const { sweepSpareLeftovers } = await import('./spare-ids.mjs');
await import('./spare.mjs');

setAcpClientForTest(new AcpClient({ daemonCwd: path.join(tmp, 'daemon'), dataDir: path.join(tmp, 'agy-data'), logFile: null }));
after(() => {
  setAcpClientForTest(null);
  rmSync(tmp, { recursive: true, force: true });
});

test('转录大到超过读取上限的遗留备用会话算用过，不删；空的照旧清掉', async () => {
  const ctx = { kind: 'admin', key: 'admin', agyDir: path.join(tmp, 'meta'), cwd: tmp };
  const dataDir = agyDataDirsOf(ctx)[0];
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(tmp)), '只在临时目录里删');
  mkdirSync(ctx.agyDir, { recursive: true });
  const used = '77777777-2222-3333-4444-555555555555';
  const idle = '88888888-2222-3333-4444-555555555555';
  const logs = (sid) => path.join(dataDir, 'brain', sid, '.system_generated', 'logs');
  for (const sid of [used, idle]) mkdirSync(logs(sid), { recursive: true });
  const big = path.join(logs(used), 'transcript_full.jsonl');
  writeFileSync(big, '{}\n');
  truncateSync(big, MAX_TRANSCRIPT_BYTES + 1);
  const ledger = path.join(ctx.agyDir, 'agy-spares.json');
  writeFileSync(ledger, JSON.stringify({ spares: [{ sid: used, dir: '' }, { sid: idle, dir: '' }] }));

  sweepSpareLeftovers(ctx);
  for (let i = 0; i < 100 && existsSync(ledger); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(existsSync(ledger) ? readFileSync(ledger, 'utf8') : '', '');
  assert.equal(existsSync(big), true);
  assert.equal(existsSync(path.join(dataDir, 'brain', idle)), false);
});
