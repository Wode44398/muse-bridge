// 连接器 · 服务器上的命令（完全访问）：run_command 跑一条，command_status 看后台任务 / 停掉它。
// 单次工具调用经隧道最长约 4 分钟（claude.ai 那头的上限），所以前台最多等 timeout_sec（默认 60、上限 170）：到点还没完就转成
// 后台任务，回任务号和已有输出，之后用 command_status 接着看——命令本身不会因为到点被杀。
// 停进程的闸（runtime/kill-guard.mjs，同 bridge 里 Claude 的 Bash）：按端口、按 node / python 这类共用进程名停的写法拒掉，
// 字面 PID 是 bridge 自己的也拒。服务进程环境里的凭据（Claude 令牌、bridge 主令牌、主机密钥）不带进命令。

import path from 'node:path';
import os from 'node:os';
import { existsSync, promises as fsp } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { killGuardCheck } from '../../../runtime/kill-guard.mjs';
import { text, fail } from '../common.mjs';

const WIN = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60;
const MAX_TIMEOUT = 170;
const OUT_KEEP = 1024 * 1024;          // 每个任务留最近 1 MB 输出
const FINISHED_KEEP_MS = 60 * 60 * 1000;
const MAX_RUNNING = 20;
const SECRET_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'BRIDGE_TOKEN', 'BRIDGE_HOST_SECRET', 'BRIDGE_INSTANCE_SECRET'];

const jobs = new Map();   // id → job

function gitBash() {
  const cands = [process.env.BRIDGE_GIT_BASH, 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe'].filter(Boolean);
  return cands.find((p) => existsSync(p)) || 'bash';
}

/** 选哪个 shell、怎么把命令交给它（PowerShell 走 -EncodedCommand，引号不用转义；输出统一成 UTF-8）。 */
export function shellInvocation(shell, command) {
  const sh = shell || (WIN ? 'powershell' : 'bash');
  if (sh === 'powershell') {
    const script = "$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;\n" + command;
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    return { file: WIN ? 'powershell.exe' : 'pwsh', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], shell: 'powershell' };
  }
  if (sh === 'cmd') {
    if (!WIN) throw new Error('这台服务器不是 Windows，没有 cmd');
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', 'chcp 65001>nul & ' + command], shell: 'cmd', verbatim: true };
  }
  return { file: WIN ? gitBash() : '/bin/bash', args: ['-c', command], shell: 'bash' };
}

function cleanEnv() {
  const env = { ...process.env };
  for (const k of SECRET_ENV) delete env[k];
  env.PYTHONIOENCODING = env.PYTHONIOENCODING || 'utf-8';
  return env;
}

function sweep(now = Date.now()) {
  for (const [id, j] of jobs) if (j.endedAt && now - j.endedAt > FINISHED_KEEP_MS) jobs.delete(id);
}

function push(j, chunk) {
  j.out += chunk;
  j.total += chunk.length;
  if (j.out.length > OUT_KEEP) { j.dropped += j.out.length - OUT_KEEP; j.out = j.out.slice(-OUT_KEEP); }
  for (const w of j.watchers) { try { w(); } catch {} }
}

function startJob(conn, { command, shell, cwd }) {
  const inv = shellInvocation(shell, command);
  const id = randomBytes(4).toString('hex');
  const child = spawn(inv.file, inv.args, { cwd, env: cleanEnv(), windowsHide: true, ...(inv.verbatim ? { windowsVerbatimArguments: true } : {}) });
  const j = {
    id, owner: conn.owner, grant: conn.grant?.id || '', command, shell: inv.shell, cwd, pid: child.pid, child,
    startedAt: Date.now(), endedAt: 0, exitCode: null, out: '', total: 0, dropped: 0, readAt: 0, watchers: new Set(), error: '',
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => push(j, d));
  child.stderr.on('data', (d) => push(j, d));
  child.on('error', (e) => { j.error = String(e?.message || e); if (!j.endedAt) { j.endedAt = Date.now(); j.exitCode = -1; } for (const w of j.watchers) { try { w(); } catch {} } });
  child.on('close', (code, sig) => { j.endedAt = Date.now(); j.exitCode = code == null ? (sig ? 'signal:' + sig : -1) : code; for (const w of j.watchers) { try { w(); } catch {} } });
  jobs.set(id, j);
  return j;
}

