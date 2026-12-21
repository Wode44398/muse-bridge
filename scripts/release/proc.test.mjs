import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { planKill, killTreeVerified, startTime, alive } from './proc.mjs';

test('结束进程树：只认创建时间不早于父进程的子孙，父进程号悬空的旧进程不算', () => {
  const t = Date.parse('2026-12-20T10:00:00Z');
  const table = [
    { pid: 100, ppid: 1, created: t },
    { pid: 101, ppid: 100, created: t + 1000 },
    { pid: 102, ppid: 101, created: t + 2000 },
    // 父进程号碰巧是 100，但比 100 早得多就起了：是别人的进程（父亲早死、号被 100 复用）
    { pid: 50, ppid: 100, created: t - 3600e3 },
  ];
  assert.deepEqual(planKill(100, '2026-12-20T10:00:00.000Z', table), { result: 'kill', pids: [100, 101, 102] });
});

test('结束进程树：根的创建时间对不上（PID 被复用）、不知道创建时间、进程已不在，一律不动手', () => {
  const t = Date.parse('2026-12-20T10:00:00Z');
  const table = [{ pid: 100, ppid: 1, created: t }];
  assert.equal(planKill(100, '2026-12-20T11:00:00Z', table).result, 'reused');
  assert.equal(planKill(100, null, table).result, 'no-start-time');
  assert.equal(planKill(999, '2026-12-20T10:00:00Z', table).result, 'gone');
});

test('结束进程树（真进程）：子进程和孙进程一起结束；创建时间对不上就不结束', { timeout: 90000 }, async () => {
  // 孙进程 60 秒后自己退出：测试失败也不留常驻进程
  const grand = 'setTimeout(()=>{},60000)';
  const kid = `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore'});console.log(c.pid);setTimeout(()=>{},60000)`;
  const child = spawn(process.execPath, ['-e', kid], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    const grandPid = Number(await new Promise((r) => child.stdout.once('data', (d) => r(String(d).trim()))));
    const created = startTime(child.pid);
    assert.ok(created);
    const wrong = await killTreeVerified(child.pid, new Date(Date.parse(created) - 3600e3).toISOString());
    assert.equal(wrong.result, 'reused');
    assert.ok(alive(child.pid) && alive(grandPid));
    const none = await killTreeVerified(child.pid, null);
    assert.equal(none.result, 'no-start-time');
    const r = await killTreeVerified(child.pid, created);
    assert.equal(r.result, 'killed');
    assert.deepEqual(r.killed.sort(), [child.pid, grandPid].sort());
    await new Promise((res) => (child.exitCode !== null ? res() : child.once('exit', res)));
    for (let i = 0; i < 20 && alive(grandPid); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(alive(grandPid), false);
  } finally { if (child.exitCode === null) child.kill(); }
});
