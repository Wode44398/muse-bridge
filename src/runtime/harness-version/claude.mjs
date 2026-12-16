// 设置 › Claude › 运行组件：bridge 驱动 Claude 用的 Agent SDK（npm 包 @anthropic-ai/claude-agent-sdk）与它内置的 Claude Code。
//
// 两者必须同版本（sdk.mjs 的协议跟着 CLI 走），所以更新是把 npm 包整个换掉，而且只能在服务停着时换：Windows 上跑着的
// claude.exe 被锁着，SDK 的 JS 也只在启动时载入。做法：
//   1. 先把新版两个包取到临时目录（npm pack，顺带进了 npm 缓存，停服后装就不用再下）、跑静态契约检查
//      （scripts/sdk-contract.mjs --root）：bridge 依赖的选项 / 帧 / 文案锚点少了就不装，把缺的列出来；
//   2. 交给空闲重启脚本（scripts/idle-restart.ps1 -SdkVersion）：所有 agent 都没有在跑的轮时停服 → npm install → 再跑一遍契约检查
//      → 不过就用备份的 package.json / lock 装回原版本 → 启动。进度和结果写在程序根 harness-update/claude.json，新进程读它报给界面。
// 只有维护者主机那种部署（Windows、git 源码、admin.ps1 起服务、端口 8787）能这样换；安装包 / Docker / 守护进程托管的部署里
// SDK 版本跟着 bridge 发版走，这里只看不装。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PORT, config } from '../../config/index.mjs';
import { PROGRAM_ROOT } from '../paths.mjs';
import { claudeCliStatus, sdkInfo } from '../claude-cli.mjs';
import { serverUpdateForm } from '../server-update.mjs';
import { cmpVersion, isVersion, liveTotal, readResult, tail } from './common.mjs';

const PKG = '@anthropic-ai/claude-agent-sdk';
const BIN_PKG = `${PKG}-${process.platform}-${process.arch}`;
const DEFAULT_REGISTRIES = ['https://registry.npmjs.org', 'https://registry.npmmirror.com'];
const RESULT_FILE = path.join(PROGRAM_ROOT, 'harness-update', 'claude.json');
const QUERY_TIMEOUT = 15_000;

let lastCheck = null;   // { at, sdk, cli, behind, error }
let staging = null;     // { version, at, step } 取包 + 契约检查进行中
let stageFail = null;   // { version, at, message, missing[] } 最近一次没过契约检查 / 取不到包

