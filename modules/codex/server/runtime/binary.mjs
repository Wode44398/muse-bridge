// 找 codex 程序并起子进程。Windows 上优先原生 exe：桌面版按哈希目录更新，所以每次取最新的那份，
// 不把某个哈希缓存进配置。CODEX_BIN 显式指定且文件还在时优先。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { whichSync } from '@bridge/core/runtime/which.mjs';

let _resolved = null;
let _extraCandidate = null;

// 下载器（核心 runtime/codex-cli.mjs）装好的版本：fn() 返回 { file, args } 或路径或 null。
// 下载版是独立的 codex-app-server，本身就是 app-server、不认 `app-server` 子命令（多传一个位置参数直接报错），
// 所以它带自己的启动参数 args。由扩展启动时注册，binary 不静态依赖下载器，没有它也照常按其余顺序找。
export function setExtraCandidate(fn) {
  _extraCandidate = typeof fn === 'function' ? fn : null;
  _resolved = null;
}

function extraCandidate() {
  if (!_extraCandidate) return null;
  try {
    const hit = _extraCandidate();
    const file = typeof hit === 'string' ? hit : (hit?.path || hit?.file || '');
    if (!file || !existsSync(file)) return null;
    return { file, args: Array.isArray(hit?.args) ? hit.args.map(String) : APP_SERVER_SUBCOMMAND, version: typeof hit?.version === 'string' ? hit.version : null };
  } catch {
    return null;
  }
}

function findExeIn(dir, depth = 3) {
  if (depth < 0) return null;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && /^codex.*\.exe$/i.test(entry.name)) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const hit = findExeIn(path.join(dir, entry.name), depth - 1);
    if (hit) return hit;
  }
  return null;
}

function findNewestExeIn(dir, depth = 3) {
  const hits = [];
  const walk = (at, left) => {
    if (left < 0) return;
    let entries;
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isFile() && /^codex\.exe$/i.test(entry.name)) {
        try { hits.push({ full, mtime: statSync(full).mtimeMs }); } catch {}
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(at, entry.name), left - 1);
    }
  };
  walk(dir, depth);
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits[0]?.full || null;
}

