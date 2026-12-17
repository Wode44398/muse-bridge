// 每个号的 CODEX_HOME。本机账号用 CODEX_HOME 或 ~/.codex（与桌面版共用，bridge 不往里写配置）；
// 号池里新加的号放 <号池目录>/homes/<id>/（不放 %TEMP%：会被清理掉、Codex 也拒绝在临时目录下建辅助程序）。

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_ID, registryDir } from './accounts.mjs';
import { isPathInside } from '@bridge/core/runtime/http-file.mjs';

export function localHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

export function homesRoot() { return path.join(registryDir(), 'homes'); }
export function orphansRoot() { return path.join(registryDir(), 'orphans'); }

/** 账号的 home（注册表里记的优先，否则按 id 推）。 */
export function homeOf(account) {
  if (!account) return null;
  const id = typeof account === 'string' ? account : account.id;
  if (id === LOCAL_ID) return localHome();
  if (typeof account === 'object' && account.home) return account.home;
  return path.join(homesRoot(), id);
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

/** 号池目录下没登记的 home（登录到一半 bridge 重启留下的），启动时清掉。 */
export function strayHomes(knownIds) {
  const root = homesRoot();
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  const known = new Set(knownIds);
  return names.filter((n) => !known.has(n)).map((n) => path.join(root, n));
}
