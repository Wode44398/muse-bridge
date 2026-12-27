// 成员登录自己的 Claude 账号：在他的沙箱里跑官方的 claude setup-token，把官方授权页的地址给他，他在自己的浏览器里同意，
// 再把页面给的授权码贴回来。授权由官方程序自己完成（PKCE 的另一半只在那个进程里），这里只负责递网址、递授权码、收下令牌。
//
// 官方程序要一个终端才肯跑；终端开得够宽，网址与令牌不会被折行。它的配置目录是一次性的（内存盘上），登录完连目录一起删。
// 输出里有令牌：任何一段都不进日志、不进报错。
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { claudeCliPath } from '../claude-cli.mjs';
import { clearAuthHold } from '../account-router.mjs';
import { boxCommand, memberRunDir, readyBox, trackMemberProcess } from '../member-box.mjs';
import { addOwn, ownAccount, replaceOwnSecret } from './registry.mjs';

const START_MS = 60_000, CODE_MS = 10 * 60_000, CHECK_MS = 60_000, KEEP_MS = 5 * 60_000;
const COLS = 500;
const TOKEN_RE = /sk-ant-oat\d{2}-[A-Za-z0-9_-]{40,}(?=[^A-Za-z0-9_-])/;   // 输出一段一段来：后面还没有别的字符的可能只有半截
const AUTH_HOSTS = new Set(['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com']);

const flows = new Map();   // 成员 → 流程（一人同时一条）

const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ' ').replace(/\x1b[@-_]/g, '');
/**
 * 官方授权页的地址，只认官方的几个域名——这个地址会在他的浏览器里打开。
 * 参数有两种写法：连得上时先登记再给短地址（?I…），连不上时把参数全写在地址里；两种都收。
 * 输出是一段一段来的，后面还没有结束标记的可能只有半截，等下一段。
 */