// 程序的版本号（`--version` 输出里的 x.y.z）。按「路径 + mtime」缓存，同一份程序只问一次；问不出来 → null。
const _versions = new Map();
export function binaryVersion(file) {
  let mtime;
  try { mtime = statSync(file).mtimeMs; } catch { return null; }
  const hit = _versions.get(file);
  if (hit && hit.mtime === mtime) return hit.version;
  let version = null;
  try {
    const r = spawnSync(file, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    version = /(\d+\.\d+\.\d+)/.exec(String(r.stdout || '') + String(r.stderr || ''))?.[1] || null;
  } catch {}
  _versions.set(file, { mtime, version });
  return version;
}

/** x.y.z 比大小：a 新为正、旧为负；认不出的当最旧。 */
export function cmpVersion(a, b) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v || '')) ? String(v).split('.').map(Number) : null);
  const pa = p(a), pb = p(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * 几份候选里挑版本最新的（OpenAI 按客户端版本下发模型目录，旧程序看不到新模型）。只有一份时不问版本。
 * 版本相同按候选顺序（排前的优先）。version(file) 可注入（测试）。
 */
export function pickNewestVersion(cands, version = binaryVersion) {
  if (cands.length <= 1) return cands[0] || null;
  let best = null;
  for (const c of cands) {
    const v = c.version || version(c.file);
    if (!best || cmpVersion(v, best.version) > 0) best = { ...c, version: v };
  }
  return best;
}

// 一堆候选里挑修改时间最新的那份（不存在的跳过）。桌面版各渠道的 codex.exe 修改时间就是打包时间，新版一定更晚。
export function newestOf(files) {
  let best = null;
  for (const full of files) {
    if (!full) continue;
    let mtime;
    try { mtime = statSync(full).mtimeMs; } catch { continue; }
    if (!best || mtime > best.mtime) best = { full, mtime };
  }
  return best?.full || null;
}

// 微软商店版 Codex 桌面应用（2026-11 起桌面版改走 MSIX 包，%LOCALAPPDATA%\OpenAI\Codex\bin 停在 11-06 那份不再更新）：
// codex.exe 在包目录的 app\resources 下。包目录名随版本变，WindowsApps 又不让普通程序列目录，
// 只能从注册表的包仓库里查包名和 PackageRootFolder。只认桌面应用本体 OpenAI.Codex_<版本>，
// 同一仓库里的 OpenAI.CodexPrimaryRuntime.* 是运行时依赖（Python、Node、pwsh），没有 codex.exe。
const STORE_REPO = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';
const STORE_EXE_PATHS = [path.join('app', 'resources', 'codex.exe'), path.join('resources', 'codex.exe')];
const STORE_TTL_MS = 5 * 60_000;   // codexInstalled 会被频繁调，查注册表的结果缓存一会儿
let _store = null;

/** `reg query <仓库>` 的输出 → Codex 桌面应用的包名（可能并存几个版本）。 */
export function storePackageNames(regListing) {
  const out = [];
  for (const line of String(regListing || '').split(/\r?\n/)) {
    const name = line.trim().split('\\').pop();
    if (/^OpenAI\.Codex_\d/i.test(name || '')) out.push(name);
  }
  return out;
}

/** `reg query <包键> /v PackageRootFolder` 的输出 → 包目录。 */
export function storeRootOf(regValue) {
  return /^\s*PackageRootFolder\s+REG_\w+\s+(.+?)\s*$/m.exec(String(regValue || ''))?.[1] || '';
}

function regQuery(args) {
  const r = spawnSync('reg', ['query', ...args], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return r.status === 0 ? r.stdout || '' : '';
}

function storeCodexExes() {
  if (process.platform !== 'win32' || process.env.BRIDGE_CODEX_NO_STORE === '1') return [];
  if (_store && Date.now() - _store.at < STORE_TTL_MS) return _store.files;
  const files = [];
  try {
    for (const name of storePackageNames(regQuery([STORE_REPO]))) {
      const root = storeRootOf(regQuery([STORE_REPO + '\\' + name, '/v', 'PackageRootFolder']));
      const exe = root && STORE_EXE_PATHS.map((rel) => path.join(root, rel)).find((f) => existsSync(f));
      if (exe) files.push(exe);
    }
  } catch {}
  _store = { at: Date.now(), files };
  return files;
}

export function resolveCodex() {
  if (!_resolved) _resolved = locateCodex();
  return _resolved;
}

// 桌面版更新可能把程序挪走：进程退出、启动失败后下次重新找（商店版的包目录也重新查）。
export function forgetResolvedCodex() {
  _resolved = null;
  _store = null;
}

// 离线扩展包自带的 Codex（<扩展目录>/bin/codex.exe 及其辅助程序、rg.exe）——客户端机器上没装 Codex 也能跑。
export const BUNDLED_CODEX_DIR = fileURLToPath(new URL('../../bin/', import.meta.url));
export const bundledCodex = () => {
  const f = path.join(BUNDLED_CODEX_DIR, process.platform === 'win32' ? 'codex.exe' : 'codex');
  return existsSync(f) ? f : null;
};

// 纯查找、不缓存：resolveCodex 的本体，也给「装没装」探测用（codexInstalled）。
// 顺序：CODEX_BIN（存在才用）> {扩展包自带、下载器已装版本、Windows 桌面版（商店版 / 旧 bin / 插件，取最新）}里版本最新的 > npm 全局 > PATH。
// 返回 { file, viaShell, appServerArgs?, version? }（version 只在比过版本时有）。
export function locateCodex() {
  const override = process.env.CODEX_BIN;
  if (override && existsSync(override)) return { file: override, viaShell: /\.(cmd|bat)$/i.test(override) };
  // 扩展包自带、下载器装的、本机桌面版三者都在时按版本号取最新（同版本按这个顺序）：桌面版没跟上时下载器会装新版顶上
  const cands = [];
  const bundled = bundledCodex();
  if (bundled) cands.push({ file: bundled, viaShell: false });
  const downloaded = extraCandidate();
  if (downloaded) cands.push({ file: downloaded.file, viaShell: false, appServerArgs: downloaded.args, version: downloaded.version });
  if (process.platform !== 'win32') return pickNewestVersion(cands) || { file: 'codex', viaShell: false };

  // 本机装的桌面版：商店版包里的、旧安装方式的 bin\<哈希>\、插件目录里的，三处一起比，取最新的那份
  const localapp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  let exe = newestOf([
    ...storeCodexExes(),
    findNewestExeIn(path.join(localapp, 'OpenAI', 'Codex', 'bin'), 2),
    findNewestExeIn(path.join(os.homedir(), '.codex', 'plugins', '.plugin-appserver'), 1),
  ]);
  if (exe) cands.push({ file: exe, viaShell: false });
  if (cands.length) return pickNewestVersion(cands);

  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const scope = path.join(appdata, 'npm', 'node_modules', '@openai');
  try {
    for (const entry of readdirSync(scope, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      exe = findExeIn(path.join(scope, entry.name));
      if (exe) break;
    }
  } catch {}
  if (exe) return { file: exe, viaShell: false };

  const cmd = path.join(appdata, 'npm', 'codex.cmd');
  if (existsSync(cmd)) return { file: cmd, viaShell: true };
  return { file: 'codex', viaShell: true };
}

// 这台机器装没装 Codex CLI（agent 开关的「能跑」判据）。不 spawn；解析出绝对路径就看文件在不在，
// 裸名（靠 PATH）就去 PATH 里找。不缓存——装上之后下一次探测就看得到。
export function codexInstalled() {
  const { file } = locateCodex();
  return path.isAbsolute(file) ? existsSync(file) : !!whichSync(file);
}

// CommandLineToArgvW quoting for the win32 .cmd fallback.
function winQuote(value) {
  const s = String(value);
  if (s === '') return '""';
  if (!/[ \t"&|<>^()%!]/.test(s)) return s;
  let quoted = '"';
  let slashes = 0;
  for (const ch of s) {
    if (ch === '\\') { slashes++; continue; }
    if (ch === '"') {
      quoted += '\\'.repeat(slashes * 2 + 1) + '"';
      slashes = 0;
      continue;
    }
    if (slashes) {
      quoted += '\\'.repeat(slashes);
      slashes = 0;
    }
    quoted += ch;
  }
  return quoted + '\\'.repeat(slashes * 2) + '"';
}

// 普通的 codex 程序要 `codex app-server` 起；下载版的独立 app-server 不要子命令（locateCodex 给的 appServerArgs）
const APP_SERVER_SUBCOMMAND = ['app-server'];

/** 换个地方起它时用（成员沙箱）：程序的绝对路径与参数；找不到回 null。 */
export function appServerCommand() {
  const { file, appServerArgs } = resolveCodex();
  const bin = path.isAbsolute(file) ? file : whichSync(file);
  return bin ? { file: bin, args: appServerArgs || APP_SERVER_SUBCOMMAND } : null;
}

/** 起 app-server 进程（stdio JSON-RPC）。 */
export function spawnAppServer(opts) {
  const { appServerArgs } = resolveCodex();
  return spawnCodex(appServerArgs || APP_SERVER_SUBCOMMAND, opts);
}

export function spawnCodex(args, opts) {
  const { file, viaShell } = resolveCodex();
  if (!viaShell) return spawn(file, args, { ...opts, shell: false });
  const line = [winQuote(file), ...args.map(winQuote)].join(' ');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
    ...opts,
    shell: false,
    windowsVerbatimArguments: true,
  });
}
