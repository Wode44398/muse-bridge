// 成员登录自己的 ChatGPT 账号：在他的沙箱里起一个官方 app-server，由它发起设备码登录；他在自己的浏览器里打开官方页面、输入验证码并同意，
// 登录由官方程序自己完成，写进内存盘上一处一次性的目录，这里读出来加密存好，随后连目录一起删。
// 验证码、令牌都不进日志。
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { memberRunDir } from '@bridge/core/runtime/member-box.mjs';
import { addOwn, ownAccount, ownAccounts, replaceOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';
import path from 'node:path';
import { clearCooldown } from '../pool/limits.mjs';
import { CodexAppServer } from '../runtime/turn.mjs';
import { isLogin, readPrivate, whoIs } from './creds.mjs';
import { launchSeat } from './launch.mjs';
import { AGENT, dropSeats } from './seats.mjs';

const START_MS = 60_000, CODE_MS = 15 * 60_000, KEEP_MS = 5 * 60_000;
const HOSTS = /(^|\.)(openai\.com|chatgpt\.com)$/;
const flows = new Map();   // 成员 → 流程（一人同时一条）

let launcher = launchSeat, tempDir = (member, id) => memberRunDir(member, 'codex-login', id);
export function _setLoginForTest({ launch, dir } = {}) { launcher = launch || launchSeat; tempDir = dir || ((member, id) => memberRunDir(member, 'codex-login', id)); }

const view = (f) => (f ? { id: f.id, state: f.state, url: f.url, code: f.code, error: f.error, account: f.account, deadline: f.deadline } : null);
const official = (raw) => { try { const u = new URL(raw); return u.protocol === 'https:' && HOSTS.test(u.hostname) && !u.username ? u.href : ''; } catch { return ''; } };

function end(f, state, error = '') {
  if (f.over) return;
  f.over = true;
  Object.assign(f, { state, error, url: '', code: '' });
  clearTimeout(f.timer);
  f.server?.stop({ graceful: false }).catch(() => {}).finally(() => { try { rmSync(f.dir, { recursive: true, force: true }); } catch {} });
  // 结局留一会儿给界面看，过后忘掉
  f.timer = setTimeout(() => { if (flows.get(f.member) === f) flows.delete(f.member); }, KEEP_MS);
  f.timer.unref?.();
}
function arm(f, ms, message) {
  clearTimeout(f.timer);
  f.deadline = Date.now() + ms;
  f.timer = setTimeout(() => end(f, 'failed', message), ms);
  f.timer.unref?.();
}

function done(f, ok) {
  if (f.over) return;
  const auth = ok ? readPrivate(path.join(f.dir, 'auth.json')) : null;
  if (!isLogin(auth)) { end(f, 'failed', '登录未完成，请重新开始。'); return; }
  const who = whoIs(auth), meta = { email: who.email, plan: who.plan, user: who.user, workspace: who.workspace };
  // 同一个账号又登录了一次：换上新的登录，不多出一条
  const same = who.user && ownAccounts(f.member, AGENT).find((a) => a.meta.user === who.user && a.meta.workspace === who.workspace);
  const id = f.replace || same?.id || '';
  const r = id ? replaceOwnSecret(f.member, AGENT, id, { auth }, { meta }) : addOwn(f.member, AGENT, { label: f.label || who.email, kind: 'chatgpt', secret: { auth }, meta });
  f.account = r.id || id;
  if (id && !r.error) { clearCooldown(id); dropSeats((s) => s.key === id); }   // 手里还拿着旧登录的进程，下一条消息起新的
  end(f, r.error ? 'failed' : 'done', r.error || '');
}

/** 开始登录。replace = 给已有的账号重新登录（位置、名字不动）。验证码随后由 status 给。 */
export async function startLogin(member, { label = '', replace = '' } = {}) {
  if (replace) { const a = ownAccount(member, AGENT, replace); if (!a) return { error: '未找到该账号' }; if (a.kind === 'apikey') return { error: 'API Key 账号无需登录' }; }
  cancelLogin(member);
  const id = randomBytes(9).toString('hex');
  // 先登记再起进程：等的时候又点了一次开始，后来的那次才顶得掉这一次
  const f = { id, member, label, replace, state: 'starting', url: '', code: '', error: '', account: '', over: false, deadline: 0, dir: '', server: null };
  flows.set(member, f);
  arm(f, START_MS, '无法启动官方登录，请稍后重试。');
  try {
    f.dir = tempDir(member, id);
    const seat = { member, accountId: 'login', own: true, chatgpt: true, login: true, key: 'login-' + id, label: '登录', home: f.dir };
    f.server = new CodexAppServer({ id: seat.key, home: f.dir, inherit: 'pool', seat, launch: () => launcher(seat) });
    f.server.subscribe((method, params) => { if (method === 'account/login/completed' && (!f.login || !params.loginId || params.loginId === f.login)) done(f, params.success === true); });
    const r = await f.server.request('account/login/start', { type: 'chatgptDeviceCode' }, START_MS);
    if (f.over) return { flow: view(f) };
    f.login = r?.loginId || '';
    f.url = official(r?.verificationUrl); f.code = String(r?.userCode || '').slice(0, 40);
    if (!f.url || !f.code) throw new Error('没有拿到验证码');
    f.state = 'waiting';
    arm(f, CODE_MS, '登录已超时，请重新开始。');
  } catch (e) {
    console.error('[codex] 成员的登录没开始成：', e?.code || e?.name || 'Error');
    end(f, 'failed', e?.code === 'MEMBER_BOX' ? e.message : '无法启动官方登录，请稍后重试。');
  }
  return { flow: view(f) };
}

export const loginStatus = (member) => view(flows.get(member));
export function cancelLogin(member, id = '') {
  const f = flows.get(member);
  if (f && (!id || f.id === id)) { end(f, 'cancelled'); clearTimeout(f.timer); flows.delete(member); }
  return { ok: true };
}
export const cancelAllLogins = () => { for (const member of [...flows.keys()]) cancelLogin(member); };
