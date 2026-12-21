// 跑外部命令的两种方式：短命令同步收输出；长命令（出包、构建网页端）输出直接写日志文件。
import { spawn, spawnSync } from 'node:child_process';
import { openSync, closeSync, appendFileSync } from 'node:fs';
import { killChildTreeSafe } from '../../src/runtime/proc-tree.mjs';

// git、node 输出 UTF-8；robocopy、taskkill、schtasks 按系统代码页（GBK）输出：UTF-8 解出替换符就改按 GBK 解
export function decode(buf) {
  if (!buf || !buf.length) return '';
  const s = buf.toString('utf8');
  if (!s.includes('\uFFFD')) return s;
  try { return new TextDecoder('gbk').decode(buf); } catch { return s; }
}

export function runSync(cmd, args, { cwd, env, timeoutMs = 120000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, windowsHide: true, timeout: timeoutMs, maxBuffer: 64 << 20 });
  const so = decode(r.stdout), se = decode(r.stderr);
  const out = `${so}${se ? (so ? '\n' : '') + se : ''}`.trim();
  return { code: r.status ?? -1, out, error: r.error ? String(r.error.message || r.error) : '' };
}

// 输出接到文件句柄上（操作系统层面的重定向），不经管道：
// · build-apk.ps1 不能在 PowerShell 里接管道或重定向（PS 5.1 会把 vite 写到 stderr 的警告包成错误中断），
//   外层把句柄换成文件不受影响；
// · Gradle 守护进程会继承句柄常驻，管道读端永远等不到 EOF，文件没有这个问题。只等进程 exit，不等流关闭。
export function runToFile(cmd, args, { cwd, env, logFile, timeoutMs = 30 * 60000, onSpawn } = {}) {
  return new Promise((resolve) => {
    appendFileSync(logFile, `\n===== ${new Date().toISOString()} ${cmd} ${args.join(' ')}\n`);
    const fd = openSync(logFile, 'a');
    let child;
    try { child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd], windowsHide: true }); } catch (e) {
      closeSync(fd);
      resolve({ code: -1, timedOut: false, error: String(e.message || e) });
      return;
    }
    closeSync(fd);
    let timedOut = false, done = false;
    // 超时：从自己 spawn 的这个子进程（手里有句柄，PID 一定是它）往下按创建时间收，不用 taskkill /T
    const timer = setTimeout(() => { timedOut = true; killChildTreeSafe(child).catch(() => {}); }, timeoutMs);
    const finish = (code, error = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, timedOut, error });
    };
    child.on('error', (e) => finish(-1, String(e.message || e)));
    child.on('exit', (code) => finish(code ?? -1));
    if (onSpawn && child.pid) onSpawn(child.pid);
  });
}
