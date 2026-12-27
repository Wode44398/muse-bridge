// 成员目录护栏：服务进程对成员目录的每一次文件操作，真实落点都必须还在他的目录里，否则当作不存在（ENOENT）。
//
// 为什么要它：沙箱里的成员碰不到别人的文件，但他能在自己目录里放一个指向 <用户根>/_system/users.json 的符号链接；服务端在
// 沙箱外、以服务用户的身份替他读写时会顺着链接过去——读就把别人的内容交给他，写就把系统文件改了。这类读写散在一百多处，
// 逐处补校验会漏，新代码也会忘，所以在 node:fs 这一层收口。
//
// 为什么不用「先 realpath 再打开」：两步之间他可以把链接换掉。这里一律先打开（O_PATH，只拿到句柄、不读不写），问内核打开的
// 究竟是哪里，再经这个句柄（/proc/self/fd/N）做后面的事；句柄指着的东西换不掉。
//   · 读、stat、列目录：钉住目标本身；
//   · 建、删、改名、写：钉住上级目录，最后一段不跟随链接；最后一段本来就是链接时，把它指的地方重新走一遍同样的核对
//    （目录里互相指的链接照常能用）。
//
// 只在 Linux 上、开着成员沙箱时装（见 install）；别的部署 node:fs 原封不动。只管服务进程自己：子进程由沙箱管。
// 管不到不经 node:fs 的打开（SQLite、sharp 直接给路径）：用到成员目录的地方改成先读进来再交给它。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memberOfPath, usersRoots } from './member-path.mjs';

const O_PATH = 0o10000000, O_CLOEXEC = 0o2000000;
const { O_NOFOLLOW, O_DIRECTORY, O_CREAT } = fs.constants;
const MAX_LINKS = 16;

// 装之前的原函数。护栏自己只用这一份，不然会自己绊自己
const raw = { ...fs, realpathNative: fs.realpathSync.native, realpathCbNative: fs.realpath.native };
const rawp = { ...fsp };

const text = (p) => (typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString('utf8') : null);
const missing = (syscall, p) => Object.assign(new Error(`ENOENT: no such file or directory, ${syscall} '${p}'`), { errno: -2, code: 'ENOENT', syscall, path: p });
const viaFd = (fd) => `/proc/self/fd/${fd}`;

/** 这条路径归哪个成员（{ root, … }，规整过的绝对路径）；不归任何人、或就是他的根目录本身 → null（根目录在沙箱里是挂载点，他换不掉）。 */
function claim(p) {
  const s = text(p);
  if (s == null || s.includes('\0')) return null;
  const abs = path.resolve(s);
  const m = memberOfPath(abs);
  return m && abs !== m.root ? { ...m, abs } : null;
}

const within = (id, at) => usersRoots().some((b) => { const root = `${b}/${id}`; return at === root || at.startsWith(root + '/'); });

