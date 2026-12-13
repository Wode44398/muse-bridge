// 连接器的 OAuth 台账（数据根 connector/oauth.json）：登记过的客户端（动态注册）、授权（谁、给了哪个客户端、什么范围）、
// 访问令牌与刷新令牌。令牌只存 SHA-256；明文只在签发那一下返回给客户端。授权码只在内存里（10 分钟、一次性）。
//
// 一条授权 = 一个人把 bridge 授给一个客户端一次。访问令牌 1 小时，刷新令牌每用一次换一张（旧的留 5 分钟宽限，
// 容得下对方并发刷新），30 天不用就作废。吊销授权 = 它名下的令牌全部失效。
// 主机的授权绑主令牌指纹（换主令牌全废，同 agent 密钥）；成员的授权在账号停用 / 删除后失效。

import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readJson, writeJson } from '../jsonfile.mjs';
import { connectorDir } from './settings.mjs';

export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;
const REFRESH_GRACE_MS = 5 * 60 * 1000;
const CLIENT_IDLE_MS = 30 * 24 * 60 * 60 * 1000;   // 动态注册的客户端：没有授权、这么久没用就清掉
const MAX_CLIENTS = 1000;
const MAX_GRANTS_PER_OWNER = 50;
const MAX_MANUAL_PER_OWNER = 20;
const USE_WRITE_EVERY = 10 * 60 * 1000;            // 「最近使用」最多这么久落一次盘

export const SCOPES = Object.freeze(['bridge', 'full']);
export const TOKEN_PREFIX = Object.freeze({ access: 'bca_', refresh: 'bcr_', code: 'bcc_', client: 'bcl_', secret: 'bcs_' });

const file = () => path.join(connectorDir(), 'oauth.json');
export const hashToken = (t) => createHash('sha256').update(String(t)).digest('hex');
const rand = (n = 32) => randomBytes(n).toString('base64url');
export const sameSecret = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

let db = null;
function load() {
  if (db) return db;
  const raw = readJson(file(), {});
  db = {
    clients: raw.clients && typeof raw.clients === 'object' ? raw.clients : {},
    grants: raw.grants && typeof raw.grants === 'object' ? raw.grants : {},
    access: raw.access && typeof raw.access === 'object' ? raw.access : {},
  };
  prune(db);
  return db;
}
function save() { writeJson(file(), db, 0); }

// 主令牌指纹（server.mjs createAuth 的 gen）：由插件挂载时注入。测试可以不设（空串 = 不比对）。
let adminGenOf = () => '';
export function setAdminGen(fn) { adminGenOf = typeof fn === 'function' ? fn : () => String(fn || ''); }
// 成员账号还在不在（插件挂载时注入 userIdentity）；没注入时只认主机
let userAlive = () => false;
export function setUserCheck(fn) { userAlive = typeof fn === 'function' ? fn : () => false; }

function ownerAlive(g) {
  if (!g) return false;
  if (g.owner === 'admin') { const gen = adminGenOf(); return !gen || !g.gen || g.gen === gen; }
  if (String(g.owner).startsWith('u:')) return !!userAlive(String(g.owner).slice(2));
  return false;
}

function prune(d, now = Date.now()) {
  let changed = false;
  for (const [h, a] of Object.entries(d.access)) {
    if (!a || a.exp <= now || !d.grants[a.grant]) { delete d.access[h]; changed = true; }
  }
  for (const [id, g] of Object.entries(d.grants)) {
    if (!g || !g.refresh || g.refresh.exp <= now) { delete d.grants[id]; changed = true; }
  }
  const used = new Set(Object.values(d.grants).map((g) => g.clientId));
  const ids = Object.keys(d.clients);
  // 手动登记的不按闲置清（用户自己在设置里登记、自己删）；只清动态注册的
  for (const id of ids) {
    const c = d.clients[id];
    if (!c) { delete d.clients[id]; changed = true; continue; }
    if (c.kind === 'manual') continue;
    if (!used.has(id) && now - (c.lastUsedAt || c.createdAt || 0) > CLIENT_IDLE_MS) { delete d.clients[id]; changed = true; }
  }
  const dcr = () => Object.values(d.clients).filter((c) => c.kind !== 'manual');
  const left = dcr().filter((c) => !used.has(c.id)).sort((a, b) => (a.lastUsedAt || a.createdAt) - (b.lastUsedAt || b.createdAt));
  while (dcr().length > MAX_CLIENTS && left.length) { delete d.clients[left.shift().id]; changed = true; }
  return changed;
}

