// 每个号的 CODEX_HOME。本机账号用 CODEX_HOME 或 ~/.codex（与桌面版共用，bridge 不往里写配置）；
// 号池里新加的号放 <号池目录>/homes/<id>/（不放 %TEMP%：会被清理掉、Codex 也拒绝在临时目录下建辅助程序）。

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, cpSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_ID, listAccounts, registryDir } from './accounts.mjs';
import { isPathInside } from '@bridge/core/runtime/http-file.mjs';

export function localHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

export function homesRoot() { return path.join(registryDir(), 'homes'); }
/** 模型中心那个进程的 home（hub/provider.mjs）。 */
export function hubHome() { return path.join(registryDir(), 'hub-home'); }
export function orphansRoot() { return path.join(registryDir(), 'orphans'); }
/** 从别的服务器迁来的成员，旧会话和生成的图片先放在这里（scripts/server/migrate/member/layouts.mjs 按同一个名字放），等他有了自己的号再迁走。没有就回空串。 */
export function movedHome(ownerId) {
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(String(ownerId || ''))) return '';
  const dir = path.join(orphansRoot(), 'moved-' + ownerId);
  return existsSync(dir) ? dir : '';
}

/** 账号的 home（注册表里记的优先，否则按 id 推）。 */
export function homeOf(account) {
  if (!account) return null;
  const id = typeof account === 'string' ? account : account.id;
  if (id === LOCAL_ID) return localHome();
  if (typeof account === 'object' && account.home) return account.home;
  return path.join(homesRoot(), id);
}

/** 服务器这边存着会话记录的全部目录：本机、各号（含登记丢了的）、模型中心、删号留底。moved = 连从别的服务器迁来的成员的也算。 */
export function hostHomes({ moved = false } = {}) {
  const roots = new Set([localHome(), hubHome(), ...listAccounts().map(homeOf)].filter(Boolean).map((h) => path.resolve(h)));
  for (const base of [homesRoot(), orphansRoot()]) {
    try { for (const e of readdirSync(base, { withFileTypes: true })) if (e.isDirectory() && (moved || !e.name.startsWith('moved-'))) roots.add(path.resolve(base, e.name)); } catch {}
  }
  return [...roots];
}
export const ROLLOUT_RE = /^rollout-(\d{4})-(\d{2})-(\d{2})T[\d-]+-([0-9a-f-]{36})\.jsonl(\.zst)?$/i;
/** 完整的线程号。文件名里还有日期：拿半截编号去比「包含」，一个日期就能对上那天的全部记录。 */
export const THREAD_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const idOf = (name) => (ROLLOUT_RE.exec(name)?.[4] || '').toLowerCase();
/** 一棵 sessions 目录下全部的 rollout（含 .zst）。 */
export function allRollouts(root) {
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && ROLLOUT_RE.test(e.name)) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}
/** 其中是这个线程的（编号要完全一样）。 */
export function findRollouts(root, threadId) {
  const id = String(threadId || '').toLowerCase();
  return id ? allRollouts(root).filter((f) => idOf(path.basename(f)) === id) : [];
}
/** 一个 home 里这个线程的全部记录（含归档的）。 */
export const rolloutsIn = (home, threadId) => ['sessions', 'archived_sessions'].flatMap((d) => findRollouts(path.join(home, d), threadId));

/** 服务器这边有没有这个线程的记录。异步找：会话多的服务器上目录很大，不能卡住别的请求。 */
export async function hostHasThread(threadId) {
  const id = String(threadId || '').toLowerCase();
  const hit = async (dir, depth) => {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) if (e.isDirectory() ? depth < 4 && await hit(path.join(dir, e.name), depth + 1) : idOf(e.name) === id) return true;
    return false;
  };
  for (const home of hostHomes({ moved: true })) for (const d of ['sessions', 'archived_sessions']) if (await hit(path.join(home, d), 0)) return true;
  return false;
}

