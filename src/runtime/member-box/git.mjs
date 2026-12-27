// 服务端在某个目录里跑 git 的统一写法（审阅、worktree、定时任务、记忆、Codex 记录共用；PR 那一处只给管理员，没走这里）。
//
// 成员的仓库配置是他自己能写的：过滤器、合并驱动、凭据助手、本地路径远端都能让 git 执行任意命令，没有总开关能关全。
// 开着成员沙箱时，这些命令在他自己的沙箱里跑，执行什么都只在他自己那一块；没开沙箱时照旧靠 gitInvocation 的覆盖兜着。
// 主机自己的目录：参数、环境、起进程的方式都和直接 execFile('git', …) 一样。
import { execFile } from 'node:child_process';
import { gitInvocation } from '../member-boundary.mjs';
import { boxed, memberExecFile, readyBox } from './spawn.mjs';

// 要连远端的子命令才给网络
const NET = new Set(['fetch', 'pull', 'push', 'clone', 'ls-remote', 'remote', 'submodule']);
function subcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-c' || a === '-C') { i++; continue; }
    if (!a.startsWith('-')) return a;
  }
  return '';
}

/**
 * 跑一条 git。永不抛：{ err, stdout, stderr }（err = null 表示退出码 0）。
 * @param {string} cwd
 * @param {string[]} args git 后面的全部参数
 * @param {{ env?: object, extraEnv?: object, timeout?: number, maxBuffer?: number }} [o] env 同 gitInvocation 的 baseEnv
 */
export async function runGit(cwd, args, { env = process.env, extraEnv = {}, timeout = 60_000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  const inv = gitInvocation(cwd, args, env, extraEnv);
  const opts = { cwd, env: inv.env, timeout, maxBuffer, windowsHide: true };
  const id = boxed(cwd);
  if (!id) return new Promise((resolve) => { execFile('git', inv.args, opts, (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })); });
  const net = NET.has(subcommand(args));
  try { if (net) await readyBox(id); }
  catch (err) { return { err, stdout: '', stderr: err.message }; }
  const box = { net, env: { GIT_TERMINAL_PROMPT: '0', ...pick(extraEnv), ...pick(env, /^GIT_(OPTIONAL_LOCKS|TERMINAL_PROMPT)$/) } };
  return new Promise((resolve) => { memberExecFile(id, 'git', inv.args, { ...opts, box }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })); });
}
const pick = (o, re = /./) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => re.test(k)));
