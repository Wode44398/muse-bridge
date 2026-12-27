// 每个成员一个独立网络：他的几个会话、终端、浏览器共用，彼此的开发服务在 127.0.0.1 上互相看得见，和别的成员、和这台机器的
// 本机端口都隔开。
//
// 为什么要隔网络：文件和进程隔开之后，本机回环还是通的——别人的浏览器调试口没有鉴权，连上就能拿到他登录着的网站；
// 服务器上别的服务也常把管理口开在回环上。
//
// 怎么建：bwrap 起一个占位进程造出命名空间 → 服务端打开那两个命名空间文件拿在手里（占位进程随后就能退；按 PID 找的话，
// PID 被别的进程复用就会进错地方）→ pasta 接进去提供上网，只把「门」（door.mjs）那一个本机端口透进去 → 加封堵路由。
// 里面的进程没有网络管理权限，改不了这些路由。
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boxAllowsLan, program } from './settings.mjs';
import { memberRunDir } from './run-dir.mjs';
import { BOX_DNS } from './mounts.mjs';
import { canaryPort, doorPort, ensureDoor } from './door.mjs';

const START_TIMEOUT = 8000;
const IDLE_MS = 3 * 60_000;
// 云厂商元数据：里面可能有这台机器的初始化脚本和临时密钥
const METADATA = ['169.254.0.0/16', '100.100.100.200/32', '192.0.0.192/32'];
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '198.18.0.0/15'];
const PRIVATE6 = ['fc00::/7', 'fe80::/10', 'fec0::/10'];

/** 预留给「外面要连进来」的端口个数：里外同号（浏览器调试口、成员自己的 dimensio 进程用）。 */
export const INBOUND_PORTS = 6;

const boxes = new Map();   // 成员 id → 网络
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (why, detail = '') => Object.assign(new Error(why + (detail ? `：${detail.trim().slice(-300)}` : '')), { code: 'MEMBER_BOX', status: 503 });

/** 命名空间文件的路径：经服务进程自己的描述符打开，不随占位进程消失。 */
const nsPath = (fd) => `/proc/${process.pid}/fd/${fd}`;
/** 进到这个网络里去的命令前缀。 */
export const enterArgs = (net) => ['--preserve-credentials', '--user=' + nsPath(net.userFd), '--net=' + nsPath(net.netFd), '--'];

