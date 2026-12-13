// 端口与进程：本机还跑着别的项目的常驻服务，Windows 上 bind 成功不等于端口归你（127.0.0.1 与 0.0.0.0 可以同时监听），
// 所以先按 netstat 查有没有人在听；收尾只认自己记下的 PID，并核对命令行确实是这个演出副本，绝不按端口或进程名去停。

import { execFileSync, spawnSync } from 'node:child_process';

const RESERVED = new Set([8787, 8799]);   // 正式服、dimensio 底座

/** 在这个端口上监听的 PID 集合（任何地址）。 */
export function listeningPids(port) {
  const pids = new Set();
  if (process.platform === 'win32') {
    let out = '';
    try { out = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true }) + execFileSync('netstat', ['-ano', '-p', 'tcpv6'], { encoding: 'utf8', windowsHide: true }); } catch { return pids; }
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().split(/\s+/);
      if (m.length >= 5 && m[0] === 'TCP' && /LISTEN/i.test(m[3]) && m[1].endsWith(':' + port)) pids.add(Number(m[4]));
    }
  } else {
    const r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
    for (const s of String(r.stdout || '').split(/\s+/)) if (s) pids.add(Number(s));
  }
  return pids;
}

export function pickPort(preferred) {
  if (preferred) {
    if (RESERVED.has(preferred)) throw new Error(`端口 ${preferred} 是保留端口（正式服 / dimensio 底座）`);
    if (listeningPids(preferred).size) throw new Error(`端口 ${preferred} 已被占用`);
    return preferred;
  }
  for (let p = 8851; p <= 8899; p++) if (!RESERVED.has(p) && !listeningPids(p).size) return p;
  throw new Error('8851–8899 都被占了，用 --port 指定一个');
}

export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** 进程的完整命令行（取不到回空串）。PowerShell 默认按系统代码页输出，中文路径会乱码、和副本路径对不上，先切成 UTF-8。 */
export function commandLine(pid) {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8', windowsHide: true });
    return String(r.stdout || '').trim();
  }
  try { return execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

/** 连同子进程树一起停。 */
export function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* 已经没了 */ } } }
}