// ── 客户端（动态注册，RFC 7591）──────────────────────────────────────────────
/**
 * meta：已校验过的注册请求（clients.mjs validateRegistration）。返回 { client, secret }（secret 只在机密客户端时有，只此一次）。
 */
export function registerClient(meta, now = Date.now()) {
  const d = load();
  prune(d, now);
  const id = TOKEN_PREFIX.client + rand(16);
  const confidential = meta.authMethod && meta.authMethod !== 'none';
  const secret = confidential ? TOKEN_PREFIX.secret + rand(32) : '';
  const client = {
    id, kind: 'dcr', name: meta.name || '', uri: meta.uri || '', redirectUris: meta.redirectUris.slice(0, 10),
    authMethod: meta.authMethod || 'none', scope: meta.scope || '', createdAt: now, lastUsedAt: now,
    ...(secret ? { secretHash: hashToken(secret) } : {}),
  };
  d.clients[id] = client;
  save();
  return { client, secret };
}
export function getClient(id) {
  const c = load().clients[String(id || '')];
  return c || null;
}

// ── 手动登记的客户端 ──────────────────────────────────────────────────────────
// 给不会自己登记的客户端（如 Muse：添加连接器时要用户填「客户端编号」）：用户在 设置 › Agent 接入 › 连接器 里登记，
// 把编号填到对方那边。跳回地址可以登记时写明；不写就在第一次授权、用户在授权页 / bridge 里点允许时固定下来（之后只认它）。
// 登记的人就是这个客户端唯一能授权的身份：编号外泄了，别人拿它发起的授权也只会推到登记人这里确认。
const pubManual = (c, grants) => ({
  id: c.id, name: c.name || '', owner: c.owner || 'admin', redirectUris: [...(c.redirectUris || [])], hasSecret: !!c.secretHash,
  createdAt: c.createdAt, lastUsedAt: c.lastUsedAt || 0, grants: grants.filter((g) => g.clientId === c.id).length,
});
/** meta：{ owner, name, redirectUris: string[]（已校验，可空）, secret: bool }。返回 { client, secret }。 */
export function createManualClient({ owner, name, redirectUris = [], secret = false }, now = Date.now()) {
  const d = load();
  prune(d, now);
  const mine = Object.values(d.clients).filter((c) => c.kind === 'manual' && c.owner === owner);
  if (mine.length >= MAX_MANUAL_PER_OWNER) { const e = new Error(`每个身份最多登记 ${MAX_MANUAL_PER_OWNER} 个客户端，先删掉不用的`); e.status = 409; throw e; }
  const id = TOKEN_PREFIX.client + rand(16);
  const plain = secret ? TOKEN_PREFIX.secret + rand(32) : '';
  const client = {
    id, kind: 'manual', owner, name: String(name || '').slice(0, 60), uri: '', redirectUris: redirectUris.slice(0, 10),
    authMethod: plain ? 'client_secret_post' : 'none', scope: '', createdAt: now, lastUsedAt: 0,
    ...(plain ? { secretHash: hashToken(plain) } : {}),
  };
  d.clients[id] = client;
  save();
  return { client: pubManual(client, []), secret: plain };
}
/** owner 给了就只列它的；不给 = 全部（主机看）。 */
export function listManualClients(owner = '') {
  const d = load();
  const grants = Object.values(d.grants);
  return Object.values(d.clients).filter((c) => c.kind === 'manual' && (!owner || c.owner === owner))
    .sort((a, b) => b.createdAt - a.createdAt).map((c) => pubManual(c, grants));
}
/** 删除手动登记的客户端，连同它名下的授权（令牌立刻失效）。返回删掉的授权 id 列表，没有这个客户端回 null。 */
export function deleteManualClient(id, owner = '') {
  const d = load();
  const c = d.clients[String(id || '')];
  if (!c || c.kind !== 'manual' || (owner && c.owner !== owner)) return null;
  const dropped = Object.values(d.grants).filter((g) => g.clientId === c.id).map((g) => g.id);
  for (const gid of dropped) dropGrant(d, gid);
  delete d.clients[c.id];
  save();
  return { owner: c.owner, grants: dropped };
}
/**
 * 第一次授权时固定跳回地址：还没登记地址的手动客户端记下这一个；已经有地址的要对得上。
 * 返回 true = 可以签授权码。
 */
