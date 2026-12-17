import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findExternalHolder } from './external-holder.mjs';

function withReg(entries, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-reg-'));
  try {
    for (const e of entries) writeFileSync(path.join(dir, `${e.pid}.json`), JSON.stringify(e));
    writeFileSync(path.join(dir, 'garbage.json'), '{');
    return fn(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const SID = '11111111-2222-3333-4444-555555555555';
// 用父进程 pid 当「活着的外部进程」（必定存在、又不是本进程）。
const LIVE = process.ppid;

test('Desktop 活进程持有 → 报出持有者', () => withReg(
  [{ pid: LIVE, sessionId: SID, entrypoint: 'claude-desktop', status: 'busy', name: 'x' }],
  (dir) => {
    const h = findExternalHolder(SID, dir);
    assert.equal(h?.label, 'Claude Desktop');
    assert.equal(h?.status, 'busy');
  }));

test('bridge 自己的 sdk-ts 进程不算外部持有', () => withReg(
  [{ pid: LIVE, sessionId: SID, entrypoint: 'sdk-ts', status: 'busy' }],
  (dir) => assert.equal(findExternalHolder(SID, dir), null)));

test('进程已死的残留登记不算', () => withReg(
  [{ pid: 2147480000, sessionId: SID, entrypoint: 'cli', status: 'idle' }],
  (dir) => assert.equal(findExternalHolder(SID, dir), null)));

test('别的会话 / 注册表目录不存在 → null', () => {
  withReg([{ pid: LIVE, sessionId: 'other', entrypoint: 'cli' }],
    (dir) => assert.equal(findExternalHolder(SID, dir), null));
  assert.equal(findExternalHolder(SID, path.join(os.tmpdir(), 'no-such-reg-dir-xyz')), null);
});

// —— 接管 ——
import { canTakeOver, releaseExternalHolder } from './external-holder.mjs';

test('只有 Desktop 的空闲进程可接管', () => {
  assert.equal(canTakeOver({ entrypoint: 'claude-desktop', status: 'idle' }), true);
  assert.equal(canTakeOver({ entrypoint: 'claude-desktop', status: 'busy' }), false);
  assert.equal(canTakeOver({ entrypoint: 'cli', status: 'idle' }), false);
  assert.equal(canTakeOver(null), false);
});

test('接管：命令行不含 --resume=<id> 不杀（防 pid 复用）', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-reg-'));
  try {
    writeFileSync(path.join(dir, `${LIVE}.json`), JSON.stringify({ pid: LIVE, sessionId: SID, entrypoint: 'claude-desktop', status: 'idle' }));
    let killed = 0;
    const r = await releaseExternalHolder(SID, LIVE, { regDir: dir, readCmdline: async () => 'node something.js', kill: () => { killed++; } });
    assert.deepEqual(r, { ok: false, reason: 'cmdline_mismatch' });
    assert.equal(killed, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('接管：Desktop 正在生成不杀', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-reg-'));
  try {
    writeFileSync(path.join(dir, `${LIVE}.json`), JSON.stringify({ pid: LIVE, sessionId: SID, entrypoint: 'claude-desktop', status: 'busy' }));
    let killed = 0;
    const r = await releaseExternalHolder(SID, LIVE, { regDir: dir, readCmdline: async () => `x --resume=${SID}`, kill: () => { killed++; } });
    assert.equal(r.ok, false);
    assert.equal(killed, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('接管：真起一个子进程冒充 Desktop 持有者，核对后结束并清掉登记', async () => {
  const { spawn } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', `--resume=${SID}`], { stdio: 'ignore' });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-reg-'));
  try {
    const f = path.join(dir, `${child.pid}.json`);
    writeFileSync(f, JSON.stringify({ pid: child.pid, sessionId: SID, entrypoint: 'claude-desktop', status: 'idle' }));
    const r = await releaseExternalHolder(SID, child.pid, { regDir: dir, readCmdline: async () => `node --resume=${SID}` });
    assert.deepEqual(r, { ok: true });
    assert.equal(existsSync(f), false);
    assert.equal(findExternalHolder(SID, dir), null);
  } finally { try { child.kill(); } catch {} rmSync(dir, { recursive: true, force: true }); }
});
