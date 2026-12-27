// 登录怎么进出成员的沙箱。
//   Google 账号  官方程序登录时自己写下的那几份文件，平时只有凭据库里的密文；要跑了才放到内存盘上他私有的一处，只挂进这一个进程的
//                沙箱，进程停了就删。官方程序续期后会改写它，这里再存回密文；
//   API Key      经官方支持的环境变量交给它，不落成文件。
// Bridge 只搬这几份文件，不拿里面的令牌去请求任何地方。
import { closeSync, constants as C, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { memberRunDir, runDir as boxRunDir } from '@bridge/core/runtime/member-box.mjs';
import { ownSecret, renewOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';
import { AGENT, KEEP, agyRoot } from './seats.mjs';

const MAX = 256 << 10;
const TOKEN = 'antigravity-oauth-token', LOGIN_FILES = [TOKEN, 'cache/acp-auth-state.json', 'cache/onboarding.json'];
const INSTALL_ID = 'installation_id';   // 官方程序第一次运行时自己生成的安装编号：留着，下次放回去，不然每次都像一台新机器

let runDir = memberRunDir;
/** 测试用：没有内存盘的平台上换个地方放。 */
export function _setRunDirForTest(fn) { runDir = fn || memberRunDir; }
export const topDir = (seat) => runDir(seat.member, 'agy', seat.slot);

/**
 * 读沙箱里的程序写得到的文件：一层一层打开，哪一层都不跟着链接走（他能把某一层换成指向别处的链接），只认不大的普通文件。
 * 读不出来回 ''。
 */
export function readUnder(base, rel) {
  const dirs = rel.split('/'), name = dirs.pop(), fds = [], linux = process.platform === 'linux';
  const step = (p, flags) => { if (!linux && lstatSync(p).isSymbolicLink()) throw new Error('链接'); const fd = openSync(p, C.O_RDONLY | (C.O_NOFOLLOW || 0) | flags); fds.push(fd); return fd; };
  try {
    let at = base;
    // 别的平台没有这套句柄路径，照名字往下走：沙箱只在 Linux 上有，那边只为跑单测
    for (const d of dirs) at = linux ? `/proc/self/fd/${step(path.join(at, d), C.O_DIRECTORY)}` : path.join(at, d);
    const fd = step(path.join(at, name), C.O_NONBLOCK || 0), st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX) return '';
    const buf = Buffer.alloc(st.size);
    return buf.toString('utf8', 0, readSync(fd, buf, 0, st.size, 0));
  } catch { return ''; } finally { for (const fd of fds) closeSync(fd); }
}

const parse = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
const isLogin = (text) => { const t = parse(text).token; return typeof t?.refresh_token === 'string' && !!t.refresh_token && typeof t.access_token === 'string'; };
const expiryOf = (text) => Date.parse(parse(text).token?.expiry) || 0;
/** 登录文件里写着的邮箱。 */
export const emailOf = (login) => { const e = String(parse(login?.files?.[TOKEN]).id_token_email || ''); return /^[^\s@]{1,100}@[^\s@]{1,150}$/.test(e) ? e : ''; };
/** 官方程序登录完写下的那几份（在 base 下的 prefix 里）；没登录成回 null。 */
export function collectLogin(base, prefix = '') {
  const files = Object.fromEntries(LOGIN_FILES.map((f) => [f, readUnder(base, prefix + f)]).filter(([, text]) => text));
  return isLogin(files[TOKEN]) ? { files } : null;
}

const idFile = (seat) => path.join(agyRoot(seat.member), INSTALL_ID);
const savedId = (seat) => { try { return readFileSync(idFile(seat), 'utf8'); } catch { return ''; } };
/** 官方程序续了期的话，存回凭据库。上一条命留下的旧文件不会盖掉更新的那份。 */
export function keepLogin(seat) {
  if (seat.temp) return false;
  const top = topDir(seat), id = readUnder(top, INSTALL_ID).trim();
  if (/^[0-9a-f-]{36}$/i.test(id) && savedId(seat) !== id) { try { writeFileSync(idFile(seat), id, { mode: 0o600 }); } catch {} }
  if (seat.kind !== 'google') return false;
  const now = readUnder(top, TOKEN), had = isLogin(now) ? ownSecret(seat.member, AGENT, seat.accountId)?.files : null;
  if (!had || had[TOKEN] === now || expiryOf(had[TOKEN]) > expiryOf(now)) return false;
  return renewOwnSecret(seat.member, AGENT, seat.accountId, { files: { ...had, [TOKEN]: now } });
}

/** 起进程之前：放好登录。回 { top, env }，拿不出来就抛（没开放、要重新登录）。 */
export function putLogin(seat) {
  keepLogin(seat);
  const top = topDir(seat), s = ownSecret(seat.member, AGENT, seat.accountId);
  if (!(seat.kind === 'google' ? s?.files : s?.apiKey)) throw Object.assign(new Error('此账号需重新登录'), { status: 409, code: 'account-login' });
  rmSync(top, { recursive: true, force: true });
  for (const d of ['cache', ...KEEP]) mkdirSync(path.join(top, d), { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(s.files || {})) writeFileSync(path.join(top, name), text, { mode: 0o600, flag: 'wx' });
  if (savedId(seat)) writeFileSync(path.join(top, INSTALL_ID), savedId(seat), { mode: 0o600 });
  return { top, env: s.apiKey ? { GEMINI_API_KEY: s.apiKey } : {} };
}
/** 进程没了：续过期的先存回去，再删掉明文。 */
export function dropLogin(seat) {
  try { keepLogin(seat); } catch (e) { console.error('[agy] 成员续期后的登录没存上：', e?.code || e?.name || 'Error'); }
  try { rmSync(topDir(seat), { recursive: true, force: true }); } catch {}
}
/** 启动时调一次：上一条命没来得及收的，续过期的存回去，明文删掉。 */
export function sweepLogins() {
  let base = '';
  try { base = path.join(boxRunDir(), 'm'); } catch { return; }
  const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  for (const member of names(base)) for (const slot of names(path.join(base, member, 'agy'))) dropLogin({ member, accountId: slot, slot, kind: 'google', temp: !slot.startsWith('o-') });
}