// 等到结束或到点（被取消也返回）
function waitJob(j, ms, signal) {
  if (j.endedAt) return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const done = () => { clearTimeout(timer); j.watchers.delete(check); signal?.removeEventListener?.('abort', done); resolve(); };
    const check = () => { if (j.endedAt) done(); };
    j.watchers.add(check);
    timer = setTimeout(done, ms);
    signal?.addEventListener?.('abort', done, { once: true });
  });
}

function statusText(j, { since = null } = {}) {
  const from = since == null ? 0 : Math.max(0, since - j.dropped);
  const chunk = j.out.slice(from);
  const head = j.endedAt
    ? `[任务 ${j.id}] 已结束，退出码 ${j.exitCode}${j.error ? '（' + j.error + '）' : ''}，用时 ${((j.endedAt - j.startedAt) / 1000).toFixed(1)} 秒`
    : `[任务 ${j.id}] 还在跑（${((Date.now() - j.startedAt) / 1000).toFixed(0)} 秒，PID ${j.pid}）。用 command_status(job:"${j.id}") 接着看，stop:true 停掉`;
  const cut = since == null && j.dropped ? `（前面 ${j.dropped} 字输出已丢弃，只留最近的）\n` : '';
  return `${head}\n${cut}${chunk || '（没有输出）'}`;
}

async function runCommandTool(conn, a, extra) {
  sweep();
  const command = String(a.command || '');
  if (!command.trim()) return fail('缺少 command');
  const shell = ['powershell', 'bash', 'cmd'].includes(a.shell) ? a.shell : (WIN ? 'powershell' : 'bash');
  let cwd = conn.ctx.cwd || os.homedir();
  if (a.cwd) {
    cwd = path.resolve(conn.ctx.cwd || os.homedir(), String(a.cwd));
    try { if (!(await fsp.stat(cwd)).isDirectory()) return fail('cwd 不是文件夹：' + cwd); } catch { return fail('没有这个文件夹：' + cwd); }
  }
  try {
    const v = await killGuardCheck(command, { shell: shell === 'powershell' ? 'powershell' : 'bash', protectedPids: [process.pid], signal: extra?.signal });
    if (v) return fail(v.reason);
  } catch {}
  const running = [...jobs.values()].filter((j) => !j.endedAt && j.owner === conn.owner).length;
  if (running >= MAX_RUNNING) return fail(`已经有 ${running} 个命令在后台跑：先用 command_status 看完 / 停掉一些`);
  let j;
  try { j = startJob(conn, { command, shell, cwd }); } catch (e) { return fail('起不来：' + (e?.message || e)); }
  if (a.background === true) return text(`已在后台开始（任务 ${j.id}，PID ${j.pid}，${shell}，目录 ${cwd}）。用 command_status(job:"${j.id}") 看输出`);
  const timeout = Math.min(Math.max(1, Number(a.timeout_sec) || DEFAULT_TIMEOUT), MAX_TIMEOUT);
  await waitJob(j, timeout * 1000, extra?.signal);
  j.readAt = j.total;
  if (j.endedAt) {
    const body = j.out || '（没有输出）';
    const cut = j.dropped ? `（输出太长，前面 ${j.dropped} 字已丢弃）\n` : '';
    const r = { content: [{ type: 'text', text: `退出码 ${j.exitCode}${j.error ? '（' + j.error + '）' : ''}\n${cut}${body}` }] };
    if (j.exitCode !== 0) r.isError = true;
    return r;
  }
  return text(`${timeout} 秒内没跑完，已转到后台继续（没有停掉它）。\n${statusText(j)}`);
}

function killTree(j) {
  return new Promise((resolve) => {
    // 只停自己起的、还活着的这个 PID：已经退出的不再按 PID 停（PID 可能被别的进程复用）
    if (j.endedAt || j.child.exitCode !== null || j.child.signalCode !== null) { resolve(false); return; }
    if (WIN) execFile('taskkill', ['/PID', String(j.pid), '/T', '/F'], { windowsHide: true }, () => resolve(true));
    else { try { process.kill(-j.pid, 'SIGTERM'); } catch { try { j.child.kill('SIGTERM'); } catch {} } resolve(true); }
  });
}