// 打开并问清楚打开的是哪里。出了这个成员的目录就关掉、当不存在。at 去掉内核给已删除文件加的后缀
function pin(m, target, flags, syscall) {
  let fd;
  try { fd = raw.openSync(target, O_PATH | O_CLOEXEC | flags); }
  catch (e) { throw relabel(e, m.abs, target); }
  try {
    const at = raw.readlinkSync(viaFd(fd));
    if (within(m.id, at.replace(/ \(deleted\)$/, ''))) return { fd, at };
  } catch {}
  raw.closeSync(fd);
  throw missing(syscall, m.abs);
}
function relabel(e, abs, inner) {
  if (e && typeof e === 'object') {
    if (typeof e.message === 'string') e.message = e.message.split(inner).join(abs).replace(/\/proc\/self\/fd\/\d+(\/[^',]*)?/g, abs);
    if ('path' in e) e.path = abs;
  }
  return e;
}

/** 目标本身（跟随链接）：fn(经句柄的路径, 句柄, 真实落点)。 */
function onTarget(m, syscall, fn, flags = 0) {
  const { fd, at } = pin(m, m.abs, flags, syscall);
  const inner = viaFd(fd);
  let out;
  try { out = fn(inner, fd, at); }
  catch (e) { raw.closeSync(fd); throw relabel(e, m.abs, inner); }
  if (out && typeof out.then === 'function') return out.then((v) => { raw.closeSync(fd); return v; }, (e) => { raw.closeSync(fd); throw relabel(e, m.abs, inner); });
  raw.closeSync(fd);
  return out;
}
/** 上级目录 + 最后一段（不跟随最后一段的链接）：fn(上级目录的句柄路径/最后一段)。 */
function onEntry(m, syscall, fn) {
  const { fd } = pin(m, path.dirname(m.abs), O_DIRECTORY, syscall);
  const inner = viaFd(fd) + '/' + path.basename(m.abs);
  let out;
  try { out = fn(inner); }
  catch (e) { raw.closeSync(fd); throw relabel(e, m.abs, inner); }
  if (out && typeof out.then === 'function') return out.then((v) => { raw.closeSync(fd); return v; }, (e) => { raw.closeSync(fd); throw relabel(e, m.abs, inner); });
  raw.closeSync(fd);
  return out;
}

const C = fs.constants;
const FLAGS = {
  r: C.O_RDONLY, rs: C.O_RDONLY | C.O_SYNC, 'r+': C.O_RDWR, 'rs+': C.O_RDWR | C.O_SYNC,
  w: C.O_TRUNC | C.O_CREAT | C.O_WRONLY, wx: C.O_TRUNC | C.O_CREAT | C.O_WRONLY | C.O_EXCL, xw: C.O_TRUNC | C.O_CREAT | C.O_WRONLY | C.O_EXCL,
  'w+': C.O_TRUNC | C.O_CREAT | C.O_RDWR, 'wx+': C.O_TRUNC | C.O_CREAT | C.O_RDWR | C.O_EXCL, 'xw+': C.O_TRUNC | C.O_CREAT | C.O_RDWR | C.O_EXCL,
  a: C.O_APPEND | C.O_CREAT | C.O_WRONLY, ax: C.O_APPEND | C.O_CREAT | C.O_WRONLY | C.O_EXCL, xa: C.O_APPEND | C.O_CREAT | C.O_WRONLY | C.O_EXCL,
  as: C.O_APPEND | C.O_CREAT | C.O_WRONLY | C.O_SYNC, 'a+': C.O_APPEND | C.O_CREAT | C.O_RDWR, 'ax+': C.O_APPEND | C.O_CREAT | C.O_RDWR | C.O_EXCL,
  'xa+': C.O_APPEND | C.O_CREAT | C.O_RDWR | C.O_EXCL, 'as+': C.O_APPEND | C.O_CREAT | C.O_RDWR | C.O_SYNC,
};
function flagBits(f) {
  if (typeof f === 'number') return f;
  if (Object.hasOwn(FLAGS, f)) return FLAGS[f];
  throw Object.assign(new TypeError(`The argument 'flags' is invalid. Received '${f}'`), { code: 'ERR_INVALID_ARG_VALUE' });
}

// 他能在自己目录里造命名管道：没人写的管道一打开就一直等着，同步读会把整个服务卡死。只许打开普通文件（和目录）
function plain(m, fd) {
  const st = raw.fstatSync(fd);
  if (!st.isFile() && !st.isDirectory()) throw Object.assign(new Error(`EINVAL: not a regular file, open '${m.abs}'`), { code: 'EINVAL', syscall: 'open', path: m.abs });
}

// 打开（可能新建）：不带「新建」的钉住目标再打开；带的走上级目录 + 不跟随，撞上链接就把它指的地方重走一遍
function openWith(m, flags, opener) {
  const bits = flagBits(flags ?? 'r');
  if (!(bits & O_CREAT)) return onTarget(m, 'open', (p, fd) => { plain(m, fd); return opener(p, bits & ~O_NOFOLLOW); });
  let cur = m;
  for (let hop = 0; hop < MAX_LINKS; hop++) {
    try {
      return onEntry(cur, 'open', (p) => {
        // 不等：正好撞上管道时立刻返回，随后查出来不是普通文件就关掉
        const fd = opener(p, bits | O_NOFOLLOW | C.O_NONBLOCK);
        try { plain(m, fd); } catch (e) { raw.closeSync(fd); throw e; }
        return fd;
      });
    } catch (e) {
      if (e?.code !== 'ELOOP') throw relabel(e, m.abs, cur.abs);
      const to = onEntry(cur, 'open', (p) => ({ link: raw.readlinkSync(p), dir: raw.readlinkSync(path.dirname(p)) }));
      const next = claim(path.resolve(to.dir, to.link));
      if (!next || next.id !== m.id) throw missing('open', m.abs);
      cur = next;
    }
  }
  throw Object.assign(new Error(`ELOOP: too many symbolic links encountered, open '${m.abs}'`), { code: 'ELOOP', syscall: 'open', path: m.abs });
}
// 异步的打开出错在 Promise 里，上面的循环接不到：先用同步的走通链接，再交给异步的那一下
function resolveForCreate(m, bits) {
  let cur = m;
  for (let hop = 0; hop < MAX_LINKS; hop++) {
    const st = onEntry(cur, 'open', (p) => { try { return raw.lstatSync(p).isSymbolicLink() ? { link: raw.readlinkSync(p), dir: raw.readlinkSync(path.dirname(p)) } : null; } catch { return null; } });
    if (!st || (bits & C.O_EXCL)) return cur;
    const next = claim(path.resolve(st.dir, st.link));
    if (!next || next.id !== m.id) throw missing('open', m.abs);
    cur = next;
  }
  throw missing('open', m.abs);
}
async function openWithAsync(m, flags, opener) {
  const bits = flagBits(flags ?? 'r');
  if (!(bits & O_CREAT)) return onTarget(m, 'open', (p, fd) => { plain(m, fd); return opener(p, bits & ~O_NOFOLLOW); });
  return onEntry(resolveForCreate(m, bits), 'open', async (p) => {
    const h = await opener(p, bits | O_NOFOLLOW | C.O_NONBLOCK);
    try { plain(m, h.fd); } catch (e) { await h.close(); throw e; }
    return h;
  });
}

const opt = (o, k, d) => (o && typeof o === 'object' && o[k] != null ? o[k] : d);

// ── 同步版 ──────────────────────────────────────────────────────────────────
const sync = {
  openSync: (m, p, flags, mode) => openWith(m, flags, (q, f) => raw.openSync(q, f, mode)),
  readFileSync: (m, p, o) => onTarget(m, 'open', (q, fd) => { plain(m, fd); return raw.readFileSync(q, o); }),
  writeFileSync: (m, p, data, o) => {
    const fd = openWith(m, opt(o, 'flag', 'w'), (q, f) => raw.openSync(q, f, opt(o, 'mode', 0o666)));
    try { raw.writeFileSync(fd, data, typeof o === 'string' ? o : { encoding: opt(o, 'encoding', 'utf8') }); } finally { raw.closeSync(fd); }
  },
  appendFileSync: (m, p, data, o) => sync.writeFileSync(m, p, data, { encoding: typeof o === 'string' ? o : opt(o, 'encoding', 'utf8'), mode: opt(o, 'mode', 0o666), flag: opt(o, 'flag', 'a') }),
  statSync: (m, p, o) => { try { return onTarget(m, 'stat', (_q, fd) => raw.fstatSync(fd, o)); } catch (e) { if (o && o.throwIfNoEntry === false && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return undefined; throw e; } },
  lstatSync: (m, p, o) => { try { return onEntry(m, 'lstat', (q) => raw.lstatSync(q, o)); } catch (e) { if (o && o.throwIfNoEntry === false && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return undefined; throw e; } },
  accessSync: (m, p, mode) => onTarget(m, 'access', (q) => raw.accessSync(q, mode)),
  readdirSync: (m, p, o) => (o?.recursive ? readTree(m.abs, o) : onTarget(m, 'scandir', (q) => fixEntries(raw.readdirSync(q, o), q, m.abs), O_DIRECTORY)),
  opendirSync: (m, p, o) => onTarget(m, 'opendir', (q) => raw.opendirSync(q, o), O_DIRECTORY),
  readlinkSync: (m, p, o) => onEntry(m, 'readlink', (q) => raw.readlinkSync(q, o)),
  realpathSync: (m) => onTarget(m, 'realpath', (_q, _fd, at) => at),
  mkdirSync: (m, p, o) => mkdirs(m, o),
  rmdirSync: (m, p, o) => onEntry(m, 'rmdir', (q) => raw.rmdirSync(q, o)),
  unlinkSync: (m) => onEntry(m, 'unlink', (q) => raw.unlinkSync(q)),
  rmSync: (m, p, o) => remove(m, o),
  chmodSync: (m, p, mode) => onTarget(m, 'chmod', (q) => raw.chmodSync(q, mode)),
  utimesSync: (m, p, a, b) => onTarget(m, 'utime', (q) => raw.utimesSync(q, a, b)),
  truncateSync: (m, p, len) => onTarget(m, 'open', (q) => raw.truncateSync(q, len)),
  mkdtempSync: (m, p, o) => onEntry(m, 'mkdtemp', (q) => path.join(path.dirname(m.abs), path.basename(raw.mkdtempSync(q, o)))),
};
function fixEntries(list, inner, abs) {
  for (const e of list) if (e && typeof e === 'object' && 'parentPath' in e) {
    const fix = (v) => (typeof v === 'string' && v.startsWith(inner) ? abs + v.slice(inner.length) : v);
    try { e.parentPath = fix(e.parentPath); if ('path' in e) e.path = fix(e.path); } catch {}
  }
  return list;
}
// 递归列目录：Node 自带的按路径一层层往下走，中途某一层可能被换成链接。这里每一层都重新钉住，链接一律不进去
function readTree(base, o) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { ...o, recursive: false, withFileTypes: true })) {
      const name = Buffer.isBuffer(e.name) ? e.name.toString('utf8') : e.name;
      const full = path.join(dir, name);
      if (o.withFileTypes) out.push(e); else out.push(path.relative(base, full));
      if (e.isDirectory()) { try { walk(full); } catch (x) { if (x.code !== 'ENOENT' && x.code !== 'ENOTDIR') throw x; } }
    }
  };
  walk(base);
  return out;
}

// 删除：递归时每一层都拿着上级的句柄往下开、不跟随链接，删的只可能是他目录里的东西
function removeTree(dirPath, name) {
  const at = dirPath + '/' + name;
  let fd;
  try { fd = raw.openSync(at, O_PATH | O_CLOEXEC | O_NOFOLLOW | O_DIRECTORY); }
  catch (e) { if (e.code !== 'ENOTDIR' && e.code !== 'ELOOP') throw e; raw.unlinkSync(at); return; }
  try {
    const here = viaFd(fd);
    for (const e of raw.readdirSync(here, { withFileTypes: true })) {
      try { if (e.isDirectory()) removeTree(here, e.name); else raw.unlinkSync(here + '/' + e.name); }
      catch (x) { if (x.code !== 'ENOENT') { if (x.code === 'EISDIR' || x.code === 'EPERM') removeTree(here, e.name); else throw x; } }
    }
  } finally { raw.closeSync(fd); }
  raw.rmdirSync(at);
}
function remove(m, o = {}) {
  try {
    return onEntry(m, 'rm', (q) => {
      const st = raw.lstatSync(q);
      if (!st.isDirectory()) { raw.unlinkSync(q); return undefined; }
      if (!o?.recursive) throw Object.assign(new Error(`Path is a directory: rm returned EISDIR (is a directory) ${m.abs}`), { code: 'ERR_FS_EISDIR', errno: 21, syscall: 'rm', path: m.abs });
      const i = q.lastIndexOf('/');
      removeTree(q.slice(0, i), q.slice(i + 1));
      return undefined;
    });
  } catch (e) { if (o?.force && e.code === 'ENOENT') return undefined; throw e; }
}

// 递归建目录：逐级来，每一级都钉住上级；中间有一级是指向外面的链接就停
function mkdirs(m, o) {
  const recursive = o && typeof o === 'object' && o.recursive;
  if (!recursive) return onEntry(m, 'mkdir', (q) => raw.mkdirSync(q, o));
  const mode = opt(o, 'mode', undefined);
  const parts = m.abs.slice(m.root.length + 1).split('/');
  let at = m.root, first;
  // 新建的账号还没有目录：先把他的根建出来（用户根下面那一层只有服务端写得了）
  try { raw.mkdirSync(m.root, { mode: 0o700 }); first = m.root; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  for (const part of parts) {
    at += '/' + part;
    const step = { ...m, abs: at };
    try { onEntry(step, 'mkdir', (q) => raw.mkdirSync(q, mode)); first ??= at; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!onTarget(step, 'mkdir', (_q, fd) => raw.fstatSync(fd).isDirectory())) throw Object.assign(new Error(`${at === m.abs ? 'EEXIST: file already exists' : 'ENOTDIR: not a directory'}, mkdir '${m.abs}'`), { code: at === m.abs ? 'EEXIST' : 'ENOTDIR', syscall: 'mkdir', path: m.abs });
    }
  }
  return first;
}

// 两条路径的：各自钉住。不归成员的那一头原样用
const entryOr = (p, syscall, fn) => { const m = claim(p); return m ? onEntry(m, syscall, fn) : fn(p); };
const targetOr = (p, syscall, fn) => { const m = claim(p); return m ? onTarget(m, syscall, fn) : fn(p); };
const pair = {
  renameSync: (a, b) => entryOr(a, 'rename', (x) => entryOr(b, 'rename', (y) => raw.renameSync(x, y))),
  linkSync: (a, b) => targetOr(a, 'link', () => entryOr(b, 'link', (y) => raw.linkSync(a, y))),
  copyFileSync: (a, b, mode) => copyFile(a, b, mode),
  symlinkSync: (to, p, type) => entryOr(p, 'symlink', (y) => raw.symlinkSync(to, y, type)),
};
function copyFile(a, b, mode = 0) {
  const from = fs.openSync(a, 'r');
  try {
    const st = raw.fstatSync(from);
    if (!st.isFile()) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, copyfile '${a}' -> '${b}'`), { code: 'EISDIR', syscall: 'copyfile', path: String(a), dest: String(b) });
    const to = fs.openSync(b, (mode & C.COPYFILE_EXCL) ? 'wx' : 'w', st.mode & 0o777);
    try {
      const buf = Buffer.allocUnsafe(Math.min(1 << 20, Math.max(st.size, 4096)));
      for (;;) { const n = raw.readSync(from, buf, 0, buf.length, null); if (!n) break; let off = 0; while (off < n) off += raw.writeSync(to, buf, off, n - off); }
    } finally { raw.closeSync(to); }
  } finally { raw.closeSync(from); }
}

// ── Promise 版 ──────────────────────────────────────────────────────────────
// 打开与核对用同步的（几微秒），真正的读写仍走线程池
const prom = {
  open: (m, p, flags, mode) => openWithAsync(m, flags, (q, f) => rawp.open(q, f, mode)),
  readFile: (m, p, o) => onTarget(m, 'open', (q, fd) => { plain(m, fd); return rawp.readFile(q, o); }),
  writeFile: async (m, p, data, o) => {
    const h = await openWithAsync(m, opt(o, 'flag', 'w'), (q, f) => rawp.open(q, f, opt(o, 'mode', 0o666)));
    try { await h.writeFile(data, typeof o === 'string' ? o : { encoding: opt(o, 'encoding', 'utf8'), ...(o?.signal ? { signal: o.signal } : {}) }); } finally { await h.close(); }
  },
  appendFile: (m, p, data, o) => prom.writeFile(m, p, data, { encoding: typeof o === 'string' ? o : opt(o, 'encoding', 'utf8'), mode: opt(o, 'mode', 0o666), flag: opt(o, 'flag', 'a') }),
  stat: async (m, p, o) => sync.statSync(m, p, o),
  lstat: async (m, p, o) => sync.lstatSync(m, p, o),
  access: async (m, p, mode) => sync.accessSync(m, p, mode),
  readdir: async (m, p, o) => (o?.recursive ? readTree(m.abs, o) : onTarget(m, 'scandir', (q) => rawp.readdir(q, o).then((l) => fixEntries(l, q, m.abs)), O_DIRECTORY)),
  opendir: async (m, p, o) => sync.opendirSync(m, p, o),
  readlink: async (m, p, o) => sync.readlinkSync(m, p, o),
  realpath: async (m) => sync.realpathSync(m),
  mkdir: async (m, p, o) => mkdirs(m, o),
  rmdir: async (m, p, o) => sync.rmdirSync(m, p, o),
  unlink: async (m) => sync.unlinkSync(m),
  rm: async (m, p, o) => remove(m, o),
  chmod: async (m, p, mode) => sync.chmodSync(m, p, mode),
  utimes: async (m, p, a, b) => sync.utimesSync(m, p, a, b),
  truncate: async (m, p, len) => sync.truncateSync(m, p, len),
  mkdtemp: async (m, p, o) => sync.mkdtempSync(m, p, o),
};
const pairProm = {
  rename: async (a, b) => pair.renameSync(a, b),
  link: async (a, b) => pair.linkSync(a, b),
  copyFile: async (a, b, mode) => copyFile(a, b, mode),
  symlink: async (to, p, type) => pair.symlinkSync(to, p, type),
};

// ── 装上 ────────────────────────────────────────────────────────────────────
let installed = false;
export const fenceInstalled = () => installed;

/** 装护栏（一条命一次，装上就不摘）。只在 Linux 上有意义：靠 O_PATH 与 /proc/self/fd。 */
export function installFence() {
  if (installed || process.platform !== 'linux') return installed;
  installed = true;
  const put = (obj, name, fn) => { Object.defineProperty(obj, name, { ...Object.getOwnPropertyDescriptor(obj, name), value: fn }); };
  const wrapOne = (orig, guarded) => function fenced(p, ...rest) { const m = claim(p); return m ? guarded(m, p, ...rest) : orig.call(this, p, ...rest); };
  const wrapTwo = (orig, guarded, at) => function fenced(...a) { return at.some((i) => claim(a[i])) ? guarded(...a) : orig.apply(this, a); };
  const cbOf = (orig, promised, hit) => function fenced(...a) {
    const cb = a[a.length - 1];
    if (typeof cb !== 'function' || !hit(a)) return orig.apply(this, a);
    Promise.resolve().then(() => promised(...a.slice(0, -1))).then((v) => cb(null, v), (e) => cb(e));
    return undefined;
  };

  for (const [name, fn] of Object.entries(sync)) put(fs, name, wrapOne(raw[name], fn));
  put(fs, 'existsSync', function existsSync(p) { let m; try { m = claim(p); } catch { return false; } if (!m) return raw.existsSync(p); try { onTarget(m, 'access', () => 1); return true; } catch { return false; } });
  fs.realpathSync.native = wrapOne(raw.realpathNative, sync.realpathSync);
  for (const [name, fn] of Object.entries(pair)) put(fs, name, wrapTwo(raw[name], fn, name === 'symlinkSync' ? [1] : [0, 1]));

  for (const [name, fn] of Object.entries(prom)) {
    put(fsp, name, wrapOne(rawp[name], (m, ...a) => { try { return Promise.resolve(fn(m, ...a)); } catch (e) { return Promise.reject(e); } }));
    if (typeof raw[name] !== 'function') continue;
    // open 的回调要的是数字描述符，不是 FileHandle
    if (name === 'open') put(fs, name, cbOf(raw.open, async (p, flags, mode) => fs.openSync(p, flags, mode), (a) => !!claim(a[0])));
    else put(fs, name, cbOf(raw[name], (...a) => fsp[name](...a), (a) => !!claim(a[0])));
  }
  if (fs.realpath) fs.realpath.native = cbOf(raw.realpathCbNative, (p) => fsp.realpath(p), (a) => !!claim(a[0]));
  for (const [name, fn] of Object.entries(pairProm)) {
    const at = name === 'symlink' ? [1] : [0, 1];
    put(fsp, name, wrapTwo(rawp[name], fn, at));
    put(fs, name, cbOf(raw[name], fn, (a) => at.some((i) => claim(a[i]))));
  }
  put(fs, 'exists', function exists(p, cb) { cb(fs.existsSync(p)); });
  // 收路径、上面又没管到的：用在成员目录上直接报错，别让以后的新代码从这里漏出去
  for (const name of ['chown', 'chownSync', 'lchown', 'lchownSync', 'lutimes', 'lutimesSync', 'statfs', 'statfsSync', 'openAsBlob', 'watchFile', 'glob', 'globSync']) {
    if (typeof raw[name] !== 'function') continue;
    put(fs, name, function fenced(p, ...rest) { if (claim(p)) throw Object.assign(new Error(`成员目录护栏没有管到 fs.${name}`), { code: 'ENOTSUP' }); return raw[name].call(this, p, ...rest); });
  }
  for (const name of ['chown', 'lchown', 'lutimes', 'statfs', 'watch']) {
    if (typeof rawp[name] !== 'function') continue;
    put(fsp, name, function fenced(p, ...rest) { if (claim(p)) throw Object.assign(new Error(`成员目录护栏没有管到 fs.promises.${name}`), { code: 'ENOTSUP' }); return rawp[name].call(this, p, ...rest); });
  }
  // 监听：钉住目录再交给内核，之后别人把路径换成链接也影响不到已经在看的那个
  put(fs, 'watch', function watch(p, ...rest) { const m = claim(p); return m ? onTarget(m, 'watch', (_q, _fd, at) => raw.watch(at, ...rest)) : raw.watch(p, ...rest); });
  // cp 的递归在 Node 内部按路径一层层往下走，钉不住每一层：带成员目录的一律走自己的这份
  put(fs, 'cpSync', wrapTwo(raw.cpSync, copyTree, [0, 1]));
  put(fsp, 'cp', wrapTwo(rawp.cp, async (a, b, o) => copyTree(a, b, o), [0, 1]));
  put(fs, 'cp', cbOf(raw.cp, async (a, b, o) => copyTree(a, b, o), (a) => !!(claim(a[0]) || claim(a[1]))));
  syncBuiltinESMExports();
  return true;
}

// 复制一棵树：链接只在它指的地方还在这个成员目录里时照样建出来，指到外面的跳过
function copyTree(src, dst, o = {}) {
  if (o.filter && !o.filter(src, dst)) return;
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    const to = fs.readlinkSync(src);
    const inside = claim(path.resolve(path.dirname(text(src)), to));
    const m = claim(src);
    if (!m || (inside && inside.id === m.id)) { if (fs.existsSync(dst)) { if (o.force === false) return; fs.rmSync(dst, { force: true }); } fs.symlinkSync(o.verbatimSymlinks ? to : path.resolve(path.dirname(text(src)), to), dst); }
    return;
  }
  if (st.isDirectory()) {
    if (!o.recursive) throw Object.assign(new Error(`Recursive option not enabled, cannot copy a directory: ${src}`), { code: 'ERR_FS_EISDIR' });
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(text(src), name), path.join(text(dst), name), o);
    return;
  }
  if (!st.isFile()) return;   // 管道、设备：不复制
  if (fs.existsSync(dst)) {
    if (o.errorOnExist) throw Object.assign(new Error(`Target already exists: ${dst}`), { code: 'ERR_FS_CP_EEXIST' });
    if (o.force === false) return;
  }
  fs.mkdirSync(path.dirname(text(dst)), { recursive: true });
  copyFile(src, dst);
  if (o.preserveTimestamps) fs.utimesSync(dst, st.atime, st.mtime);
}
