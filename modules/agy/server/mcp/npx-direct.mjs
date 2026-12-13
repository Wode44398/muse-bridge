// 扩展中心里用 npx 起的 stdio 连接器（最常见的写法：cmd /c npx -y <包>），换成直接用 node 跑 npx 缓存里已装好的入口。
//
// 为什么：--process-per-session 下 agy 每开一个会话（新建、续聊挂载）就现起一个 worker，并要等所有 MCP 都答完 initialize
// 才建会话。npx 每次都先去 npm 仓库核一遍版本再起，context7 实测冷起 1.6 秒，占了新会话开销的四成；直接 node 跑约 0.3 秒。
// 认不出的写法（带 -p / --package、本地路径、git 地址、多包）、缓存里还没装、入口不是 JS，一律原样交还，行为不变。
//
// 版本不老化：每个包在本进程里第一次被换掉后、此后每 24 小时，在后台按原命令跑一次（stdin 立即关闭），
// npx 该装就装、该升级就升级，跑完收尸；下次挂载就用上新装的那份。

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, openSync, readSync, closeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killProcessTree } from '../acp/binary.mjs';

const NPX_RE = /^npx(?:\.cmd|\.exe)?$/i;
const CMD_RE = /^cmd(?:\.exe)?$/i;
// 不改变「装哪个包、跑哪个入口」的开关；别的开关（-p、--package、-c、--call……）一律不认
const SAFE_FLAGS = new Set(['-y', '--yes', '-q', '--quiet', '--silent', '--prefer-offline']);
// npm 仓库里的包名，可带版本 / 标签；路径、URL、git、别名之类不认
const SPEC_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[\w.^~<>=|* -]+)?$/i;

const RESOLVE_TTL_MS = 10 * 60_000;
const REFRESH_EVERY_MS = 24 * 3600_000;
const REFRESH_DELAY_MS = 60_000;
const REFRESH_TIMEOUT_MS = 120_000;

const resolved = new Map();    // spec → { bin, at } | { bin: '', at }
const refreshedAt = new Map(); // spec → 上次后台刷新的时刻
const refreshing = new Set();

/** { spec, rest } | null：command / args 是不是 `npx [安全开关] <包> [参数…]`（可套一层 cmd /c） */
export function parseNpxLaunch(command, args = []) {
  const base = path.basename(String(command || ''));
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  let a;
  if (NPX_RE.test(base)) a = list;
  else if (CMD_RE.test(base) && /^\/c$/i.test(list[0] || '') && NPX_RE.test(list[1] || '')) a = list.slice(2);
  else return null;
  let i = 0;
  while (i < a.length && a[i].startsWith('-')) {
    if (!SAFE_FLAGS.has(a[i])) return null;
    i += 1;
  }
  const spec = a[i];
  if (!spec || !SPEC_RE.test(spec)) return null;
  return { spec, rest: a.slice(i + 1) };
}

/** 包名（去掉版本 / 标签） */
export function packageNameOf(spec) {
  const s = String(spec || '');
  const at = s.indexOf('@', s.startsWith('@') ? 1 : 0);
  return at > 0 ? s.slice(0, at) : s;
}

export function npmCacheDir(env = process.env) {
  if (env.npm_config_cache) return env.npm_config_cache;
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'npm-cache');
  }
  return path.join(os.homedir(), '.npm');
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function pickBin(pkgJson, name) {
  const bin = pkgJson?.bin;
  if (typeof bin === 'string') return bin;
  if (!bin || typeof bin !== 'object') return '';
  const keys = Object.keys(bin);
  if (keys.length === 1) return bin[keys[0]];
  const short = name.includes('/') ? name.split('/').pop() : name;
  return typeof bin[short] === 'string' ? bin[short] : '';
}

// 入口得是 node 能直接跑的：.js / .mjs / .cjs，或首行 shebang 里写着 node
function runnableByNode(file) {
  if (/\.(?:c|m)?js$/i.test(file)) return true;
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(128);
    const n = readSync(fd, buf, 0, 128, 0);
    const head = buf.subarray(0, n).toString('utf8');
    return head.startsWith('#!') && /\bnode\b/.test(head.split('\n')[0]);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
  }
}

/** npx 缓存里这个 spec 已装好的入口文件绝对路径；没有回 '' */
export function findNpxCachedBin(spec, { cacheDir = npmCacheDir() } = {}) {
  const root = path.join(cacheDir, '_npx');
  let dirs;
  try { dirs = readdirSync(root, { withFileTypes: true }); } catch { return ''; }
  const name = packageNameOf(spec);
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    // npx 按「命令行里写的那组包」建目录，并把原样的写法记在 _npx.packages 里：只认一模一样的那一份
    const pkgs = readJson(path.join(dir, 'package.json'))?._npx?.packages;
    if (!Array.isArray(pkgs) || pkgs.length !== 1 || pkgs[0] !== spec) continue;
    const pkgDir = path.join(dir, 'node_modules', ...name.split('/'));
    const rel = pickBin(readJson(path.join(pkgDir, 'package.json')), name);
    if (!rel) continue;
    const bin = path.resolve(pkgDir, rel);
    if (existsSync(bin) && runnableByNode(bin)) return bin;
  }
  return '';
}

function cachedBin(spec, now) {
  const hit = resolved.get(spec);
  if (hit && now - hit.at < RESOLVE_TTL_MS && (!hit.bin || existsSync(hit.bin))) return hit.bin;
  const bin = findNpxCachedBin(spec);
  resolved.set(spec, { bin, at: now });
  return bin;
}

function scheduleRefresh(spec, server, now) {
  if (refreshing.has(spec)) return;
  const last = refreshedAt.get(spec);
  if (last !== undefined && now - last < REFRESH_EVERY_MS) return;
  refreshedAt.set(spec, now);
  refreshing.add(spec);
  const timer = setTimeout(() => runRefresh(spec, server), REFRESH_DELAY_MS);
  timer.unref?.();
}

function runRefresh(spec, server) {
  let proc;
  let killer = null;
  const done = () => {
    clearTimeout(killer);
    killProcessTree(proc);
    refreshing.delete(spec);
    resolved.delete(spec);
  };
  try {
    const env = { ...process.env };
    for (const e of Array.isArray(server.env) ? server.env : []) if (e?.name) env[e.name] = String(e.value ?? '');
    proc = spawn(server.command, server.args || [], { stdio: 'ignore', windowsHide: true, env });
  } catch {
    refreshing.delete(spec);
    return;
  }
  killer = setTimeout(done, REFRESH_TIMEOUT_MS);
  killer.unref?.();
  proc.once('exit', done);
  proc.once('error', done);
}

/**
 * ACP 的 mcpServers 一项（{ name, command, args, env:[{name,value}] }）→ 能直连就换成 node 直跑的同一项，否则原样返回。
 * opts.refresh=false 关掉后台刷新（测试用）。
 */
export function directNpxServer(server, { refresh = true, now = Date.now() } = {}) {
  if (!server || typeof server !== 'object' || !server.command) return server;
  const parsed = parseNpxLaunch(server.command, server.args);
  if (!parsed) return server;
  const bin = cachedBin(parsed.spec, now);
  if (!bin) return server;
  if (refresh) scheduleRefresh(parsed.spec, server, now);
  return { ...server, command: process.execPath, args: [bin, ...parsed.rest] };
}

export function _resetNpxDirectForTest() {
  resolved.clear();
  refreshedAt.clear();
  refreshing.clear();
}
