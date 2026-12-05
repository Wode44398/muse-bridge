// 本机 agy 没登录时，借号池里一个「本机 agy 托管槽位号」的登录给 agy 进程用（GitHub muse-bridge#10）。
//
// agy 起来先做一次「静默登录」，自己的数据目录里没有登录就回 Authentication required，请求根本到不了号池上游代理。
// 公开版（没配 OAuth 客户端）号池加号走槽位：`agy acp --login` 在 <数据根>/agy/pool-slots/<id> 当家目录登录，
// 凭据落在槽位里，常驻进程看不到——服务器上没登录过 agy 的（Muse 的服务账号），号池里加了号对话照样用不上。
//
// 凭据的样子（2026-12-04 拿真实槽位登录对比得出，Windows agy 1.5.x 与 Linux 一致）：文件凭据模式下
// <gemini 目录>/<应用数据目录>/ 里有
//   antigravity-oauth-token        {token:{access_token, refresh_token, expiry…}, auth_method:"consumer", id_token_email}
//   cache/acp-auth-state.json      {methodId:"oauth-personal"}
//   cache/onboarding.json
// 每个进程只读自己那份：主进程 ~/.gemini/antigravity-cli、桌面版存储 ~/.gemini/antigravity、成员 <--gemini-dir>/antigravity-cli。
// 文件凭据模式：Linux 没有钥匙串时本来就是；Windows / 有钥匙串的要给进程加 SSH_CONNECTION（agy 内置的判断）。
//
// 这里做的：进程的数据目录里没有它自己的登录时，把槽位号的这几份文件拷进去（标记成借来的），进程按文件凭据起。
// 借来的号只是让 agy 过登录、签它自己的控制面请求；推理请求照旧经上游代理按号池选号重签。
// 绝不覆盖真登录：目录里已有不是我们放的凭据文件就不碰；借过之后有人真登录了（refresh token 变了）就认它、撤掉标记。

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listAccountsInternal, getActiveAccount, accountFrozen } from './accounts.mjs';
import { slotDirFor } from './slots.mjs';

