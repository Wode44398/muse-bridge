// 起 / 停一台演出实例。数据全部落在 <副本>/data/ 下（数据根、工作空间、成员根、家目录与 ~/.claude、临时目录），
// 环境变量从当前进程继承时先把 bridge 与各家 agent 相关的全部剥掉，再按演出需要重新设，免得录制机上的
// 正式配置（号池令牌、代理、CODEX_HOME……）漏进演出实例。

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { STAGE_MARKER } from '../../../src/stage/isolation.mjs';
import { pickPort, listeningPids, alive, commandLine, killTree } from './proc.mjs';

const STRIP = /^(BRIDGE_|CLAUDE_|ANTHROPIC_|CODEX_|AGY_|DIMENSIO_|HARNESS_|OPENAI_|GEMINI_|GOOGLE_|VERTEX_|VAULT_PATH$|HTTPS?_PROXY$|ALL_PROXY$|NO_PROXY$|NODE_OPTIONS$|NODE_USE_ENV_PROXY$|npm_)/i;

export const stateFile = (dir) => path.join(dir, 'stage.json');
export const readState = (dir) => { try { return JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')); } catch { return null; } };

/** 新建（或清空重建）演出数据目录。只删带标记文件的目录，别的一律不碰。 */
export function freshData(dataDir, { keep = false } = {}) {
  if (fs.existsSync(dataDir) && !keep) {
    if (!fs.existsSync(path.join(dataDir, STAGE_MARKER))) throw new Error(`${dataDir} 已存在但没有 ${STAGE_MARKER}，不是演出数据目录，不删`);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const d = {
    root: path.join(dataDir, 'root'), vault: path.join(dataDir, 'vault'), users: path.join(dataDir, 'users'),
    home: path.join(dataDir, 'home'), tmp: path.join(dataDir, 'tmp'),
  };
  d.claude = path.join(d.home, '.claude');
  d.appData = path.join(d.home, 'AppData', 'Roaming');
  d.localAppData = path.join(d.home, 'AppData', 'Local');
  for (const p of Object.values(d)) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(dataDir, STAGE_MARKER), 'bridge 演出数据目录：stage up 每次启动会清空重建\n');
  // 预先写好配置：关掉出站代理自动探测（演员是假的，不该依赖、也不该去探本机代理端口）；令牌照常随机（免鉴权实例用不上）
  const cfg = path.join(d.root, 'config.json');
  if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, JSON.stringify({ token: randomBytes(24).toString('base64url'), model: '', outboundProxy: 'off' }, null, 2));
  return d;
}

export function stageEnv({ dataDir, d, port, sha, ttlMin }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v;
  Object.assign(env, {
    BRIDGE_STAGE: '1', BRIDGE_STAGE_ROOT: dataDir, BRIDGE_STAGE_REV: sha, BRIDGE_STAGE_TTL_MS: String(ttlMin * 60_000),
    BRIDGE_NO_AUTH: '1', PORT: String(port),
    BRIDGE_DATA_ROOT: d.root, VAULT_PATH: d.vault, BRIDGE_USERS_ROOT: d.users, CLAUDE_CONFIG_DIR: d.claude,
    HOME: d.home, USERPROFILE: d.home, TEMP: d.tmp, TMP: d.tmp, TMPDIR: d.tmp, APPDATA: d.appData, LOCALAPPDATA: d.localAppData,
    // 第一期只演 Claude 分页：其余 agent 的扩展不加载（它们各自的家目录、二进制、号池还没隔离）
    BRIDGE_MODULES_SKIP: 'all',
    // 关掉启动时的出站：公开模型目录、桌面客户端更新清单、Chrome 引擎、CLI 遥测；演出不该依赖外网，也不该向外报东西
    BRIDGE_PUBLIC_CATALOG: '0', BRIDGE_CLIENT_UPDATE_FEED: '', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1',
    BRIDGE_HEAP_SNAPSHOT: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
  return env;
}

const getOk = (url, ms = 1500) => new Promise((resolve) => {
  const req = http.get(url, { timeout: ms }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});

export async function startInstance({ dir, sha, port: wantPort, keepData = false, ttlMin = 720, log = console.log }) {
  const prev = readState(dir);
  if (prev && alive(prev.pid)) throw new Error(`这个副本已有一台演出实例在跑（PID ${prev.pid}，${prev.url}），先 stage down`);
  const port = pickPort(wantPort);
  const dataDir = path.join(dir, 'data');
  const d = freshData(dataDir, { keep: keepData });
  const env = stageEnv({ dataDir, d, port, sha, ttlMin });
  const logDir = path.join(dir, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'server.log');
  const out = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, [path.join(dir, 'src', 'stage', 'boot.mjs')], {
    cwd: dir, env, detached: true, windowsHide: true, stdio: ['ignore', out, out],
  });
  fs.closeSync(out);
  const pid = child.pid;
  let exited = null;
  child.on('exit', (code) => { exited = code; });
  child.unref();

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (exited !== null) throw new Error(`演出实例启动失败（退出码 ${exited}），日志：${logFile}\n${tail(logFile)}`);
    if (await getOk(url + '/healthz')) break;
    if (Date.now() > deadline) { killTree(pid); throw new Error(`两分钟内没起来，已停掉 PID ${pid}。日志：${logFile}`); }
    await new Promise((r) => setTimeout(r, 400));
  }
  // 端口确实是自己这台在听（不是别人家的服务恰好占着同一个口）
  const owners = listeningPids(port);
  if (!owners.has(pid)) { killTree(pid); throw new Error(`端口 ${port} 的监听者是 ${[...owners].join(',') || '无'}，不是刚起的 PID ${pid}；已停掉它`); }
  const state = { pid, port, url, sha, dir, dataDir, log: logFile, startedAt: new Date().toISOString(), ttlMin };
  fs.writeFileSync(stateFile(dir), JSON.stringify(state, null, 2));
  return state;
}

export async function stopInstance(dir) {
  const st = readState(dir);
  if (!st) return { stopped: false, reason: '没有 stage.json（这个副本没在演出）' };
  if (!alive(st.pid)) { fs.rmSync(stateFile(dir), { force: true }); return { stopped: false, reason: `PID ${st.pid} 已经不在了`, pid: st.pid }; }
  // PID 会被系统复用：命令行里得是这个副本的 boot.mjs 才停
  const cmd = commandLine(st.pid);
  const boot = path.join(dir, 'src', 'stage', 'boot.mjs');
  if (cmd && !cmd.toLowerCase().includes(boot.toLowerCase())) {
    fs.rmSync(stateFile(dir), { force: true });
    return { stopped: false, reason: `PID ${st.pid} 现在是别的进程（${cmd.slice(0, 120)}），不动它`, pid: st.pid };
  }
  killTree(st.pid);
  for (let i = 0; i < 25 && alive(st.pid); i++) await new Promise((r) => setTimeout(r, 200));
  if (alive(st.pid)) return { stopped: false, reason: `PID ${st.pid} 停不掉`, pid: st.pid };
  fs.rmSync(stateFile(dir), { force: true });
  return { stopped: true, pid: st.pid };
}

function tail(file, n = 20) {
  try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(-n).join('\n'); } catch { return ''; }
}
