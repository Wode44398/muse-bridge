// 替成员起进程的唯一出口。开着沙箱时，成员的进程一律经它进沙箱；沙箱该用却用不了时抛错，绝不退回到不隔离地跑。
import { execFile, spawn } from 'node:child_process';
import { boxArgs } from './mounts.mjs';
import { boxEnv } from './env.mjs';
import { ensureNet, enterArgs, netOf, useNet } from './net.mjs';
import { program } from './settings.mjs';
import { memberIdOf } from './member-path.mjs';
import { assertBoxReady, boxApplies, boxFaked } from './state.mjs';

const children = new Map();   // 成员 id → Set(停止函数)

/** 这个身份（上下文 / 账号 id / 成员目录里的路径）的进程要不要进沙箱。 */
export function boxed(who) {
  const id = boxApplies() ? memberIdOf(who) : '';
  return id;
}

/** 要上网的进程起之前先等它（建好他的网络）。不进沙箱的身份直接返回。 */
export async function readyBox(who) {
  const id = boxed(who);
  if (!id) return null;
  assertBoxReady();
  return boxFaked() ? null : ensureNet(id);
}

/**
 * 把一条命令改成在他的沙箱里跑。
 * @returns {{ file: string, args: string[], cwd: string, env: object, net: object|null }}
 */
export function boxCommand(id, file, args = [], { cwd, env = {}, net = false, probe = false, ...mount } = {}) {
  if (!probe) assertBoxReady();
  const live = net ? netOf(id) : null;
  if (net && !live) throw Object.assign(new Error('成员的网络还没准备好'), { code: 'MEMBER_BOX', status: 503 });
  const inner = [...boxArgs(id, { cwd, net, ...mount }), '--', file, ...args];
  return {
    file: net ? program('nsenter') : program('bwrap'),
    args: net ? [...enterArgs(live), program('bwrap'), ...inner] : inner,
    cwd: '/',
    env: boxEnv(id, env),
    net: live,
  };
}

/** 登记一个跑着的进程：账号停用、沙箱出问题时要能一把停掉。返回注销函数。 */
export function trackMemberProcess(id, stop, net = null) {
  const set = children.get(id) || new Set();
  children.set(id, set);
  const leave = net ? useNet(net) : null;
  set.add(stop);
  let done = false;
  return () => { if (done) return; done = true; set.delete(stop); if (!set.size) children.delete(id); leave?.(); };
}
function track(id, child, net) {
  const off = trackMemberProcess(id, () => { try { child.kill('SIGKILL'); } catch {} }, net);
  child.once('exit', off);
  child.once('error', off);
}

/** 停掉一个成员在沙箱里的全部进程；不给 id = 所有成员的。返回停了几个。 */
export function killMemberProcesses(id = '') {
  let n = 0;
  for (const [key, set] of children) {
    if (id && key !== id) continue;
    for (const stop of [...set]) { try { stop(); n++; } catch {} }
  }
  return n;
}

/**
 * 同 child_process.spawn。who 是成员且开着沙箱 → 在沙箱里跑；否则原样。
 * box：{ net, programs, readable, writable, binds, env }，env = 沙箱里除基础环境外另给的变量（options.env 在沙箱里不用：
 * 那是照服务进程拼的）。
 */
export function memberSpawn(who, file, args = [], options = {}, box = {}) {
  const id = boxed(who);
  if (!id) return spawn(file, args, options);
  const c = boxCommand(id, file, args, { ...box, cwd: options.cwd || (typeof who === 'object' ? who.cwd : '') || '' });
  const { cwd: _cwd, env: _env, shell: _shell, detached: _detached, ...rest } = options;
  const child = spawn(c.file, c.args, { ...rest, cwd: c.cwd, env: c.env });
  track(id, child, c.net);
  return child;
}

/** 同 child_process.execFile（回调式）。 */
export function memberExecFile(who, file, args, options, cb) {
  const id = boxed(who);
  const { box, ...plain } = options || {};
  if (!id) return execFile(file, args, plain, cb);
  let c;
  try { c = boxCommand(id, file, args, { ...(box || {}), cwd: plain.cwd || '' }); }
  catch (e) { process.nextTick(cb, e, '', ''); return null; }
  const { cwd: _cwd, env: _env, shell: _shell, ...rest } = plain;
  const child = execFile(c.file, c.args, { ...rest, cwd: c.cwd, env: c.env }, cb);
  track(id, child, c.net);
  return child;
}