async function commandStatusTool(conn, a, extra) {
  sweep();
  if (!a.job) {
    const mine = [...jobs.values()].filter((j) => j.owner === conn.owner).sort((x, y) => y.startedAt - x.startedAt).slice(0, 30);
    if (!mine.length) return text('没有后台任务');
    return text(mine.map((j) => `${j.id}  ${j.endedAt ? '已结束(' + j.exitCode + ')' : '运行中'}  ${new Date(j.startedAt).toLocaleTimeString()}  ${j.command.replace(/\s+/g, ' ').slice(0, 120)}`).join('\n'));
  }
  const j = jobs.get(String(a.job));
  if (!j || j.owner !== conn.owner) return fail('没有这个任务：' + a.job);
  if (a.stop === true) {
    const killed = await killTree(j);
    await waitJob(j, 5000, extra?.signal);
    return text((killed ? '已停止。' : '任务已经结束，不用停。') + '\n' + statusText(j));
  }
  const wait = Math.min(Math.max(0, Number(a.wait_sec) || 0), MAX_TIMEOUT);
  if (wait && !j.endedAt) await waitJob(j, wait * 1000, extra?.signal);
  const since = a.all === true ? null : j.readAt;
  j.readAt = j.total;
  return text(statusText(j, { since }));
}

const P = (o) => ({ type: 'object', properties: o.properties, ...(o.required ? { required: o.required } : {}), additionalProperties: false });

export function shellTools() {
  return [
    {
      name: 'run_command', group: 'shell', scope: 'full', title: '跑命令',
      description: `在 bridge 所在这台电脑（服务器，${WIN ? 'Windows' : process.platform}）上跑一条命令。shell：${WIN ? 'powershell（默认，Windows PowerShell 5.1）、bash（Git Bash）、cmd' : 'bash（默认）、powershell（需装 pwsh）'}。` +
        `默认在工作空间根执行（cwd 可改）。前台最多等 timeout_sec 秒（默认 ${DEFAULT_TIMEOUT}，上限 ${MAX_TIMEOUT}）：没跑完就转后台继续、回任务号，之后用 command_status 看；起服务、长构建直接 background:true。` +
        '退出码非 0 时结果标为出错。按端口或按 node / python 这类共用进程名停进程的写法会被拒（会连带别的项目的服务）：用字面 PID 停自己起的。用户别的电脑上跑命令用 device_shell。看仓库（git status / log / diff、gh issue list……）用 git / gh 工具，只读的免批；要来回交互的命令和 TUI 程序（等输入、按键、全屏界面）用 terminal（用户右侧栏的共享终端）。',
      inputSchema: P({ properties: {
        command: { type: 'string' },
        shell: { type: 'string', enum: ['powershell', 'bash', 'cmd'] },
        cwd: { type: 'string', description: '在哪个文件夹跑（绝对路径或相对工作空间根）' },
        timeout_sec: { type: 'integer', minimum: 1, maximum: MAX_TIMEOUT },
        background: { type: 'boolean', description: '直接放后台、马上返回任务号' },
      }, required: ['command'] }),
      annotations: { destructiveHint: true, openWorldHint: true },
      run: (conn, a, extra) => runCommandTool(conn, a, extra),
    },
    {
      name: 'command_status', group: 'shell', scope: 'full', title: '看后台命令',
      description: '看 run_command 转到后台的任务：带 job 看它的新输出（wait_sec 先等一会儿；all:true 看全部留存的输出）、stop:true 停掉它（连同它起的子进程）；不带 job 列出最近的任务。',
      inputSchema: P({ properties: {
        job: { type: 'string' }, wait_sec: { type: 'integer', minimum: 0, maximum: MAX_TIMEOUT }, all: { type: 'boolean' }, stop: { type: 'boolean' },
      } }),
      annotations: { readOnlyHint: false },
      run: (conn, a, extra) => commandStatusTool(conn, a, extra),
    },
  ];
}

export function _jobsForTest() { return jobs; }
