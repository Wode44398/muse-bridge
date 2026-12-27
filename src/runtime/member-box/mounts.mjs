// 沙箱里看得见什么。白名单：没写进来的在里面就不存在。
//
//   · 系统程序只读（/usr 与它的几个老名字）；
//   · /etc 只放行名单里的几项：整个 /etc 会带进别的服务的配置，常有所有人可读的密码；
//   · 成员自己的目录可写；其中 .bridge 是服务端的数据，整个只读，只有各家程序真要写的几个子目录可写——
//     这样成员没法在服务端会写的位置预放符号链接；
//   · 其余（别的成员、_system、config.json、服务用户的家目录）不挂。
// 顺序有讲究：bwrap 按参数先后挂，后挂的盖住先挂的。
import { lstatSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, NATIVE_ROOT, SYSTEM_DIR, VAULT } from '../../config/index.mjs';
import { DATA_ROOT, PROGRAM_ROOT } from '../paths.mjs';
import { memberRunDir } from './run-dir.mjs';
import { memberRoot, usersRoots } from './member-path.mjs';
import { extraReadOnly } from './settings.mjs';

export const SYS_DIR = '.bridge';
/** .bridge 里成员的程序自己要写的子目录。加新的之前先确认服务端读写它时不信任里面的内容。 */
export const WRITABLE_SUBDIRS = Object.freeze(['claude', 'quickchat', 'workspaces', 'agy-chats', 'dimensio', 'browser-profile', 'home', 'tmp', 'codex']);

const ETC = Object.freeze([
  'ssl', 'ca-certificates', 'ca-certificates.conf', 'pki', 'crypto-policies',
  'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'nsswitch.conf', 'host.conf', 'gai.conf', 'protocols', 'services', 'ethertypes',
  'localtime', 'timezone', 'locale.conf', 'locale.alias', 'default/locale',
  'alternatives', 'bash.bashrc', 'inputrc', 'terminfo', 'mime.types', 'magic', 'fonts', 'shells',
  'os-release', 'lsb-release', 'debian_version', 'gitconfig', 'perl', 'libreoffice', 'ImageMagick-6', 'ImageMagick-7', 'chromium', 'chromium.d',
]);

let io = { lstat: lstatSync, readlink: readlinkSync };
/** 测试用：换一棵假的目录树。 */
export const _setTreeForTest = (tree) => { io = tree || { lstat: lstatSync, readlink: readlinkSync }; };
const stat = (p) => { try { return io.lstat(p); } catch { return null; } };
const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const under = (base, p) => p === base || p.startsWith(base.endsWith('/') ? base : base + '/');

// 这些位置无论落在哪棵只读树下面都要盖住（数据根装在 /usr/local 下面、用户根挂在程序目录里都有可能）
function sensitive() {
  const list = [DATA_ROOT, NATIVE_ROOT, SYSTEM_DIR, CONFIG_PATH, VAULT, os.homedir(), process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME];
  return [...new Set(list.filter(Boolean).flatMap((p) => [path.resolve(p), real(p)]))];
}

const P = path.posix;   // 沙箱只在 Linux 上有
const inHome = (dir) => ['/home', '/root', os.homedir(), real(os.homedir())].some((h) => under(h, dir));
/** 家目录里的 node 只带上它自己的 npm。 */
function npmOf(dir) {
  const npm = P.join(dir, 'lib/node_modules/npm');
  return stat(npm)?.isDirectory() ? [['--ro-bind', npm, npm], ...['npm', 'npx'].map((n) => ['--symlink', `../lib/node_modules/npm/bin/${n}-cli.js`, P.join(dir, 'bin', n)])] : [];
}

/**
 * 一个程序要挂哪几样才跑得起来。装在 /usr 里的不用管；/usr/local/bin/node → /opt/node/bin/node 这种一路链到外面的，
 * 把沿途的链接照样建出来，落点是 <目录>/bin/<程序> 时挂整个 <目录>（它要用旁边的 lib），否则只挂这一个文件。
 * 家目录里的从不整个挂：~/.local 这种大家共用的地方也有 bin、lib、share，里面还放着别的程序存的登录。只挂程序自己，node 另带上 npm。
 */
export function programMounts(file) {
  const out = [];
  let cur = P.resolve(file);
  for (let hop = 0; hop < 12; hop++) {
    // 从上往下找第一段是链接的（/opt/node 本身可能就是链接）
    const parts = cur.split('/').filter(Boolean);
    let at = '', linked = false;
    for (let i = 0; i < parts.length; i++) {
      at += '/' + parts[i];
      if (!stat(at)?.isSymbolicLink()) continue;
      const to = io.readlink(at);
      if (!under('/usr', at)) out.push(['--symlink', to, at]);
      cur = P.resolve(P.dirname(at), to, ...parts.slice(i + 1));
      linked = true;
      break;
    }
    if (linked) continue;
    if (under('/usr', cur)) return out;
    if (stat(cur)?.isDirectory()) { out.push(['--ro-bind', cur, cur]); return out; }
    const bin = P.dirname(cur), tree = P.dirname(bin), own = P.basename(bin) === 'bin' && !inHome(tree);
    if (own && tree.split('/').filter(Boolean).length >= 2 && !sensitive().some((s) => under(tree, s))) return [...out, ['--ro-bind', tree, tree]];
    return [...out, ['--ro-bind', cur, cur], ...(P.basename(bin) === 'bin' && P.basename(cur) === 'node' && inHome(tree) ? npmOf(tree) : [])];
  }
  return out;
}

/**
 * node 与另外点名的程序实际要挂的那几样：[参数, 来源, 落点]。同一个落点只挂一次；已经整个挂进来的目录里的东西不再单挂：
 * 往只读目录里补链接会直接起不来。
 */