// 新 home 的基线 config.toml。只写 bridge 需要的：凭据存文件（Linux 没有钥匙串）、
// 模型提供方用内置的 openai（所有 home 同名，跨号迁移会话才不报 modelProviderMismatch）。
// features：每个 home 都要开的特性开关（审批桥给的，如 default_mode_request_user_input），键值原样写进 [features]。
export function baselineConfig({ features = {}, kind } = {}) {
  const lines = ['cli_auth_credentials_store = "file"', 'model_provider = "openai"'];
  // 订阅目录的 Astra 默认只有 272K，显式选用目录允许的 872K。API 账号沿用各模型默认值。
  if (kind === 'chatgpt') lines.push('model_context_window = 872000');
  lines.push('');
  const feats = Object.entries(features).filter(([k]) => /^[a-z0-9_]+$/i.test(k));
  if (feats.length) {
    lines.push('[features]');
    for (const [k, v] of feats) lines.push(`${k} = ${typeof v === 'string' ? JSON.stringify(v) : (v ? 'true' : 'false')}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** 建一个新号的 home 并写基线配置；已存在就只补缺的配置文件。 */
export function createHome(id, opts = {}) {
  if (!id || id === LOCAL_ID) throw new Error('本机账号的 home 不由号池创建');
  const home = path.join(homesRoot(), id);
  mkdirSync(home, { recursive: true });
  const cfg = path.join(home, 'config.toml');
  if (!existsSync(cfg)) writeFileSync(cfg, baselineConfig(opts));
  return home;
}

function assertPoolHome(home) {
  if (!home || !isPathInside(path.resolve(home), homesRoot()) || path.resolve(home) === path.resolve(homesRoot())) {
    throw new Error('拒绝操作号池目录以外的 home：' + home);
  }
}

/** 把一个号 home 里的会话记录（rollout）挪到 orphans/<id>/，删号前调：会话的 sidecar 还在，之后可以迁到别的号接着聊。 */
// 归档的会话记录在 archived_sessions/ 下，一起挪
export function stashRollouts(id, home) {
  assertPoolHome(home);
  let dest = null;
  for (const sub of ['sessions', 'archived_sessions']) {
    const src = path.join(home, sub);
    if (!existsSync(src)) continue;
    const to = path.join(orphansRoot(), id, sub);
    mkdirSync(path.dirname(to), { recursive: true });
    if (existsSync(to)) { cpSync(src, to, { recursive: true }); rmSync(src, { recursive: true, force: true }); }
    else {
      try { renameSync(src, to); }
      catch { cpSync(src, to, { recursive: true }); rmSync(src, { recursive: true, force: true }); }
    }
    if (sub === 'sessions') dest = to;
  }
  return dest;
}

export function removeHome(home) {
  assertPoolHome(home);
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** home 里有没有登录凭据（只看文件在不在，不读内容）。 */
export function hasAuthFile(home) {
  return !!home && existsSync(path.join(home, 'auth.json'));
}
const auths = new Map();   // 路径 → { mtimeMs, auth }
/** 这个 home 里的登录文件（按改动时间缓存）；没有、读不出来回 null。 */
export function authIn(home) {
  const file = path.join(home, 'auth.json');
  let st;
  try { st = statSync(file); } catch { return null; }
  const hit = auths.get(file);
  if (hit?.mtimeMs === st.mtimeMs) return hit.auth;
  let auth = null;
  try { auth = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  auths.set(file, { mtimeMs: st.mtimeMs, auth });
  return auth;
}
/** 登录文件是哪一种：'chatgpt' | 'apikey' | ''（没登录、认不出）。 */
export const loginKind = (auth) => (auth?.tokens?.access_token && auth.tokens.refresh_token && auth.auth_mode !== 'apikey' ? 'chatgpt' : auth?.OPENAI_API_KEY ? 'apikey' : '');

/** 号池目录下没登记的 home（登录到一半 bridge 重启留下的），启动时清掉。 */
export function strayHomes(knownIds) {
  const root = homesRoot();
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  const known = new Set(knownIds);
  return names.filter((n) => !known.has(n)).map((n) => path.join(root, n));
}
