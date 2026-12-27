// 成员自己账号的凭据怎么存：加密后放在 <系统目录>/member-accounts/<成员 id>/，不在任何人的目录里，哪个沙箱都看不到。
//
//   · AES-256-GCM，每人一把从主密钥派生的钥匙（HKDF，盐按人随机）；
//   · 「哪个成员的哪一份」绑进认证数据：把密文拷到别人名下、或同一个人的另一个账号下，都解不开；
//   · 主密钥单独放在数据根（member-accounts.key），不和密文放在一起：只拿到系统目录的备份还原不出凭据；
//   · 主密钥丢了就解不开，那几个账号显示「需要重新登录」，不拿新钥匙去盖旧密文。
// 服主是机器的主人，两样都在他手上，技术上能解开——这一点在成员添加账号的页面写明。
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SYSTEM_DIR } from '../../config/index.mjs';
import { DATA_ROOT } from '../paths.mjs';

const ROOT = path.join(SYSTEM_DIR, 'member-accounts');
const KEY_FILE = path.join(DATA_ROOT, 'member-accounts.key');
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** 成员 id 只许是目录里那一层的名字。 */
export function memberDir(id) {
  const s = String(id || '');
  if (!s || s.startsWith('_') || s === '.' || s === '..' || /[\\/\0]/.test(s)) throw new Error('成员 id 不对');
  return path.join(ROOT, s);
}

let master = null;
function masterKey({ create = false } = {}) {
  if (master) return master;
  let text = '';
  try { text = readFileSync(KEY_FILE, 'utf8').trim(); }
  catch (e) { if (e?.code !== 'ENOENT') throw Object.assign(new Error('读不到账号凭据的密钥文件'), { status: 503 }); }
  if (text) {
    const key = Buffer.from(text, 'base64');
    // 文件在、内容坏了：不能当没有而另生成一把，那会让已有的凭据再也解不开
    if (key.length !== 32) throw Object.assign(new Error('账号凭据的密钥文件已损坏'), { status: 503 });
    return (master = key);
  }
  if (!create) return null;
  const key = randomBytes(32);
  mkdirSync(DATA_ROOT, { recursive: true });
  writeFileSync(KEY_FILE, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
  return (master = key);
}

const saltFile = (dir) => path.join(dir, 'salt');
function memberKey(id, { create = false } = {}) {
  const m = masterKey({ create });
  if (!m) return null;
  const dir = memberDir(id);
  let salt = null;
  try { salt = readFileSync(saltFile(dir)); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  if (!salt) {
    if (!create) return null;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    salt = randomBytes(32);
    writeFileSync(saltFile(dir), salt, { mode: 0o600, flag: 'wx' });
  }
  return Buffer.from(hkdfSync('sha256', m, salt, 'bridge member account v1\n' + id, 32));
}

const aad = (id, name) => Buffer.from(`bridge member account v1\n${id}\n${name}`, 'utf8');
function fileOf(id, name) {
  if (!NAME_RE.test(String(name))) throw new Error('凭据名不对');
  return path.join(memberDir(id), name + '.enc');
}

/** 加密存一份。value 是能 JSON 化的对象。 */
export function seal(id, name, value) {
  const file = fileOf(id, name);
  const key = memberKey(id, { create: true });
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(id, name));
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  key.fill(0);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 });
  renameSync(tmp, file);
}

/** 解出来；没有、被挪动过、密钥对不上 → null（调用方当「需要重新登录」）。不抛内容相关的错，免得密文进日志。 */
export function open(id, name) {
  let j;
  try { j = JSON.parse(readFileSync(fileOf(id, name), 'utf8')); } catch { return null; }
  let key;
  try {
    key = memberKey(id);
    if (!key) return null;
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(j.iv, 'base64'));
    d.setAAD(aad(id, name));
    d.setAuthTag(Buffer.from(j.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(j.data, 'base64')), d.final()]).toString('utf8'));
  } catch (e) { if (e?.status) throw e; return null; } finally { key?.fill(0); }
}

export const has = (id, name) => { try { return existsSync(fileOf(id, name)); } catch { return false; } };
export function drop(id, name) { rmSync(fileOf(id, name), { force: true }); }

/** 这个成员的全部凭据连盐一起删：残留在备份里的密文从此解不开。 */
export function dropAll(id) { rmSync(memberDir(id), { recursive: true, force: true }); }

/** 他存着东西没有（账号的凭据，或模型中心的 Key）。 */
export function holds(id) { try { return readdirSync(memberDir(id)).some((n) => n.endsWith('.enc')); } catch { return false; } }

/** 存过东西的成员 id。 */
export function members() { try { return readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } }

export function _resetVaultForTest() { master = null; }
