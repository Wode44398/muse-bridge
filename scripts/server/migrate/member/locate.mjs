// 在源服务器上找到一个成员的数据都在哪。只读，也不加载服务端的配置模块（那会顺手建目录）。
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { problem } from './pack.mjs';

export const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
/** 只有明确「没有」才算没有（ENOTDIR 是上一层其实是个文件，那底下当然没有）。权限不够、磁盘读错都要停下：当成没有，就会拿一张空表去盖掉真的，或者悄悄少搬一批 */
const missing = (fn, d, file) => { try { return fn(); } catch (e) { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return d; throw problem('UNREADABLE', file + ' 读取失败（' + (e?.code || e?.message || e) + '），已停止'); } };
export const there = file => missing(() => lstatSync(file), null, file);
export const listing = dir => missing(() => readdirSync(dir, { withFileTypes: true }), [], dir);
export const real = file => missing(() => realpathSync.native(file), '', file);
const optional = (file, d) => (there(file) ? missing(() => readJson(file), d, file) : d);
const sha = (s, n) => createHash('sha256').update(s).digest('hex').slice(0, n);
const dirs = dir => listing(dir).filter(e => e.isDirectory()).map(e => e.name);

export function roots({ dataRoot, usersRoot, systemDir, codexHome } = {}) {
  const D = path.resolve(dataRoot || process.env.BRIDGE_DATA_ROOT || path.join(import.meta.dirname, '../../../..'));
  const config = optional(path.join(D, 'config.json'), null);
  if (!config) throw new Error('在 ' + D + ' 没有读到 config.json，请用 --data-root 指定服务端的数据目录');
  const users = path.resolve(usersRoot || process.env.BRIDGE_USERS_ROOT || config.usersRoot || path.join(D, 'users'));
  const legacy = path.join(users, '_system');
  // 账号目录单独挪过的，旧位置里只剩一份过期副本和一张迁出标记
  const system = path.resolve(systemDir || process.env.BRIDGE_SYSTEM_DIR || config.systemDir || optional(path.join(legacy, 'MOVED-TO.json'), {}).to || legacy);
  return { data: D, users, system, codex: path.resolve(codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) };
}

export function member(R, ref) {
  const file = path.join(R.system, 'users.json'), all = readJson(file);
  const hit = Object.entries(all).filter(([k, u]) => u && typeof u === 'object' && (String(u.id || k) === ref || k === ref));
  if (!hit.length) throw new Error('账号库里没有「' + ref + '」');
  if (hit.length > 1) throw new Error('「' + ref + '」对得上不止一个账号，请改用账号 ID');
  const [name, u] = hit[0], id = String(u.id || name);
  if (u.service === true) throw new Error('「' + name + '」是服务账号，不迁移');
  if (!/^[\w.-]{1,64}$/.test(id) || id.startsWith('_')) throw new Error('账号 ID 不合法');
  // 密码哈希、登录会话这些只看一眼就放下，一个字都不往外带
  return { id, name, disabled: u.disabled === true, tier: u.tier === 'user' ? 'user' : 'pro', agents: Array.isArray(u.agents) ? u.agents : null, quota: u.quota || null };
}

/** 不在成员目录里、按账号另放的几处叫什么名字。各自的出处见右边，两台服务器上同一个 ID 算出来一样 */
export const names = id => ({
  safe: /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : 'h-' + sha(id, 24),
  skills: sha(id, 16),                                                                                      // src/member-skills.mjs memberRoot
  agy: (id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'u') + '-' + sha(id, 10),
  kv: 'u-' + (s => (s.length <= 80 ? s : sha(id, 40)))([...id].map(c => (/^[A-Za-z0-9-]$/.test(c) ? c : '_' + c.codePointAt(0).toString(16))).join('')) + '.json',   // src/plugins/page-kv.mjs ownerSlug
});

/** Codex 的两张表读坏了不能当空表：归属台账空了，只剩按文件夹猜，会把别人的会话算成他的；账号表空了，会漏掉整个目录。先看它自己留的备份，都不行就停下 */
function guarded(file, key, what) {
  if (!there(file)) return {};
  for (const f of [file, file + '.bak']) try { const v = readJson(f)[key]; if (v && typeof v === 'object') return v; } catch {}
  throw problem('UNREADABLE', what + ' ' + file + ' 和它的备份都读不出来，请先修好');
}

export function places(R, id) {
  const M = path.join(R.users, id), B = path.join(M, '.bridge'), n = names(id);
  const accounts = path.join(R.data, 'codex');
  // Codex 的会话记录放在当时所用账号的目录里，几个账号都要找
  const homes = [R.codex, ...dirs(path.join(accounts, 'homes')).map(n => path.join(accounts, 'homes', n)), path.join(accounts, 'hub-home'),
    ...Object.values(guarded(path.join(accounts, 'accounts.json'), 'accounts', 'Codex 账号表')).map(a => a?.home).filter(h => typeof h === 'string' && h)].map(h => path.resolve(h));
  // 同一个目录可能有几个名字（~/.codex 是指向号池里某个号的链接）：找文件时只算一次，换算路径时每个写法都要认
  const spelled = [...new Set(homes)].filter(h => real(h)), once = new Map(); for (const h of spelled) if (!once.has(real(h))) once.set(real(h), h);
  return {
    M, B, join: path.join, key: 'u:' + id,
    skills: path.join(R.data, 'extensions/members', n.skills),
    claudeApi: path.join(R.data, 'claude-providers/users', n.safe),
    studio: path.join(R.data, 'studio-providers/users', n.safe),
    agy: path.join(R.data, 'agy/tenants', n.agy, 'antigravity-cli'),
    codexHomes: [...once.values()], codexSpelled: spelled,
    codexOrphans: dirs(path.join(accounts, 'orphans')).map(n => path.join(accounts, 'orphans', n)),
    codexMemory: path.join(accounts, 'memory-preferences'),
    codexOwners: guarded(path.join(accounts, 'threads.json'), 'threads', 'Codex 会话归属台账'),   // 会话归属台账，modules/codex/server/ownership.mjs
    plugins: path.join(R.data, 'plugin-data'),
    kv: n.kv,
    profiles: path.join(R.system, 'profiles.json'),
  };
}

