import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { realProc } from './proc.mjs';
import path from 'node:path';
import os from 'node:os';
import { lockIsStale, createLock } from './lock.mjs';

test('陈旧判断：进程不在了算陈旧', () => {
  assert.equal(lockIsStale({ pid: 10, startTime: '2026-12-20T10:00:00Z' }, { alive: false }), true);
});

test('陈旧判断：PID 活着但创建时间对不上（PID 被复用）算陈旧', () => {
  assert.equal(lockIsStale({ pid: 10, startTime: '2026-12-20T10:00:00.000Z' }, { alive: true, startTime: '2026-12-20T11:30:00.000Z' }), true);
});

test('陈旧判断：锁里没记创建时间，只按锁的年龄判（超过 12 小时算陈旧）', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  assert.equal(lockIsStale({ pid: 10, since: '2026-12-20T11:00:00Z' }, { alive: true, startTime: 'x' }, now), false);
  assert.equal(lockIsStale({ pid: 10, since: '2026-12-19T10:00:00Z' }, { alive: true, startTime: 'x' }, now), true);
});

test('陈旧判断：PID 和创建时间都对上算活着；读不到创建时间时宁可当活着', () => {
  assert.equal(lockIsStale({ pid: 10, startTime: '2026-12-20T10:00:00.1234567Z' }, { alive: true, startTime: '2026-12-20T10:00:00.1234567Z' }), false);
  assert.equal(lockIsStale({ pid: 10, startTime: '2026-12-20T10:00:00Z' }, { alive: true, startTime: null }), false);
  assert.equal(lockIsStale(null, { alive: true }), true);
});

// 假进程表：pid → 创建时间；不在表里就是不在了
function fakeProc(pid, table) {
  return { pid, alive: (p) => p in table, startTime: (p) => table[p] || null };
}

test('锁：先到的拿到，后到的看到持有者；放锁后后到的能拿', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-'));
  try {
    const file = path.join(dir, 'executor.lock');
    const table = { 100: '2026-12-20T10:00:00Z', 200: '2026-12-20T10:01:00Z' };
    const a = createLock(file, fakeProc(100, table));
    const b = createLock(file, fakeProc(200, table));
    assert.equal(a.acquire().ok, true);
    const r = b.acquire();
    assert.equal(r.ok, false);
    assert.equal(r.holder.pid, 100);
    assert.equal(b.holder().pid, 100);
    a.release();
    assert.equal(existsSync(file), false);
    assert.equal(b.acquire().ok, true);
    b.release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁：上一个执行者死了、或 PID 被别的进程复用，新执行者接管', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-'));
  try {
    const file = path.join(dir, 'executor.lock');
    writeFileSync(file, JSON.stringify({ pid: 100, startTime: '2026-12-20T10:00:00Z' }));
    const table = { 200: '2026-12-20T10:01:00Z' };
    const b = createLock(file, fakeProc(200, table));
    assert.equal(b.holder(), null);
    assert.equal(b.acquire().ok, true);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 200);
    b.release();
    // PID 100 又活了，但已是另一个进程（创建时间不同）
    writeFileSync(file, JSON.stringify({ pid: 100, startTime: '2026-12-20T10:00:00Z' }));
    const table2 = { 100: '2026-12-20T12:00:00Z', 300: '2026-12-20T12:01:00Z' };
    const c = createLock(file, fakeProc(300, table2));
    assert.equal(c.acquire().ok, true);
    c.release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁：只删自己的锁，锁已被别人接管时放锁不误删', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-'));
  try {
    const file = path.join(dir, 'executor.lock');
    const table = { 100: '2026-12-20T10:00:00Z' };
    const a = createLock(file, fakeProc(100, table));
    assert.equal(a.acquire().ok, true);
    writeFileSync(file, JSON.stringify({ pid: 999, startTime: 'x' }));
    a.release();
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 999);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁：别人正在接管陈旧锁时不跟着删', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-'));
  try {
    const file = path.join(dir, 'executor.lock');
    writeFileSync(file, JSON.stringify({ pid: 100, startTime: '2026-12-20T10:00:00Z' }));
    writeFileSync(file + '.takeover', JSON.stringify({ pid: 400 }));
    const b = createLock(file, fakeProc(200, { 200: '2026-12-20T10:01:00Z' }));
    assert.equal(b.acquire().ok, false);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 100);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁：锁文件刚建还没写内容（读到空）时不删它；空文件放了很久才当陈旧接管', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-'));
  try {
    const file = path.join(dir, 'executor.lock');
    writeFileSync(file, '');
    const b = createLock(file, fakeProc(200, { 200: '2026-12-20T10:01:00Z' }));
    assert.equal(b.acquire().ok, false);
    assert.equal(readFileSync(file, 'utf8'), '', '别人的新锁没被删');
    const old = new Date(Date.now() - 60000);
    utimesSync(file, old, old);
    assert.equal(b.acquire().ok, true);
    b.release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁：真子进程持锁时别人拿不到、看得到持有者；子进程死了就能接管', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-real-'));
  let child;
  try {
    const file = path.join(dir, 'executor.lock');
    const holderJs = path.join(dir, 'holder.mjs');
    writeFileSync(holderJs, [
      `import { createLock } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'lock.mjs')).href)};`,
      `import { realProc } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'proc.mjs')).href)};`,
      `const l = createLock(${JSON.stringify(file)}, realProc);`,
      `console.log(l.acquire().ok ? 'held' : 'busy');`,
      // 自己 30 秒后退出：测试被打断也不留常驻进程
      'setTimeout(() => process.exit(0), 30000);',
    ].join('\n'));
    child = spawn(process.execPath, [holderJs], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    const line = await new Promise((resolve) => child.stdout.once('data', (d) => resolve(String(d).trim())));
    assert.equal(line, 'held');
    const me = createLock(file, realProc);
    assert.equal(me.holder().pid, child.pid);
    assert.equal(me.acquire().ok, false);
    child.kill();
    await new Promise((r) => child.once('exit', r));
    assert.equal(me.holder(), null);
    assert.equal(me.acquire().ok, true);
    me.release();
    assert.equal(existsSync(file), false);
  } finally {
    if (child && child.exitCode === null) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