function holderPid(child) {
  return new Promise((resolve, reject) => {
    let buf = '', err = '';
    const timer = setTimeout(() => reject(fail('建不出成员的网络（超时）')), START_TIMEOUT);
    child.stdio[3].on('data', (d) => {
      buf += d;
      const m = /"child-pid":\s*(\d+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    child.once('error', (e) => { clearTimeout(timer); reject(fail('起不来沙箱程序', e.message)); });
    child.once('exit', () => { clearTimeout(timer); reject(fail('建不出成员的网络', err)); });
  });
}

// 挑几个这会儿没人监听的本机端口。pasta 自己会去绑，抢不到就整个起不来，由上层重试换一批
let nextPort = 0;
function inboundPorts() {
  nextPort = nextPort || 41000 + (process.pid % 200) * 40;
  const from = nextPort;
  nextPort = from + INBOUND_PORTS > 60000 ? 41000 : from + INBOUND_PORTS;
  return Array.from({ length: INBOUND_PORTS }, (_, i) => from + i);
}

async function start(id) {
  await ensureDoor();
  const holder = spawn(program('bwrap'), [
    '--unshare-user', '--uid', '0', '--gid', '0', '--unshare-net', '--die-with-parent', '--info-fd', '3',
    '--ro-bind', '/', '/', '--proc', '/proc', '--', '/bin/sleep', '60',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] });
  const net = { id, userFd: -1, netFd: -1, pasta: null, ports: [], taken: new Map(), uses: 0, idleSince: Date.now(), dead: false, down: new Set() };
  try {
    const pid = await holderPid(holder);
    net.userFd = openSync(`/proc/${pid}/ns/user`, 'r');
    net.netFd = openSync(`/proc/${pid}/ns/net`, 'r');
    await attach(net, pid);
    routes(net);
    verify(net);
    return net;
  } catch (e) {
    dispose(net);
    throw e;
  } finally {
    try { holder.kill('SIGKILL'); } catch {}
  }
}

// pasta 先进用户命名空间再打开网络命名空间，那时已经打不开服务进程的描述符了：给它占位进程的路径（占位进程此刻还在）
async function attach(net, holderPid) {
  const dir = memberRunDir(net.id);
  // pasta 准备好了才写这个文件，里面只有一个 PID。发行版给它配的 AppArmor 规则只许往 /tmp 和家目录写，所以不放在运行期目录里
  const ready = mkdtempSync('/tmp/bridge-net-'), pidFile = path.join(ready, 'pid');
  try { await dial(net, holderPid, dir, pidFile); } finally { rmSync(ready, { recursive: true, force: true }); }
}
async function dial(net, holderPid, dir, pidFile) {
  let err = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    rmSync(pidFile, { force: true });
    net.ports = inboundPorts();
    err = '';
    const p = spawn(program('pasta'), [
      // 占位进程一退，它的命名空间路径就没了；不说明的话 pasta 会当成「用不着了」跟着退
      '--foreground', '--quiet', '--no-netns-quit', '--config-net', '--no-map-gw', '--dns-forward', BOX_DNS, '--pid', pidFile,
      '-t', `127.0.0.1/${net.ports[0]}-${net.ports[net.ports.length - 1]}`, '-u', 'none',
      '-T', String(doorPort()), '-U', 'none',
      '--userns', `/proc/${holderPid}/ns/user`, '--netns', `/proc/${holderPid}/ns/net`,
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: '/usr/bin:/bin' } });
    p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    p.once('error', (e) => { err += e.message; });
    const until = Date.now() + START_TIMEOUT;
    while (Date.now() < until && p.exitCode == null && p.signalCode == null) {
      try { if (readFileSync(pidFile, 'utf8').trim()) { net.pasta = p; break; } } catch {}
      await sleep(15);
    }
    if (net.pasta) {
      // 记下 PID 与启动时刻：服务进程要是被强杀，下次启动凭它把留下的收掉（reapLeftovers）
      writeFileSync(path.join(dir, 'pasta.run'), `${p.pid} ${startTime(p.pid)}`, { mode: 0o600 });
      p.once('exit', () => {
        const planned = net.dead;   // dispose 停的
        net.dead = true; if (boxes.get(net.id) === net) boxes.delete(net.id); closeFds(net);
        if (planned) return;
        console.error(`[member-box] ${net.id} 的网络意外断了`);
        for (const fn of [...net.down]) { try { fn(); } catch {} }
      });
      return;
    }
    try { p.kill('SIGKILL'); } catch {}
  }
  throw fail('接不通成员的网络', err);
}

function routes(net) {
  const deny = [...METADATA, ...(boxAllowsLan() ? [] : PRIVATE)];
  const lines = deny.map((n) => `route add blackhole ${n} metric 1`);
  const run = (args, input) => spawnSync(program('nsenter'), [...enterArgs(net), program('ip'), ...args], { input, encoding: 'utf8', timeout: 5000 });
  const r = run(['-batch', '-'], lines.join('\n') + '\n');
  if (r.status !== 0) throw fail('封不上内网与元数据地址', r.stderr || String(r.error?.message || ''));
  // 没有 IPv6 的机器上加不上，也用不着
  run(['-6', '-batch', '-'], PRIVATE6.map((n) => `route add blackhole ${n} metric 1`).join('\n') + '\n');
}

// 每次建好都当场试一次：探针端口必须连不上，门必须连得上。隔离是不是真生效以这里为准，不靠「参数写对了」
function verify(net) {
  const r = spawnSync(program('nsenter'), [...enterArgs(net), '/bin/bash', '-c',
    '(exec 3<>/dev/tcp/127.0.0.1/"$1") 2>/dev/null && echo leak; (exec 4<>/dev/tcp/127.0.0.1/"$2") 2>/dev/null && echo door', 'verify', String(canaryPort()), String(doorPort())],
  { encoding: 'utf8', timeout: 5000 });
  const out = String(r.stdout || '');
  if (out.includes('leak')) throw Object.assign(fail('成员的网络没有隔开'), { leak: true });
  if (!out.includes('door')) throw fail('成员的网络连不到服务端', r.stderr || '');
}

