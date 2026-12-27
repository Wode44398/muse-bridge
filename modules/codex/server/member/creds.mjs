// 登录文件（auth.json）怎么进出成员的沙箱。
//   自己的号：平时只有凭据库里的密文；要跑了才写到内存盘上他私有的一处，只挂进这一个进程的沙箱，进程停了就删。
//             官方程序自己续了期会把新的那份写回原处，这里再存回密文——续期后旧的那份就作废了，丢了要重新登录；
//   服主的号：放占位的。长得像登录，什么都换不来；门认得它，换成真的（door.mjs）。到期时间写得很远，官方程序不会拿它去续期。
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { memberRunDir, runDir as boxRunDir } from '@bridge/core/runtime/member-box.mjs';
import { ownSecret, renewOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';

const MAX = 256 << 10;
let runDir = memberRunDir;
/** 测试用：没有内存盘的平台上换个地方放。 */
export function _setRunDirForTest(fn) { runDir = fn || memberRunDir; }
export const authDir = (seat) => runDir(seat.member, 'codex', seat.accountId);
const fileOf = (seat) => path.join(authDir(seat), 'auth.json');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const MARK = b64('bridge placeholder'), FAKE_KEY = 'bridge-' + '0'.repeat(40);
const fakeJwt = (plan) => [b64({ alg: 'none', typ: 'JWT' }), b64({ exp: 4102444800, 'https://api.openai.com/auth': { chatgpt_account_id: 'bridge', chatgpt_user_id: 'bridge', ...(plan ? { chatgpt_plan_type: plan } : {}) } }), MARK].join('.');
/** 这个请求带的是哪一种占位凭据；不是占位的（没带、换成了别的）回 ''。 */
export function placeholderKind(authorization) {
  const token = String(authorization || '').replace(/^Bearer\s+/i, '');
  return token === FAKE_KEY ? 'apikey' : token.split('.')[2] === MARK ? 'chatgpt' : '';
}
const placeholder = (seat, plan) => (seat.chatgpt
  ? { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: fakeJwt(plan), access_token: fakeJwt(plan), refresh_token: FAKE_KEY, account_id: 'bridge' }, last_refresh: new Date().toISOString() }
  : { auth_mode: 'apikey', OPENAI_API_KEY: FAKE_KEY });

/** 沙箱里的程序写得到的文件：不跟着链接走，只认不大的普通文件。读不出来回 null。 */
export function readPrivate(file) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX) return null;
    const buf = Buffer.alloc(st.size);
    return JSON.parse(buf.toString('utf8', 0, readSync(fd, buf, 0, st.size, 0)));
  } catch { return null; } finally { closeSync(fd); }
}
const claimsOf = (jwt) => { try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8')) || {}; } catch { return {}; } };
/** 登录文件里写着的账号信息。 */
export function whoIs(auth) {
  const c = claimsOf(auth?.tokens?.id_token), a = c['https://api.openai.com/auth'] || {}, text = (v) => String(v || '').slice(0, 200);
  return { email: text(c.email || c['https://api.openai.com/profile']?.email), plan: text(a.chatgpt_plan_type), user: text(a.chatgpt_user_id || c.sub), workspace: text(auth?.tokens?.account_id || a.chatgpt_account_id) };
}
export const expiresAt = (auth) => Number(claimsOf(auth?.tokens?.access_token).exp) * 1000 || 0;
export const isLogin = (auth) => !!auth && typeof auth.tokens?.access_token === 'string' && typeof auth.tokens?.refresh_token === 'string';

/** 官方程序续了期的话，存回凭据库。上一条命留下的旧文件不会盖掉更新的那份。 */
export function keepAuth(seat) {
  if (!seat.own || !seat.chatgpt) return false;
  const now = readPrivate(fileOf(seat));
  if (!isLogin(now)) return false;
  const had = ownSecret(seat.member, 'codex', seat.accountId)?.auth;
  if (had && (had.tokens.refresh_token === now.tokens.refresh_token && had.tokens.access_token === now.tokens.access_token || Date.parse(had.last_refresh || 0) > Date.parse(now.last_refresh || 0))) return false;
  return renewOwnSecret(seat.member, 'codex', seat.accountId, { auth: now });
}

/** 起进程之前：把登录文件放好，回它的路径。拿不出来就抛（没开放、要重新登录）。 */
export function putAuth(seat, { plan = '' } = {}) {
  let auth = null;
  if (seat.own) {
    keepAuth(seat);
    const s = ownSecret(seat.member, 'codex', seat.accountId);
    auth = seat.chatgpt ? s?.auth : s?.apiKey && { auth_mode: 'apikey', OPENAI_API_KEY: s.apiKey };
    if (!auth) throw Object.assign(new Error('此账号需重新登录'), { status: 409, code: 'account-login' });
  } else auth = placeholder(seat, plan);
  rmSync(authDir(seat), { recursive: true, force: true });
  const file = fileOf(seat);
  writeFileSync(file, JSON.stringify(auth), { mode: 0o600, flag: 'wx' });
  return file;
}
/** 启动时调一次：上一条命没来得及收的，续过期的存回去，明文删掉。 */
export function sweepAuth() {
  let base = '';
  try { base = path.join(boxRunDir(), 'm'); } catch { return; }
  const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  for (const member of names(base)) {
    for (const accountId of names(path.join(base, member, 'codex'))) dropAuth({ member, accountId, own: accountId.startsWith('o-'), chatgpt: true });
    rmSync(path.join(base, member, 'codex-login'), { recursive: true, force: true });
  }
}

/** 进程没了：续过期的先存回去，再删掉明文。 */
export function dropAuth(seat) {
  try { keepAuth(seat); } catch (e) { console.error('[codex] 成员续期后的登录没存上：', e?.code || e?.name || 'Error'); }
  try { rmSync(authDir(seat), { recursive: true, force: true }); } catch {}
}
