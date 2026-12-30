// 按配置档目录收无头浏览器的残留进程：只认命令行里 --user-data-dir 的完整取值，不看进程名归谁、不顺着父进程号杀。
// 父进程号会悬空、进程名和用户自己开着的浏览器一样，两样都会误伤；配置档目录是我们自己建的，别人不会用。

import { execFile, spawnSync } from 'node:child_process';
import path from 'node:path';

// 三种写法都见过："--user-data-dir=C:\a b"（整个参数带引号）、--user-data-dir="C:\a"（Edge 自我重启后）、不带引号。
// 重复给出时浏览器以最后一个为准。目录经环境变量传进来，不拼进脚本。
function winScript(browserPath) {
  const names = [...new Set(['msedge.exe', 'chrome.exe', path.win32.basename(String(browserPath || '')).toLowerCase()])]
    .filter((n) => /^[\w.-]+\.exe$/.test(n));
  return `$d = $env:BRIDGE_REAP_PROFILE
$rx = '"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=([^\\s"]+)'
$n = 0
foreach ($p in @(Get-CimInstance Win32_Process -Filter "${names.map((n) => `Name='${n}'`).join(' OR ')}")) {
  $m = [regex]::Matches([string]$p.CommandLine, $rx)
  if ($m.Count -eq 0) { continue }
  $g = $m[$m.Count - 1].Groups
  $v = ($g[1].Value + $g[2].Value + $g[3].Value).Replace('/', '\\').TrimEnd('\\')
  if (-not [string]::Equals($v, $d, [StringComparison]::OrdinalIgnoreCase)) { continue }
  $n++
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
$n`;
}

/** ps 给出的一行命令行（引号已经没了）里，浏览器用的配置档是不是恰好是 dir。 */
export function usesProfile(commandLine, dir) {
  const line = String(commandLine), key = '--user-data-dir=';
  const i = line.lastIndexOf(' ' + key);
  if (i < 0) return false;
  const rest = line.slice(i + 1 + key.length);
  if (!rest.startsWith(dir)) return false;
  // 目录名里可能有空格：后面要么结束，要么接着下一个参数或起始页，否则是一个更长的目录名
  return /^\/?(\s+(-|[a-z]+:)|\s*$)/i.test(rest.slice(dir.length));
}

function plan(dir, browserPath) {
  if (!dir || !path.isAbsolute(dir)) return null;
  const full = path.resolve(dir);
  if (full === path.parse(full).root) return null;
  if (process.platform !== 'win32') return { file: 'ps', args: ['-eo', 'pid=,args='], options: { timeout: 10_000, maxBuffer: 32 << 20 }, full };
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', winScript(browserPath)],
    options: { windowsHide: true, timeout: 30_000, env: { ...process.env, BRIDGE_REAP_PROFILE: full } },
    full,
  };
}

function settle(p, stdout) {
  if (process.platform === 'win32') return Number(String(stdout).trim().split(/\s+/).pop()) || 0;
  let n = 0;
  for (const line of String(stdout).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || Number(m[1]) === process.pid || !usesProfile(m[2], p.full)) continue;
    try { process.kill(Number(m[1]), 'SIGKILL'); n++; } catch { /* 已经退了 */ }
  }
  return n;
}

/** 收掉正在用这个配置档的浏览器进程，返回命中数；查不了算 0，永不抛。 */
export function reapProfile(dir, browserPath = '') {
  const p = plan(dir, browserPath);
  if (!p) return Promise.resolve(0);
  return new Promise((resolve) => {
    try { execFile(p.file, p.args, p.options, (err, stdout) => resolve(err ? 0 : settle(p, stdout))); } catch { resolve(0); }
  });
}

/** 同上，进程退出处理器里用的同步版。 */
export function reapProfileSync(dir, browserPath = '') {
  const p = plan(dir, browserPath);
  if (!p) return 0;
  const r = spawnSync(p.file, p.args, { ...p.options, encoding: 'utf8', timeout: 15_000 });
  return r.status === 0 ? settle(p, r.stdout) : 0;
}