export function bindManualRedirect(id, uri) {
  const d = load();
  const c = d.clients[String(id || '')];
  if (!c || c.kind !== 'manual') return false;
  if (c.redirectUris && c.redirectUris.length) return c.redirectUris.includes(uri);
  c.redirectUris = [String(uri)];
  save();
  return true;
}
/** 机密客户端在令牌端点出示的密钥对不对（公开客户端恒真）。 */
export function clientSecretOk(client, secret) {
  if (!client) return false;
  if (!client.secretHash) return true;
  return !!secret && sameSecret(hashToken(secret), client.secretHash);
}

// ── 授权码（内存，一次性）─────────────────────────────────────────────────────
const codes = new Map();   // hash → { …, exp }
export function issueCode(info, now = Date.now()) {
  for (const [k, v] of codes) if (v.exp <= now) codes.delete(k);
  const code = TOKEN_PREFIX.code + rand(32);
  codes.set(hashToken(code), { ...info, exp: now + CODE_TTL_MS, used: false });
  return code;
}
/** 取出授权码（只能取一次）。已经用过的再来一次：撤掉当初换出来的那条授权（RFC 6749 4.1.2：重放即视为泄露）。 */
export function takeCode(code, now = Date.now()) {
  const k = hashToken(code);
  const v = codes.get(k);
  if (!v) return { error: 'invalid_grant', why: '授权码不对或已过期' };
  if (v.used) {
    if (v.grantId) revokeGrant(v.grantId);
    codes.delete(k);
    return { error: 'invalid_grant', why: '授权码已经用过' };
  }
  if (v.exp <= now) { codes.delete(k); return { error: 'invalid_grant', why: '授权码已过期' }; }
  v.used = true;
  return { info: v, mark: (grantId) => { v.grantId = grantId; } };
}

// ── 授权与令牌 ──────────────────────────────────────────────────────────────
const pubGrant = (g) => ({
  id: g.id, owner: g.owner, clientId: g.clientId, clientName: g.clientName || '', clientHost: g.clientHost || '',
  redirectHost: g.redirectHost || '', scope: g.scope, via: g.via || 'oauth', createdAt: g.createdAt, lastUsedAt: g.lastUsedAt || 0,
  device: g.device || '',
});

function mint(d, g, now) {
  const access = TOKEN_PREFIX.access + rand(32);
  const refresh = TOKEN_PREFIX.refresh + rand(32);
  d.access[hashToken(access)] = { grant: g.id, exp: now + ACCESS_TTL_MS };
  g.refresh = { hash: hashToken(refresh), exp: now + REFRESH_IDLE_MS };
  return { access, refresh, expiresIn: Math.floor(ACCESS_TTL_MS / 1000), scope: g.scope };
}

/**
 * 新建一条授权并签发第一对令牌。owner = 身份 key（'admin' / 'u:<账号 id>'）。
 * 同一个人名下的授权有上限：满了先挤掉最久没用的那条（客户端反复重连会一条条攒下来）。
 */
export function createGrant({ owner, clientId, clientName = '', clientHost = '', redirectHost = '', scope = 'bridge', via = 'oauth' }, now = Date.now()) {
  const d = load();
  prune(d, now);
  const mine = Object.values(d.grants).filter((g) => g.owner === owner).sort((a, b) => (a.lastUsedAt || a.createdAt) - (b.lastUsedAt || b.createdAt));
  while (mine.length >= MAX_GRANTS_PER_OWNER) dropGrant(d, mine.shift().id);
  const g = {
    id: randomBytes(6).toString('hex'), owner, clientId, clientName: String(clientName).slice(0, 120), clientHost: String(clientHost).slice(0, 200),
    redirectHost: String(redirectHost).slice(0, 200), scope: SCOPES.includes(scope) ? scope : 'bridge', via,
    gen: owner === 'admin' ? adminGenOf() : '', createdAt: now, lastUsedAt: now, recent: [],
  };
  d.grants[g.id] = g;
  if (d.clients[clientId]) d.clients[clientId].lastUsedAt = now;
  const tokens = mint(d, g, now);
  save();
  return { grant: pubGrant(g), tokens };
}

