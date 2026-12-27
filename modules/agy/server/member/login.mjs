// 成员登录自己的 Google 账号：在他的沙箱里跑官方的登录命令，把官方授权页的地址给他，他在自己的浏览器里同意，再把页面给的授权码贴回来。
// 授权由官方程序自己完成（PKCE 的另一半只在那个进程里），登录文件写进内存盘上一处一次性的目录，这里读出来加密存好，随后连目录一起删。
// 网址、授权码、令牌都不进日志。
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { addOwn, ownAccount, ownAccounts, replaceOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';
import { collectLogin, emailOf } from './creds.mjs';
import { launchLogin, loginDir } from './launch.mjs';
import { clearCooling } from './limits.mjs';
import { AGENT } from './seats.mjs';

const START_MS = 60_000, CODE_MS = 10 * 60_000, CHECK_MS = 60_000, KEEP_MS = 5 * 60_000;
const flows = new Map();   // 成员 → 流程（一人同时一条）

let launcher = launchLogin, tempDir = loginDir;
export function _setLoginForTest({ launch, dir } = {}) { launcher = launch || launchLogin; tempDir = dir || loginDir; }
let onRenewed = () => {};
/** 给已有的账号换了登录：还拿着旧登录的进程要放掉（accounts.mjs 来接，它要用到这个文件，不能反过来引它）。 */
export function whenRenewed(fn) { onRenewed = fn; }

/** 官方授权页的地址，只认官方的域名：它会在他的浏览器里打开。输出一段一段来，后面还没有空白的可能只有半截。 */
export function authorizeUrl(raw) {
  for (const m of raw.matchAll(/https:\/\/accounts\.google\.com\/[^\s"'<>]+(?=\s)/g)) {
    try { const u = new URL(m[0]); if (u.host === 'accounts.google.com' && !u.username && /^\/o\/oauth2\//.test(u.pathname) && u.searchParams.has('client_id')) return u.href; } catch {}
  }
  return '';
}

const view = (f) => (f ? { id: f.id, state: f.state, url: f.state === 'waiting' ? f.url : '', error: f.error, account: f.account, deadline: f.deadline } : null);
const mine = (member, id) => { const f = flows.get(member); return f?.id === id ? f : null; };

function end(f, state, error = '') {
  if (f.over) return;
  f.over = true;
  Object.assign(f, { state, error, raw: '', url: '' });
  clearTimeout(f.timer);
  try { f.child?.kill('SIGKILL'); } catch {}
  if (f.dir) { try { rmSync(f.dir, { recursive: true, force: true }); } catch {} }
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

function onData(f, d) {
  if (f.over || f.state !== 'starting') return;
  f.raw = (f.raw + d).slice(-20_000);
  const url = authorizeUrl(f.raw);
  if (!url) return;
  Object.assign(f, { url, state: 'waiting', raw: '' });
  arm(f, CODE_MS, '登录已超时，请重新开始。');
}
// 官方程序退了：0 = 登录文件已经写好
function onExit(f, code) {
  if (f.over) return;
  const login = code === 0 ? collectLogin(f.dir, '.gemini/antigravity-cli/') : null;
  if (!login) { end(f, 'failed', f.state === 'checking' ? '授权码无效或已过期，请重新开始登录。' : '无法启动官方登录，请稍后重试。'); return; }
  const email = emailOf(login), meta = { email };
  // 同一个账号又登录了一次：换上新的登录，不多出一条
  const same = email && ownAccounts(f.member, AGENT).find((a) => a.kind === 'google' && a.meta.email?.toLowerCase() === email.toLowerCase());
  const id = f.replace || same?.id || '';
  const r = id ? replaceOwnSecret(f.member, AGENT, id, login, { meta }) : addOwn(f.member, AGENT, { label: f.label || email, kind: 'google', secret: login, meta });
  f.account = r.id || id;
  if (id && !r.error) { clearCooling(id); onRenewed(id); }
  end(f, r.error ? 'failed' : 'done', r.error || '');
}

/** 开始登录。replace = 给已有的账号重新登录（位置、名字不动）。返回流程视图，网址稍后由 loginStatus 给。 */
export async function startLogin(member, { label = '', replace = '' } = {}) {
  if (replace) { const a = ownAccount(member, AGENT, replace); if (!a) return { error: '未找到该账号' }; if (a.kind === 'apikey') return { error: 'API Key 账号无需登录' }; }
  cancelLogin(member);
  const id = randomBytes(9).toString('hex');
  // 先登记再起进程：等的时候又点了一次开始，后来的那次才顶得掉这一次
  const f = { id, member, label, replace, state: 'starting', url: '', error: '', account: '', raw: '', over: false, deadline: 0, dir: '', child: null };
  flows.set(member, f);
  arm(f, START_MS, '无法启动官方登录，请稍后重试。');
  try {
    const dir = f.dir = tempDir(member, id), child = await launcher(member, dir);
    if (f.over) { child.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); return { flow: view(f) }; }
    f.child = child;
    child.stdin.on('error', () => {});
    for (const s of [child.stdout, child.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => onData(f, d)); }
    child.once('error', () => onExit(f, -1));
    child.once('close', (code) => onExit(f, code));
  } catch (e) {
    console.error('[agy] 成员的登录没开始成：', e?.code || e?.name || 'Error');
    end(f, 'failed', e?.code === 'MEMBER_BOX' ? e.message : '无法启动官方登录，请稍后重试。');
  }
  return { flow: view(f) };
}

export const loginStatus = (member) => view(flows.get(member));

/** 贴回授权码，或授权页跳到的整个地址。 */
export function submitCode(member, id, code) {
  const f = mine(member, id);
  if (f?.state !== 'waiting') return { error: '登录已结束，请重新开始。' };
  let text = String(code || '').trim();
  if (/^https:\/\//.test(text)) { try { text = new URL(text).searchParams.get('code') || ''; } catch { text = ''; } }
  if (!/^[A-Za-z0-9_\-./~%+=]{10,2000}$/.test(text)) return { error: '授权码格式不正确，请完整复制授权页面显示的内容。' };
  f.state = 'checking';
  arm(f, CHECK_MS, '验证超时，请重新开始登录。');
  f.child.stdin.end(text + '\n');
  return { flow: view(f) };
}

export function cancelLogin(member, id = '') {
  const f = id ? mine(member, id) : flows.get(member);
  if (f) { end(f, 'cancelled'); clearTimeout(f.timer); flows.delete(member); }
  return { ok: true };
}
export const cancelAllLogins = () => { for (const member of [...flows.keys()]) cancelLogin(member); };