export function boxPrograms(programs = [], node = process.execPath) {
  const trees = new Set(['/usr']), seen = new Set(), mounts = [];
  for (const p of [node, ...programs, ...['node', 'npm', 'npx'].map((n) => '/usr/local/bin/' + n)]) {
    if (!p || !stat(p)) continue;
    for (const m of programMounts(p)) {
      if (seen.has(m[2]) || [...trees].some((t) => t !== '/usr' && under(t, m[2]))) continue;
      seen.add(m[2]);
      if (m[0] === '--ro-bind') trees.add(m[1]);
      mounts.push(m);
    }
  }
  return { mounts, trees };
}

// 里面看到的账号表只有 root 与他自己：真的 /etc/passwd 会把这台机器上有哪些账号告诉他
function identityFiles(id, home) {
  const dir = memberRunDir(id, 'etc');
  const uid = process.getuid(), gid = process.getgid();
  const files = {
    passwd: `root:x:0:0:root:/root:/usr/sbin/nologin\nmember:x:${uid}:${gid}:member:${home}:/bin/bash\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n`,
    group: `root:x:0:\nmember:x:${gid}:\nnogroup:x:65534:\n`,
    hosts: '127.0.0.1 localhost member\n::1 localhost\n',
    'resolv.conf': `nameserver ${BOX_DNS}\noptions timeout:3 attempts:3\n`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text, { mode: 0o600 });
  return Object.keys(files).flatMap((name) => ['--ro-bind', path.join(dir, name), '/etc/' + name]);
}

/** 沙箱里的域名服务器地址：pasta 把它转给机器自己的（文档保留网段，不会和真地址撞）。 */
export const BOX_DNS = '192.0.2.53';

/** 他的家目录与临时目录（里外同一个路径：CLI 把后台任务的输出写在临时目录里，服务端要去读）。 */
export const boxHome = (id) => path.join(memberRoot(id), SYS_DIR, 'home');
export const boxTmp = (id) => path.join(memberRoot(id), SYS_DIR, 'tmp');

/** 沙箱要用的目录先建齐（挂载点不存在 bwrap 起不来）。 */
export function prepareMemberRoot(id) {
  const sys = path.join(memberRoot(id), SYS_DIR);
  for (const d of WRITABLE_SUBDIRS) mkdirSync(path.join(sys, d), { recursive: true, mode: 0o700 });
}

/**
 * bwrap 的参数（到 -- 之前）。
 * @param {string} id 成员
 * @param {{ cwd?: string, net?: boolean, tty?: boolean, programs?: string[], readable?: string[], writable?: string[], binds?: [string, string][] }} [o]
 *   net      false = 没有网络（只处理本地文件的工具用）；true = 由外层先进到他的网络里
 *   programs 要用到、可能不在 /usr 里的程序；readable / writable 额外挂的目录；binds = [外面的路径, 里面的路径]（可写，凭据目录用）
 */
export function boxArgs(id, { cwd = '', net = false, tty = false, programs = [], readable = [], writable = [], binds = [] } = {}) {
  const root = memberRoot(id);
  const sys = path.join(root, SYS_DIR);
  prepareMemberRoot(id);
  const a = [
    '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try',
    ...(net ? [] : ['--unshare-net']),
    '--disable-userns', '--die-with-parent', '--hostname', 'member',
    // 终端要留着控制终端才有作业控制；别的一律另起会话，免得往服务的终端里塞字符
    ...(tty ? [] : ['--new-session']),
    '--uid', String(process.getuid()), '--gid', String(process.getgid()),
    '--ro-bind', '/usr', '/usr',
  ];
  for (const name of ['bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32']) {
    const p = '/' + name, st = stat(p);
    if (st?.isSymbolicLink()) a.push('--symlink', readlinkSync(p), p);
    else if (st?.isDirectory()) a.push('--ro-bind', p, p);
  }
  for (const name of ETC) a.push('--ro-bind-try', '/etc/' + name, '/etc/' + name);
  a.push(...identityFiles(id, boxHome(id)));
  a.push('--proc', '/proc', '--dev', '/dev', '--size', String(16 << 20), '--tmpfs', '/run', '--ro-bind-try', '/sys/devices/system/cpu', '/sys/devices/system/cpu');

  // 排在成员目录前面：用户根要是恰好在 /tmp 下面，反过来就把它盖住了
  a.push('--bind', boxTmp(id), '/tmp', '--bind', boxTmp(id), '/var/tmp');

  const { mounts, trees } = boxPrograms(programs);
  a.push(...mounts.flat());
  for (const p of [...extraReadOnly(), ...readable]) { a.push('--ro-bind-try', p, p); trees.add(path.resolve(p)); }
  // 只读树里夹着敏感位置的，盖成空目录（文件盖成空文件）
  for (const s of sensitive()) {
    if (![...trees].some((t) => under(t, s)) || readable.includes(s)) continue;
    const st = stat(s);
    if (st?.isDirectory()) a.push('--size', '4096', '--tmpfs', s);
    else if (st) a.push('--ro-bind', '/dev/null', s);
  }

  a.push('--bind', root, root);
  // 用户根经过符号链接时，配置里写的那个路径也要通
  for (const base of usersRoots()) if (path.join(base, id) !== root) a.push('--bind', root, path.join(base, id));
  a.push('--ro-bind', sys, sys);
  for (const d of WRITABLE_SUBDIRS) a.push('--bind', path.join(sys, d), path.join(sys, d));
  for (const p of writable) a.push('--bind', p, p);
  for (const [from, to] of binds) a.push('--bind', from, to);
  // 根目录本身是内存盘：不封成只读的话，往 / 下面写东西就是在吃这台机器的内存
  a.push('--remount-ro', '/', '--chdir', cwd || root);
  return a;
}
