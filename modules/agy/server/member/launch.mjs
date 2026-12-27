// 成员的 agy 在他自己的沙箱里起（核心 runtime/member-box）：官方程序原样跑、直连 Google，和他在自己电脑上用一样。
// 不经上游代理（pool/upstream.mjs）：那是拿号池的令牌改签请求用的，条款不许把个人额度分给多个用户，也不许拿凭据到官方程序以外用。
// 不装工具守卫（guard/）：他的程序本来就只看得到自己的目录、进程和网络。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { boxCommand, memberRunDir, readyBox, trackMemberProcess } from '@bridge/core/runtime/member-box.mjs';
import { whenNetDown } from '@bridge/core/runtime/member-box/net.mjs';
import { PROGRAM_ROOT } from '@bridge/core/runtime/paths.mjs';
import { agyInstalled, locateAgy } from '../acp/binary.mjs';
import { dropLogin, keepLogin, putLogin } from './creds.mjs';
import { adoptData } from './records.mjs';
import { KEEP, agyData, agyRoot, prepareData } from './seats.mjs';

// 占位的工作目录：空的、写不进去（同主机那边的 daemon-cwd）。放在沙箱的 /tmp 里，往上找不到任何仓库的 AGENTS.md
export const daemonCwd = (seat) => `/tmp/bridge-agy/${seat.slot || 'none'}/daemon-cwd`;
export const logFile = (seat) => path.join(agyData(seat.member), 'log', `acp-${seat.slot}.log`);
const START = `set -eu
umask 077
chmod -R u+w "$BRIDGE_CWD" 2>/dev/null || true
rm -rf "$BRIDGE_CWD"; mkdir -p "$BRIDGE_CWD"; chmod 555 "$BRIDGE_CWD"; cd "$BRIDGE_CWD"
unset BRIDGE_CWD
exec "$@"`;
// 有这个变量它就不找系统钥匙串，登录按文件放
const FILE_STORE = { SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22' };
// bridge 的工具服务（mcp/agy-bridge-server.mjs）由 agy 在沙箱里拉起：只挂它用得到的代码与依赖，config.json 之类不在里面
const toolParts = () => ['src/modules', 'modules/agy/server/mcp', 'node_modules', 'package.json'].map((p) => path.join(PROGRAM_ROOT, p));

const live = new Map();   // 槽位 → 这一次的登记 { seat }
/** 登记一次启动，回收尾函数。同一个槽位可能已经又起了一个新的（旧的拖着没退干净）：那时登录文件归新的，不能删。 */
export function occupy(seat) {
  const mine = { seat }, key = `${seat.member}|${seat.slot}`;
  live.set(key, mine);
  return () => { if (live.get(key) !== mine) return; live.delete(key); dropLogin(seat); };
}
// 续期随时可能发生，进程却可能再开几个小时：隔一阵存一次，机器突然断电也丢不了多少；bridge 退出时再存一遍
const keepAll = (member = '') => { for (const { seat } of live.values()) if (!member || seat.member === member) { try { keepLogin(seat); } catch {} } };
setInterval(() => keepAll(), 60_000).unref?.();
process.once('exit', () => keepAll());
/** 他的内存盘目录马上要被整个收掉（停用成员）：先存。 */
export const keepOf = (member) => { if (member) keepAll(member); };

// 程序是单独一个文件，只挂它：装在服务用户家目录里的，旁边还有他自己的东西
function run(member, script, args, { binds, readable = [], env }) {
  const { file } = locateAgy();
  const c = boxCommand(member, '/bin/sh', ['-c', script, 'agy', file, ...args], { cwd: '/tmp', net: true, readable: [file, ...readable], binds, env: { ...FILE_STORE, ...env } });
  const child = spawn(c.file, c.args, { cwd: c.cwd, env: c.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const kill = () => { try { child.kill('SIGKILL'); } catch {} }, undo = [trackMemberProcess(member, kill, c.net), whenNetDown(c.net, kill)];
  // 起不来（error）和退了（exit）都要收尾，各收一次
  return { gone(off) { if (off) undo.push(off); const all = () => { for (const f of undo.splice(0)) f?.(); }; child.once('error', all); child.once('exit', all); return child; } };
}
async function ready(member) {
  await readyBox(member);
  if (!agyInstalled()) throw new Error('服务器上没有 Antigravity 程序');
}

/**
 * 一个座位上的进程怎么起：参数、挂什么、环境。最上面那一层（登录文件、索引、缓存）是内存盘上的 top，会话与产物从硬盘逐个挂进去。
 * seat.temp = 临时的（读额度用）：会话目录不挂，什么都不留下。
 */
export function seatPlan(seat, { top, env = {} }) {
  const root = agyRoot(seat.member), data = agyData(seat.member), same = (p) => [p, p];
  return {
    args: seat.temp ? ['acp', '--gemini-dir', root, '--log-file', path.join(data, 'acp.log')] : ['acp', '--process-per-session', '--gemini-dir', root, '--log-file', logFile(seat)],
    binds: [[top, data], ...(seat.temp ? [] : KEEP.map((k) => same(path.join(data, k)))), same(path.join(root, 'config'))],
    readable: seat.temp ? [] : toolParts(),
    env: { ...env, BRIDGE_CWD: daemonCwd(seat) },
  };
}
/** 起一个座位上的进程，回子进程。 */
export async function launchSeat(seat) {
  const { member } = seat;
  await ready(member);
  await adoptData(member);
  prepareData(member);
  const put = putLogin(seat), off = occupy(seat);
  try { const { args, ...o } = seatPlan(seat, put); return run(member, START, args, o).gone(off); } catch (e) { off(); throw e; }
}

/** 官方的登录命令：打出授权链接，等人把授权码贴进来。家目录与 gemini 目录都指到内存盘上一处一次性的目录 dir，写完由调用方读出来。 */
export async function launchLogin(member, dir) {
  await ready(member);
  return run(member, 'umask 077; cd /tmp; exec "$@"', ['acp', '--login', '--gemini-dir', path.join(dir, '.gemini'), '--log-file', path.join(dir, 'login.log')], { binds: [[dir, dir]], env: { HOME: dir } }).gone();
}
export const loginDir = (member, id) => memberRunDir(member, 'agy-login', id);
