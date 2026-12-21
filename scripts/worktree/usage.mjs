// 「这棵树是不是还有人在用」的迹象。只能看到间接证据：进程命令行、近期的提交与改动、Claude Code 会话记录。
// 看不到进程的工作目录（Windows 上要读别的进程的 PEB），所以「未发现」不等于「没人用」。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ACTIVE_HOURS = 24;

export function listProcesses() {
  if (process.platform !== 'win32') {
    return new Promise((resolve) => {
      execFile('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve(null);
        resolve(out.split('\n').filter(Boolean).map((l) => {
          const m = /^\s*(\d+)\s+(.*)$/.exec(l);
          return m ? { pid: Number(m[1]), name: m[2].split(' ')[0], cmd: m[2] } : null;
        }).filter(Boolean));
      });
    });
  }
  const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine,ExecutablePath | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${ps}`],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      try {
        const arr = [].concat(JSON.parse(out));
        resolve(arr.map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: `${p.ExecutablePath || ''} ${p.CommandLine || ''}` })));
      } catch { resolve(null); }
    });
  });
}

// 路径后面必须跟分隔符、引号、空白或结尾，免得 cb-agy 误配到 cb-agy2。
function pathMatcher(wtPath) {
  const variants = new Set([wtPath, wtPath.replace(/\\/g, '/')]);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = [...variants].map(esc).join('|');
  return new RegExp(`(?:${body})(?=$|[\\\\/"'\\s;])`, 'i');
}

export function processesUsing(wtPath, procs) {
  if (!procs) return null;
  const re = pathMatcher(path.resolve(wtPath));
  return procs.filter((p) => p.pid !== process.pid && p.cmd && re.test(p.cmd)
    && !/Get-CimInstance Win32_Process/.test(p.cmd));
}

function recent(file, now) {
  try { return now - fs.statSync(file).mtimeMs < ACTIVE_HOURS * 3600e3; } catch { return false; }
}

// Claude Code 按 cwd 把会话记在 projects/<路径里非字母数字都换成 -> 下。
function claudeSessionRecent(wtPath, now) {
  const slug = path.resolve(wtPath).replace(/[^A-Za-z0-9]/g, '-');
  const roots = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')].filter(Boolean);
  for (const r of roots) {
    const dir = path.join(r, 'projects', slug);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    if (names.some((n) => n.endsWith('.jsonl') && recent(path.join(dir, n), now))) return true;
  }
  return false;
}

// 返回 { state: '有' | '未发现' | '未知', reasons: [] }。procs 为 null 表示进程表没拿到。
export function usageSignals({ wtPath, gitDir, dirty, procs, now = Date.now() }) {
  const reasons = [];
  const using = processesUsing(wtPath, procs);
  if (using && using.length) {
    const names = {};
    for (const p of using) names[p.name] = (names[p.name] || 0) + 1;
    reasons.push('进程：' + Object.entries(names).map(([n, c]) => (c > 1 ? `${n}×${c}` : n)).join('、'));
  }
  if (gitDir && recent(path.join(gitDir, 'logs', 'HEAD'), now)) reasons.push(`${ACTIVE_HOURS} 小时内有提交或切换`);
  if (dirty && dirty.slice(0, 300).some((e) => recent(path.join(wtPath, e.file), now))) reasons.push(`${ACTIVE_HOURS} 小时内有未提交的改动`);
  if (claudeSessionRecent(wtPath, now)) reasons.push(`${ACTIVE_HOURS} 小时内有 Claude Code 会话`);
  if (reasons.length) return { state: '有', reasons };
  if (!procs) return { state: '未知', reasons: ['进程表没拿到'] };
  return { state: '未发现', reasons: [] };
}