export function authorizeUrl(raw) {
  for (const m of raw.matchAll(/https:\/\/[^\s\x07\x1b"'<>]+(?=[\s\x07\x1b])/g)) {
    try {
      const u = new URL(m[0]);
      if (AUTH_HOSTS.has(u.host) && !u.username && /\/oauth\/authorize$/.test(u.pathname) && u.search.length > 8) return u.href;
    } catch {}
  }
  return '';
}
const lifetime = (text) => {
  const m = /valid for\s+(\d+)\s*(day|month|year)/i.exec(text);
  return m ? Number(m[1]) * { day: 1, month: 30, year: 365 }[m[2].toLowerCase()] * 86400_000 : 0;
};

const view = (f) => (f ? { id: f.id, state: f.state, url: f.state === 'waiting' ? f.url : '', error: f.error, account: f.account, deadline: f.deadline } : null);
const mine = (member, id) => { const f = flows.get(member); return f && f.id === id ? f : null; };

function end(f, state, error = '') {
  if (f.over) return;
  f.over = true;
  f.state = state; f.error = error; f.raw = ''; f.url = '';
  clearTimeout(f.timer);
  try { f.pty?.kill('SIGKILL'); } catch {}
  f.release?.();
  if (f.dir) try { rmSync(f.dir, { recursive: true, force: true }); } catch {}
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
  if (f.over) return;
  f.raw = (f.raw + d).slice(-200_000);
  if (f.state === 'starting') {
    const url = authorizeUrl(f.raw);
    if (!url) return;
    f.url = url; f.state = 'waiting'; f.raw = '';
    arm(f, CODE_MS, '登录已超时，请重新开始。');
    return;
  }
  if (f.state !== 'checking') return;
  const text = strip(f.raw);
  const token = TOKEN_RE.exec(text)?.[0];
  if (token) {
    const ttl = lifetime(text);
    const meta = ttl ? { expiresAt: Date.now() + ttl } : undefined;
    const r = f.replace ? replaceOwnSecret(f.member, 'claude', f.replace, { token }, { meta }) : addOwn(f.member, 'claude', { label: f.label, kind: 'login', secret: { token }, meta });
    f.account = r.id || f.replace || '';
    if (f.replace && !r.error) clearAuthHold(f.replace);
    end(f, r.error ? 'failed' : 'done', r.error || '');
    return;
  }
  // 官方程序的原话是英文，内容只有「授权码不对 / 已过期」几种：统一说成要重新来一次
  if (/OAuth error|Press Enter to retry|wasn't accepted|Invalid code/i.test(text)) end(f, 'failed', '授权码无效或已过期，请重新开始登录。');
}

/** 开始登录。replace = 给已有的账号重新登录（位置、名字不动）。返回流程视图，网址稍后由 loginStatus 给。 */
export async function startClaudeLogin(member, { label = '', replace = '' } = {}) {
  if (replace && !ownAccount(member, 'claude', replace)) return { error: '未找到该账号' };
  const cli = claudeCliPath();
  if (!cli) return { error: 'Claude Code 尚未就绪，请稍后重试。' };
  cancelClaudeLogin(member);
  const id = randomBytes(9).toString('hex');
  // 先登记再等网络：等的时候又点了一次开始，后来的那次才顶得掉这一次
  const f = { id, member, label, replace, state: 'starting', url: '', error: '', account: '', raw: '', over: false, deadline: 0, dir: '' };
  flows.set(member, f);
  arm(f, START_MS, '无法启动官方登录，请稍后重试。');
  try {
    const net = await readyBox(member);
    if (f.over || flows.get(member) !== f) return { flow: view(f) };
    f.dir = memberRunDir(member, 'login-' + id);
    const cmd = boxCommand(member, cli, ['setup-token'], { net: true, tty: true, programs: [path.dirname(cli)], binds: [[f.dir, f.dir]], env: { TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: f.dir, HOME: f.dir } });
    const { spawn } = createRequire(import.meta.url)('node-pty');
    f.pty = spawn(cmd.file, cmd.args, { name: 'xterm-256color', cols: COLS, rows: 60, cwd: cmd.cwd, env: cmd.env });
    f.release = trackMemberProcess(member, () => end(f, 'failed', '登录已中止。'), net);
    f.pty.onData((d) => onData(f, d));
    f.pty.onExit(() => end(f, 'failed', f.state === 'starting' ? '无法启动官方登录，请稍后重试。' : '登录已中止，请重新开始。'));
  } catch (e) {
    console.error('[member-accounts] 登录进程没起来：', e?.message || e);
    end(f, 'failed', '无法启动官方登录，请稍后重试。');
  }
  return { flow: view(f) };
}

export const claudeLoginStatus = (member) => view(flows.get(member));

/** 贴回授权码。只收可打印字符：它会原样敲进官方程序的终端。 */
export function submitClaudeCode(member, id, code) {
  const f = mine(member, id);
  if (!f || f.state !== 'waiting') return { error: '登录已结束，请重新开始。' };
  const text = String(code || '').trim();
  if (!/^[A-Za-z0-9_\-#.~%=&]{8,2000}$/.test(text)) return { error: '授权码格式不正确，请完整复制授权页面显示的内容。' };
  f.state = 'checking'; f.raw = '';
  arm(f, CHECK_MS, '验证超时，请重新开始登录。');
  f.pty.write(text);
  // 先把字敲完再回车：同一次写进去的回车会被当成粘贴内容的一部分
  setTimeout(() => { if (!f.over) f.pty.write('\r'); }, 300);
  return { flow: view(f) };
}

export const cancelAllClaudeLogins = () => { for (const member of [...flows.keys()]) cancelClaudeLogin(member); };
export function cancelClaudeLogin(member, id = '') {
  const f = id ? mine(member, id) : flows.get(member);
  if (f) { end(f, 'cancelled'); flows.delete(member); clearTimeout(f.timer); }
  return { ok: true };
}