export const TOKEN_FILE = 'antigravity-oauth-token';
const AUTH_STATE_FILE = path.join('cache', 'acp-auth-state.json');
const ONBOARDING_FILE = path.join('cache', 'onboarding.json');
const MARKER_FILE = 'bridge-borrowed-login.json';
// 让 agy 走文件凭据：它见到这个变量就认定是 SSH 会话、不碰系统钥匙串
export const FILE_STORE_ENV = { SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22' };

const slotDataDir = (accountId) => {
  const dir = slotDirFor(accountId);
  return dir ? path.join(dir, '.gemini', 'antigravity-cli') : '';
};

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

// 凭据文件的身份：refresh token 的哈希（access token 每小时换，refresh token 不换）
function credentialId(file) {
  const rt = readJson(file)?.token?.refresh_token;
  return typeof rt === 'string' && rt ? createHash('sha256').update(rt).digest('hex').slice(0, 24) : '';
}

/** 能借的槽位号：凭据文件在、像个正常的登录。激活号排第一，其余按池里的顺序；冻结的放最后（只借身份，推理照旧按号池走）。 */
export function borrowCandidates() {
  const active = getActiveAccount()?.id || '';
  const list = listAccountsInternal()
    .filter((a) => a && a.source === 'slot')
    .filter((a) => { const d = slotDataDir(a.id); return d && credentialId(path.join(d, TOKEN_FILE)); });
  const rank = (a) => (accountFrozen(a.id) ? 2 : a.id === active ? 0 : 1);
  return list
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map(({ a }) => ({ accountId: a.id, email: a.email || '' }));
}

export const canBorrow = () => borrowCandidates().length > 0;

/**
 * 这个数据目录现在的登录：'own'（它自己的，可能是文件也可能另在钥匙串里）| 'borrowed'（我们放进去的）| 'none'（目录里没有凭据文件）。
 * 'none' 不等于没登录：Windows / macOS 默认把登录存在系统钥匙串里，要起进程探一下才知道。
 */
export function loginState(dataDir) {
  if (!dataDir) return 'none';
  const token = path.join(dataDir, TOKEN_FILE);
  const marker = path.join(dataDir, MARKER_FILE);
  const mk = readJson(marker);
  if (!existsSync(token)) {
    if (mk) rmSync(marker, { force: true });
    return 'none';
  }
  if (mk && mk.credential && mk.credential === credentialId(token)) return 'borrowed';
  // 借过之后有人在这台机器上真登录了（文件被换成了别的号）：认它，标记作废
  if (mk) rmSync(marker, { force: true });
  return 'own';
}

/** 借的是哪个号（status 展示用）；没借返回 null */
export function borrowedFrom(dataDir) {
  if (loginState(dataDir) !== 'borrowed') return null;
  const mk = readJson(path.join(dataDir, MARKER_FILE));
  return mk ? { accountId: String(mk.accountId || ''), email: String(mk.email || '') } : null;
}

/**
 * 把一个槽位号的登录放进这个数据目录（目录里是它自己的登录时什么都不做，返回 null）。
 * 已经借着、那个号还能借：原样留着（agy 刷新过的 access token 比槽位里的新）。借的号没了就换一个；一个都没有就撤掉借来的。
 * 返回 { accountId, email } 或 null。
 */
export function installBorrowedLogin(dataDir) {
  if (!dataDir) return null;
  const state = loginState(dataDir);
  if (state === 'own') return null;
  const cands = borrowCandidates();
  if (state === 'borrowed') {
    const cur = borrowedFrom(dataDir);
    const keep = cur && cands.find((c) => c.accountId === cur.accountId);
    if (keep) return keep;
  }
  const pick = cands[0];
  if (!pick) {
    releaseBorrowedLogin(dataDir);
    return null;
  }
  const from = slotDataDir(pick.accountId);
  mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  const token = path.join(dataDir, TOKEN_FILE);
  copyFileSync(path.join(from, TOKEN_FILE), token);
  const authState = path.join(from, AUTH_STATE_FILE);
  if (existsSync(authState)) copyFileSync(authState, path.join(dataDir, AUTH_STATE_FILE));
  else writeFileSync(path.join(dataDir, AUTH_STATE_FILE), JSON.stringify({ methodId: 'oauth-personal' }));
  const onboarding = path.join(from, ONBOARDING_FILE);
  if (existsSync(onboarding) && !existsSync(path.join(dataDir, ONBOARDING_FILE))) copyFileSync(onboarding, path.join(dataDir, ONBOARDING_FILE));
  writeFileSync(path.join(dataDir, MARKER_FILE), JSON.stringify({
    accountId: pick.accountId,
    email: pick.email,
    credential: credentialId(token),
    at: new Date().toISOString(),
  }, null, 2), { mode: 0o600 });
  return pick;
}

/** 撤掉借来的登录（只删我们放的；目录里是它自己的登录就不动） */
export function releaseBorrowedLogin(dataDir) {
  if (!dataDir || loginState(dataDir) !== 'borrowed') return false;
  rmSync(path.join(dataDir, TOKEN_FILE), { force: true });
  rmSync(path.join(dataDir, MARKER_FILE), { force: true });
  return true;
}

// ── 槽位登录完成的通知 ──────────────────────────────────────────────────────────
// 槽位目录在登录流程收尾时才落到位（addAccount 之后），进程要等这一刻再按新号重起
const slotReadyListeners = new Set();
export function onSlotLoginReady(fn) {
  slotReadyListeners.add(fn);
  return () => slotReadyListeners.delete(fn);
}
export function emitSlotLoginReady(accountId) {
  for (const fn of slotReadyListeners) {
    try { fn(accountId); } catch {}
  }
}