const registries = () => {
  const c = config.claudeCliRegistry;
  const custom = [...String(process.env.BRIDGE_CLAUDE_CLI_REGISTRY || '').split(','), ...(Array.isArray(c) ? c : [c])]
    .map((s) => String(s || '').trim().replace(/\/+$/, '')).filter((s) => /^https?:\/\//.test(s));
  return [...new Set([...custom, ...DEFAULT_REGISTRIES])];
};

async function getJson(url, headers = {}) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'claude-bridge', ...headers }, signal: AbortSignal.timeout(QUERY_TIMEOUT) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// 官方最新版：latest 标签那一版的清单（带 claudeCodeVersion），再数一数本机这版之后发了几版（拿不到就不数）。
async function queryLatest(current) {
  let lastErr = null;
  for (const reg of registries()) {
    try {
      const m = await getJson(`${reg}/${PKG}/latest`);
      const sdk = String(m?.version || '');
      if (!isVersion(sdk)) throw new Error('版本号格式无效');
      const cli = String(m?.claudeCodeVersion || '');
      let behind = null;
      if (isVersion(current)) {
        try {
          const doc = await getJson(`${reg}/${PKG}`, { accept: 'application/vnd.npm.install-v1+json' });
          behind = Object.keys(doc?.versions || {}).filter((v) => isVersion(v) && cmpVersion(v, current) > 0 && cmpVersion(v, sdk) <= 0).length;
        } catch {}
      }
      return { sdk, cli: isVersion(cli) ? cli : '', behind };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`无法获取 Agent SDK 的最新版本：${lastErr?.message || '没有可用的 npm 源'}`);
}

// 能不能在这里换：维护者主机那种部署才行（见文件头）。能 → null；不能 → 原因。
export function claudeUpdateBlocked() {
  if (process.platform !== 'win32') return 'other';
  if (serverUpdateForm() !== 'manual') return 'release';
  if (Number(PORT) !== 8787) return 'instance';
  for (const f of ['admin.ps1', path.join('scripts', 'idle-restart.ps1'), '.git']) if (!existsSync(path.join(PROGRAM_ROOT, f))) return 'release';
  const sdk = sdkInfo();
  const nm = path.join(PROGRAM_ROOT, 'node_modules') + path.sep;
  if (!sdk || !path.resolve(sdk.dir).toLowerCase().startsWith(nm.toLowerCase())) return 'release';
  return null;
}

const HOW = {
  release: 'Claude 运行组件随 Bridge 一同更新',
  instance: '当前为测试实例，仅正式服务可执行更新',
  other: 'Claude 运行组件随 Bridge 一同更新',
};

function run(cmd, args, { cwd, timeoutMs = 10 * 60_000, shell = false } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let p;
    try { p = spawn(cmd, args, { cwd, shell, windowsHide: true }); } catch (e) { resolve({ code: -1, out: String(e?.message || e) }); return; }
    const timer = setTimeout(() => { try { p.kill(); } catch {} }, timeoutMs);
    const take = (d) => { if (out.length < 200_000) out += String(d); };
    p.stdout?.on('data', take);
    p.stderr?.on('data', take);
    p.on('error', (e) => { out += String(e?.message || e); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
  });
}

const sysTar = () => (process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

// 第 1 步：取包、解到临时目录、跑静态契约检查。过了 → 交给空闲重启脚本；没过 → stageFail。
async function stageAndSchedule(version, from) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-sdk-'));
  try {
    staging.step = 'download';
    const pack = await run('npm', ['pack', `${PKG}@${version}`, `${BIN_PKG}@${version}`, '--pack-destination', '.', '--silent'], { cwd: tmp, shell: true, timeoutMs: 15 * 60_000 });
    const tgz = (name) => path.join(tmp, `${name.replace('@', '').replace('/', '-')}-${version}.tgz`);
    if (pack.code !== 0 || !existsSync(tgz(PKG)) || !existsSync(tgz(BIN_PKG))) throw Object.assign(new Error(`下载 Agent SDK ${version} 失败：${tail(pack.out)}`), { step: 'download' });
    staging.step = 'contract';
    for (const name of [PKG, BIN_PKG]) {
      const dir = path.join(tmp, 'root', 'node_modules', ...name.split('/'));
      mkdirSync(dir, { recursive: true });
      const x = await run(sysTar(), ['-xzf', tgz(name), '--strip-components=1', '-C', dir], { timeoutMs: 5 * 60_000 });
      if (x.code !== 0) throw Object.assign(new Error(`解包失败：${tail(x.out)}`), { step: 'download' });
    }
    const chk = await run(process.execPath, [path.join(PROGRAM_ROOT, 'scripts', 'sdk-contract.mjs'), '--root', path.join(tmp, 'root'), '--json'], { timeoutMs: 3 * 60_000 });
    const last = chk.out.trim().split(/\r?\n/).pop() || '';
    let rep = null;
    try { rep = JSON.parse(last); } catch {}
    if (chk.code !== 0 || !rep) {
      const missing = (rep?.rows || []).filter((r) => r.level !== 'warn').map((r) => String(r.item));
      throw Object.assign(new Error(missing.length ? '新版本缺少 Bridge 依赖的接口' : `兼容性校验未完成：${tail(chk.out)}`), { step: 'contract', missing });
    }
    staging.step = 'schedule';
    const tag = 'sdk' + version.replace(/\D/g, '');
    writeResult({ phase: 'waiting', version, from, task: 'BridgeRestart' + tag, at: Date.now(), message: '' });
    const sch = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(PROGRAM_ROOT, 'scripts', 'idle-restart.ps1'),
      '-Schedule', '-Tag', tag, '-SdkVersion', version, '-Root', PROGRAM_ROOT], { timeoutMs: 60_000 });
    if (sch.code !== 0 || !/scheduled/i.test(sch.out)) {
      writeResult({ phase: 'failed', version, from, at: Date.now(), message: `安排空闲时安装失败：${tail(sch.out)}`, step: 'schedule' });
      return;
    }
    console.log(`[harness] Claude Agent SDK ${version} 过了契约检查，排进空闲安装（${tag}）`);
  } catch (e) {
    stageFail = { version, at: Date.now(), message: String(e?.message || e), step: e?.step || '', missing: e?.missing || [] };
    console.warn(`[harness] Claude Agent SDK ${version} 没装：${stageFail.message}`);
  } finally {
    staging = null;
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

function writeResult(obj) {
  try { mkdirSync(path.dirname(RESULT_FILE), { recursive: true }); writeFileSync(RESULT_FILE, JSON.stringify(obj)); } catch {}
}

// 当前的安装任务：取包 / 契约检查（本进程内）> 结果文件（空闲安装脚本写的，跨重启）> 上一次没过检查。
// 结束了的（装好 / 失败 / 撤回）只报一天；装好的那版已经不是现在这版（之后又换过）就不报。
const RECENT_MS = 24 * 3600_000;
function jobOf(sdkVersion) {
  if (staging) return { phase: 'installing', step: staging.step, version: staging.version, at: staging.at };
  const r = readResult(RESULT_FILE);
  if (r && (r.phase === 'waiting' || r.phase === 'installing')) return { ...r, live: r.phase === 'waiting' ? liveTotal() : 0 };
  const fresh = (x) => x && Date.now() - (Number(x.at) || 0) < RECENT_MS;
  if (fresh(stageFail) && (!r || stageFail.at > r.at)) return { phase: 'failed', ...stageFail };
  if (!fresh(r)) return null;
  if (r.phase === 'done' && r.version !== sdkVersion) return null;
  return r;
}

export const claudeHarness = {
  name: 'Claude Code',
  async status() {
    const sdk = sdkInfo();
    const cli = claudeCliStatus();
    const blocked = claudeUpdateBlocked();
    const current = String(cli?.version || sdk?.cliVersion || '').replace(/\s.*$/, '') || null;
    return {
      current,
      parts: sdk ? [{ label: 'Agent SDK', version: sdk.version }] : [],
      latest: lastCheck?.cli || lastCheck?.sdk || null,
      latestParts: lastCheck?.sdk ? [{ label: 'Agent SDK', version: lastCheck.sdk }] : [],
      newer: !!(lastCheck?.sdk && sdk && cmpVersion(lastCheck.sdk, sdk.version) > 0),
      behind: lastCheck?.behind ?? null,
      checkedAt: lastCheck?.at || null,
      checkError: lastCheck?.error || null,
      source: 'bridge',
      path: cli?.path || null,
      update: blocked ? { can: false, how: HOW[blocked] || HOW.release } : { can: true, restart: true },
      job: jobOf(sdk?.version),
    };
  },
  async check() {
    const sdk = sdkInfo();
    try {
      const r = await queryLatest(sdk?.version);
      lastCheck = { at: Date.now(), sdk: r.sdk, cli: r.cli, behind: r.behind, error: null };
    } catch (e) {
      lastCheck = { ...(lastCheck || {}), at: Date.now(), error: String(e?.message || e) };
    }
  },
  async update() {
    const blocked = claudeUpdateBlocked();
    if (blocked) return { error: HOW[blocked] || HOW.release, status: 400 };
    const sdk = sdkInfo();
    if (staging) return { ok: true };
    const r = readResult(RESULT_FILE);
    if (r && (r.phase === 'waiting' || r.phase === 'installing')) return { ok: true };
    if (!lastCheck?.sdk || !sdk) await this.check();
    const version = lastCheck?.sdk;
    if (!version) return { error: lastCheck?.error || '无法获取最新版本', status: 502 };
    if (cmpVersion(version, sdk.version) <= 0) return { error: '已是最新版本', status: 409 };
    staging = { version, at: Date.now(), step: 'download' };
    stageFail = null;
    void stageAndSchedule(version, sdk.version);
    return { ok: true };
  },
  // 还在等空闲时可以撤回：停掉并删掉那条计划任务
  async cancel() {
    const r = readResult(RESULT_FILE);
    if (!r || r.phase !== 'waiting' || !/^BridgeRestartsdk\d+$/.test(String(r.task || ''))) return { error: '暂无待安装的更新', status: 409 };
    await run('schtasks', ['/end', '/tn', r.task], { timeoutMs: 20_000 });
    await run('schtasks', ['/delete', '/tn', r.task, '/f'], { timeoutMs: 20_000 });
    writeResult({ ...r, phase: 'cancelled', at: Date.now() });
    return { ok: true };
  },
};

export const _claudeHarnessForTest = {
  set lastCheck(v) { lastCheck = v; },
  get resultFile() { return RESULT_FILE; },
  queryLatest,
};
