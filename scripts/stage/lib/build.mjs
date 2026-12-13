// 在演出副本里构建前端（产物在副本自己的 public/app，不碰正式服的 public/app，也不跑 vite dev）。
// 副本按 commit 固定，构建一次就够：public/app/.stage-built 记着 commit，对得上就跳过。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function ensureBuilt({ dir, sha, logFile, log = console.log }) {
  const stamp = path.join(dir, 'public', 'app', '.stage-built');
  try { if (fs.readFileSync(stamp, 'utf8').trim() === sha) return false; } catch { /* 没构建过 */ }
  log('  前端：构建中（约一两分钟）…');
  const env = { ...process.env };
  delete env.BRIDGE_APK_OUT;   // 设了会改道到 apk 的临时目录
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const out = fs.openSync(logFile, 'w');
  const r = spawnSync(process.execPath, [path.join(dir, 'web', 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: path.join(dir, 'web'), env, stdio: ['ignore', out, out], windowsHide: true, timeout: 15 * 60_000,
  });
  fs.closeSync(out);
  if (r.status !== 0) throw new Error(`前端构建失败（退出码 ${r.status}），日志：${logFile}`);
  fs.writeFileSync(stamp, sha);
  return true;
}
