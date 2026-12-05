// 找本机 Codex 桌面版的 resources 目录（里面有 app.asar 与提示音）。只认 Windows 的 MSIX 安装：
// C:\Program Files\WindowsApps\OpenAI.Codex_<版本>_<架构>__<发布者>\app\resources。
// WindowsApps 目录本身通常不让列（包里的文件可以读），列不了就问一次 Get-AppxPackage。

import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const PKG_DIR = /^OpenAI\.Codex_(\d+(?:\.\d+)*)_[a-z0-9]+__[a-z0-9]+$/i;

const versionKey = (v) => String(v).split('.').map((n) => Number(n) || 0);
function newer(a, b) {
  const x = versionKey(a); const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

const resourcesOf = (installDir) => {
  const dir = path.join(installDir, 'app', 'resources');
  return existsSync(path.join(dir, 'app.asar')) ? dir : null;
};

/** 在 WindowsApps 目录里挑最高版本的 Codex 包；列不了目录回 undefined（与「列了但没有」的 null 区分）。 */
export function pickFromWindowsApps(root) {
  let names;
  try { names = readdirSync(root); } catch { return undefined; }
  let best = null;
  for (const name of names) {
    const m = PKG_DIR.exec(name);
    if (!m) continue;
    if (!best || newer(m[1], best.version)) best = { version: m[1], name };
  }
  return best ? resourcesOf(path.join(root, best.name)) : null;
}

function appxInstallLocation() {
  return new Promise((resolve) => {
    const script = '(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version | Select-Object -Last 1).InstallLocation';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 20_000, windowsHide: true }, (err, stdout) => {
        resolve(err ? '' : String(stdout || '').trim());
      });
  });
}

let pending = null;
let askedAppx = false;
let appxResult = null;

/** resources 目录或 null。不抛；PowerShell 只问一次（进程内缓存），WindowsApps 能列时每次都重新列以跟上更新。 */
export function findCodexResources() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  if (pending) return pending;
  pending = (async () => {
    const root = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
    const listed = pickFromWindowsApps(root);
    if (listed !== undefined) return listed;
    if (!askedAppx) {
      askedAppx = true;
      const loc = await appxInstallLocation();
      appxResult = loc ? resourcesOf(loc) : null;
    }
    return appxResult && existsSync(path.join(appxResult, 'app.asar')) ? appxResult : null;
  })().catch(() => null).finally(() => { pending = null; });
  return pending;
}

/** 桌面版更新后旧目录会消失：让下一次查找重新问 PowerShell。 */
export function forgetCodexResources() {
  askedAppx = false;
  appxResult = null;
}