// 描述符晚一会儿再关：刚起的进程还在按「服务进程的第 N 号描述符」找命名空间，这时关掉、号又被别的成员的网络占走，
// 它就会进到别人的网络里去
const closeFds = (net) => {
  const fds = [net.userFd, net.netFd].filter((n) => n >= 0);
  net.userFd = net.netFd = -1;
  if (fds.length) setTimeout(() => { for (const fd of fds) { try { closeSync(fd); } catch {} } }, 30_000).unref?.();
};
function dispose(net) {
  net.dead = true;
  try { net.pasta?.kill('SIGKILL'); } catch {}
  closeFds(net);
}

/** 这个成员的网络（没有就建；并发的几处共用一次）。用之前先 await 它，拿到后在 15 秒内起进程。 */
export async function ensureNet(id) {
  const cur = boxes.get(id);
  if (cur) { const n = cur.starting ? await cur.starting : cur; if (!n.dead) { n.idleSince = Date.now(); return n; } }
  const slot = { starting: null };
  hookExit();
  slot.starting = start(id).then((net) => { boxes.set(id, net); armReaper(); return net; }, (e) => { if (boxes.get(id) === slot) boxes.delete(id); throw e; });
  slot.starting.catch(() => {});
  boxes.set(id, slot);
  return slot.starting;
}

/** 已经建好的那个；没有返回 null（同步起进程的地方用：之前必须 await 过 ensureNet）。 */
export function netOf(id) {
  const n = boxes.get(id);
  return n && !n.starting && !n.dead ? n : null;
}

/** 有个进程进来了 / 走了：走光之后过几分钟收掉网络。 */
export function useNet(net) {
  net.uses++;
  let done = false;
  return () => { if (done) return; done = true; net.uses--; net.idleSince = Date.now(); };
}

/** 网络意外断掉时叫一声（主动收掉的不叫）：还留在里面的进程再也连不上任何东西。返回撤销函数。 */
export function whenNetDown(net, fn) {
  if (!net) return () => {};
  net.down.add(fn);
  return () => net.down.delete(fn);
}

/** 占一个里外同号的端口（浏览器调试口、他自己的 dimensio 进程）；同一个用途再要还是它。都占满返回 0。 */
export function inboundPort(net, purpose) {
  const have = net.taken.get(purpose);
  if (have) return have;
  const free = net.ports.find((p) => ![...net.taken.values()].includes(p));
  if (free) net.taken.set(purpose, free);
  return free || 0;
}
export const releaseInbound = (net, purpose) => { net?.taken.delete(purpose); };

export function stopNet(id) {
  const n = boxes.get(id);
  boxes.delete(id);
  if (!n) return;
  if (n.starting) n.starting.then(dispose, () => {}); else dispose(n);
}
export const liveNets = () => [...boxes].filter(([, n]) => !n.starting && !n.dead).map(([id, n]) => ({ id, uses: n.uses, pid: n.pasta?.pid || 0 }));

let reaper = null;
function armReaper() {
  if (reaper) return;
  reaper = setInterval(() => {
    for (const [id, n] of boxes) if (!n.starting && n.uses <= 0 && Date.now() - n.idleSince > IDLE_MS) stopNet(id);
    if (!boxes.size) { clearInterval(reaper); reaper = null; }
  }, 30_000);
  reaper.unref?.();
}

function startTime(pid) {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[19]; } catch { return ''; }
}
/** 上一条命被强杀时留下的 pasta：PID 与启动时刻都对得上才停。 */
export function reapLeftover(file) {
  try {
    const [pid, at] = readFileSync(file, 'utf8').trim().split(' ');
    if (Number(pid) > 1 && at && startTime(Number(pid)) === at) process.kill(Number(pid), 'SIGKILL');
  } catch {}
}

// 第一次给成员建网络时才挂：没开沙箱的部署不该多出一个退出钩子
let exitHooked = false;
function hookExit() {
  if (exitHooked) return;
  exitHooked = true;
  process.once('exit', () => { for (const n of boxes.values()) if (!n.starting) dispose(n); });
}