/** 刷新：换一张新的访问令牌与刷新令牌。错误一律 invalid_grant（RFC 6749 5.2，客户端据此要求用户重新授权）。 */
export function refreshGrant(refreshToken, clientId, now = Date.now()) {
  const d = load();
  const h = hashToken(refreshToken);
  const g = Object.values(d.grants).find((x) => x.refresh && (x.refresh.hash === h || (x.recent || []).some((r) => r.hash === h && r.until > now)));
  if (!g || g.refresh.exp <= now) return { error: 'invalid_grant', why: '刷新令牌不对、已过期或已被吊销' };
  if (g.clientId !== clientId) return { error: 'invalid_grant', why: '刷新令牌不属于这个客户端' };
  if (!ownerAlive(g)) { dropGrant(d, g.id); save(); return { error: 'invalid_grant', why: '授权人的登录已失效' }; }
  g.recent = [...(g.recent || []).filter((r) => r.until > now), { hash: g.refresh.hash, until: now + REFRESH_GRACE_MS }].slice(-3);
  g.lastUsedAt = now;
  const tokens = mint(d, g, now);
  save();
  return { grant: pubGrant(g), tokens };
}

/** 访问令牌 → 授权（失效 / 不认识回 null）。顺手记「最近使用」。 */
export function resolveAccess(token, now = Date.now()) {
  if (!token || !String(token).startsWith(TOKEN_PREFIX.access)) return null;
  const d = load();
  const a = d.access[hashToken(token)];
  if (!a || a.exp <= now) return null;
  const g = d.grants[a.grant];
  if (!g) return null;
  if (!ownerAlive(g)) { dropGrant(d, g.id); save(); return null; }
  if (now - (g.lastUsedAt || 0) > USE_WRITE_EVERY) { g.lastUsedAt = now; save(); }
  return pubGrant(g);
}

function dropGrant(d, id) {
  if (!d.grants[id]) return false;
  delete d.grants[id];
  for (const [h, a] of Object.entries(d.access)) if (a.grant === id) delete d.access[h];
  return true;
}

/** 吊销一条授权（owner 给了就只认自己名下的）。返回是否吊销了。 */
export function revokeGrant(id, owner = '') {
  const d = load();
  const g = d.grants[String(id || '')];
  if (!g || (owner && g.owner !== owner)) return false;
  dropGrant(d, g.id);
  save();
  return true;
}
/** RFC 7009：不管认不认识都算成功。刷新令牌 → 整条授权；访问令牌 → 只撤这一张。 */
export function revokeToken(token) {
  const d = load();
  const h = hashToken(token);
  if (d.access[h]) { delete d.access[h]; save(); return true; }
  const g = Object.values(d.grants).find((x) => x.refresh && x.refresh.hash === h);
  if (g) { dropGrant(d, g.id); save(); return true; }
  return false;
}
export function revokeAllOf(owner) {
  const d = load();
  let n = 0;
  for (const g of Object.values(d.grants)) if (g.owner === owner && dropGrant(d, g.id)) n++;
  if (n) save();
  return n;
}

export function listGrants(owner = '') {
  const d = load();
  if (prune(d)) save();
  return Object.values(d.grants).filter((g) => !owner || g.owner === owner).filter(ownerAlive).map(pubGrant)
    .sort((a, b) => (b.lastUsedAt || b.createdAt) - (a.lastUsedAt || a.createdAt));
}
export function getGrant(id) { const g = load().grants[String(id || '')]; return g ? pubGrant(g) : null; }

/** 这条授权的设备工具默认连哪台（设备工具的 use= 改它）。 */
export function setGrantDevice(id, device) {
  const d = load();
  const g = d.grants[String(id || '')];
  if (!g) return false;
  g.device = String(device || '').slice(0, 120);
  save();
  return true;
}
/** 授权的范围随设置收窄（关掉「允许完全访问」后，已有的完全访问授权按 bridge 档用，不改台账，重新打开即恢复）。 */
export function effectiveScope(grant, settings) {
  if (!grant) return 'bridge';
  if (grant.scope === 'full' && settings && settings.allowFull !== false && grant.owner === 'admin') return 'full';
  return 'bridge';
}

export function _resetGrantsForTest() { db = null; codes.clear(); adminGenOf = () => ''; userAlive = () => false; }
