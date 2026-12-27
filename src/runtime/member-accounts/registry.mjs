// 成员自己的账号台账：<系统目录>/member-accounts/<成员 id>/accounts.json。凭据不在这里（见 vault.mjs）。
//
// 每个函数的第一个参数都是成员 id，没有「全局按账号 id 找」的入口：别人的账号 id 在这里就是不存在。
// 各家共用这一份：多个账号、排序、当前用哪个、冻结、改名、移除，以及两家之间怎么选（自己的 / 服主提供的）。
//
// 形状：{ v, agents: { <agent>: { source, ownToShared, sharedToOwn, autoNext, strategy, active, accounts: [...] } } }
//   source        'own' | 'shared'，没有 = 还没选过
//   ownToShared   自己的用尽后改用服主的；sharedToOwn 反过来。两个都默认关
//   autoNext      自己的一个用尽后换到自己的下一个。默认开（Antigravity 也是，维护者 2026-12-24 定的；Google 没有写明允许轮换几个账号，他自己可以关）
//   strategy      'fill' 用满再换 | 'primary' 排在前面的恢复了就换回去
//   accounts[]    { id, label, kind, plan?, freeze?, addedAt, meta? }；id 全局唯一（额度读数按它分槽）
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { readStore, storeReadOk, writeStore } from '../system-store.mjs';
import { FREEZE_ERR, freezeView, isFrozen, makeFreeze } from '../pool-freeze.mjs';
import { getPolicy } from '../policy.mjs';
import * as vault from './vault.mjs';

export const OWN_AGENTS = Object.freeze(['claude', 'codex', 'agy']);
export const MAX_ACCOUNTS = 20;
const NONE = '未找到该账号';

export const ownEvents = new EventEmitter();   // 'change' ({ member, agent })：台账变了
ownEvents.setMaxListeners(50);

const cache = new Map();   // 成员 id → 台账
const fileOf = (member) => path.join(vault.memberDir(member), 'accounts.json');
const blank = () => ({ v: 1, agents: {} });

function load(member) {
  let doc = cache.get(member);
  if (doc) return doc;
  const file = fileOf(member);
  doc = existsSync(file) ? readStore(file, {}) : blank();
  if (!doc.agents || typeof doc.agents !== 'object') doc.agents = {};
  // 读坏了的不记住：磁盘好了下一次就能读到，写回在那之前会被 writeStore 拒绝
  if (storeReadOk(file) !== false) cache.set(member, doc);
  return doc;
}
function save(member, agent) {
  mkdirSync(vault.memberDir(member), { recursive: true, mode: 0o700 });
  writeStore(fileOf(member), load(member));
  try { ownEvents.emit('change', { member, agent }); } catch (e) { console.error('[member-accounts] change 监听出错：', e?.message || e); }
}

// 没用过这项功能的成员不建目录、不写文件：读的时候给一份空的，改的时候才落盘
function slot(member, agent, { create = false } = {}) {
  if (!OWN_AGENTS.includes(agent)) throw new Error('不认识的 agent');
  const doc = load(member);
  const cur = doc.agents[agent];
  if (cur) { if (!Array.isArray(cur.accounts)) cur.accounts = []; return cur; }
  const s = { accounts: [] };
  if (create) doc.agents[agent] = s;
  return s;
}

const usable = (a) => !isFrozen(a);
const find = (s, id) => s.accounts.find((a) => a.id === id) || null;
const activeOf = (s) => find(s, s.active) || s.accounts.find(usable) || s.accounts[0] || null;

/** 列表（按顺序），不含任何凭据。没有 = 空数组。 */
export function ownAccounts(member, agent) {
  if (!member) return [];
  const s = slot(member, agent), active = activeOf(s);
  return s.accounts.map((a) => ({
    id: a.id, label: a.label, kind: a.kind, plan: a.plan || '', addedAt: a.addedAt || 0, meta: { ...(a.meta || {}) },
    active: a === active, broken: !vault.has(member, a.id), ...freezeView(a),
  }));
}
export function ownAccount(member, agent, id) { return ownAccounts(member, agent).find((a) => a.id === id) || null; }
/** 能选的（没冻结、凭据还在），顺序不变。 */
export const usableOwn = (member, agent) => ownAccounts(member, agent).filter((a) => !a.frozen && !a.broken);
export const hasOwn = (member, agent) => !!member && slot(member, agent).accounts.length > 0;

/** 各家的登录各归哪个放行开关管（policy.member）：条款不同，分开开关。 */
export const LOGIN_GRANTS = Object.freeze({ claude: 'ownAccounts', codex: 'ownChatgpt', agy: 'ownGoogle' });
/** 这一种账号归哪个开关管。API Key 和他在别处自己填的 Key 归同一个（Claude 这里只有登录，Key 在模型服务里）。 */
export const grantOf = (agent, kind) => (kind === 'apikey' && agent !== 'claude' ? 'ownKeys' : LOGIN_GRANTS[agent]);
/** 他名下有没有归某个开关管的账号。 */
export const holdsUnder = (member, grant) => !!member && OWN_AGENTS.some((g) => slot(member, g).accounts.some((a) => grantOf(g, a.kind) === grant));

/** 凭据明文。只在起他自己的进程前取，不缓存、不外传。别人的 id / 解不开 / 服主关了这项功能 → null。 */
export function ownSecret(member, agent, id) {
  const a = find(slot(member, agent), id);
  return a && getPolicy().member[grantOf(agent, a.kind)] ? vault.open(member, id) : null;
}
/** 官方程序自己续了期，把新的那份存回来。账号已经移除就不存。不是他动的手，不当作台账变了。 */
export function renewOwnSecret(member, agent, id, secret) {
  if (!find(slot(member, agent), id)) return false;
  vault.seal(member, id, secret);
  return true;
}

const cleanLabel = (v, fallback) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) || fallback;

export function addOwn(member, agent, { label = '', kind = 'token', secret, plan = '', meta } = {}) {
  if (!secret) return { error: '没有收到凭据' };
  const s = slot(member, agent, { create: true });
  if (s.accounts.length >= MAX_ACCOUNTS) return { error: `最多添加 ${MAX_ACCOUNTS} 个账号` };
  const id = 'o-' + randomBytes(8).toString('hex');
  vault.seal(member, id, secret);
  s.accounts.push({ id, label: cleanLabel(label, '账号 ' + (s.accounts.length + 1)), kind, ...(plan ? { plan } : {}), addedAt: Date.now(), ...(meta ? { meta } : {}) });
  if (!s.active) s.active = id;
  save(member, agent);
  return { ok: true, id, first: s.accounts.length === 1 };
}

/** 换一份凭据（重新登录同一个账号）：位置、名字、设置都不动。 */
export function replaceOwnSecret(member, agent, id, secret, { meta } = {}) {
  const a = find(slot(member, agent), id);
  if (!a) return { error: NONE };
  vault.seal(member, id, secret);
  if (meta) a.meta = meta;
  a.renewedAt = Date.now();
  save(member, agent);
  return { ok: true };
}

export function updateOwn(member, agent, id, { label, plan } = {}) {
  const a = find(slot(member, agent), id);
  if (!a) return { error: NONE };
  if (typeof label === 'string') a.label = cleanLabel(label, a.label);
  if (typeof plan === 'string') { if (plan) a.plan = plan; else delete a.plan; }
  save(member, agent);
  return { ok: true };
}

export function moveOwn(member, agent, id, delta) {
  const s = slot(member, agent);
  const i = s.accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: NONE };
  const j = i + (delta < 0 ? -1 : 1);
  if (!delta || j < 0 || j >= s.accounts.length) return { ok: true };
  [s.accounts[i], s.accounts[j]] = [s.accounts[j], s.accounts[i]];
  save(member, agent);
  return { ok: true };
}

/** 设为当前。quiet = 用尽时自动换的，不是他点的。 */
export function setActiveOwn(member, agent, id) {
  const s = slot(member, agent), a = find(s, id);
  if (!a) return { error: NONE };
  if (isFrozen(a)) return { error: FREEZE_ERR.frozenActive };
  if (s.active === id) return { ok: true, active: id };
  s.active = id;
  save(member, agent);
  return { ok: true, active: id };
}

export function freezeOwn(member, agent, id, { frozen, forMs = 0 } = {}) {
  const s = slot(member, agent), a = find(s, id);
  if (!a) return { error: NONE };
  if (!frozen) { delete a.freeze; save(member, agent); return { ok: true, frozen: false }; }
  const wasActive = activeOf(s) === a;
  a.freeze = makeFreeze(forMs);
  // 自己的号可以全冻上（那时就没有自己的可用，按他选的来源处理），当前号换到第一个没冻结的
  const next = wasActive ? s.accounts.find(usable) : null;
  if (next) s.active = next.id;
  save(member, agent);
  return { ok: true, frozen: true, until: a.freeze.until, ...(next ? { switchedTo: next.id } : {}) };
}

export function removeOwn(member, agent, id) {
  const s = slot(member, agent);
  const i = s.accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: NONE };
  // 先删凭据再删台账：中间断了留下的是一条「需要重新登录」，不是一份没人认领的凭据
  vault.drop(member, id);
  s.accounts.splice(i, 1);
  if (s.active === id) { const next = s.accounts.find(usable) || s.accounts[0]; if (next) s.active = next.id; else delete s.active; }
  save(member, agent);
  return { ok: true };
}

const SOURCES = ['own', 'shared'], STRATEGIES = ['fill', 'primary'];
/** 用谁的、用尽了怎么办。chosen = 他自己选过来源没有。 */
export function ownPrefs(member, agent) {
  const s = member ? slot(member, agent) : {};
  return {
    source: SOURCES.includes(s.source) ? s.source : '', ownToShared: s.ownToShared === true, sharedToOwn: s.sharedToOwn === true,
    autoNext: s.autoNext ?? true, strategy: STRATEGIES.includes(s.strategy) ? s.strategy : 'fill',
  };
}
export function setOwnPrefs(member, agent, patch = {}) {
  const s = slot(member, agent, { create: true });
  if (SOURCES.includes(patch.source)) s.source = patch.source;
  if (STRATEGIES.includes(patch.strategy)) s.strategy = patch.strategy;
  for (const k of ['ownToShared', 'sharedToOwn', 'autoNext']) if (typeof patch[k] === 'boolean') s[k] = patch[k];
  save(member, agent);
  return { ok: true, prefs: ownPrefs(member, agent) };
}

/** 账号删除（不论数据是删还是归档）：凭据、盐、台账一起删。 */
export function dropMember(member) {
  const had = cache.has(member) || existsSync(vault.memberDir(member));
  const ids = had ? OWN_AGENTS.flatMap((g) => slot(member, g).accounts.map((a) => a.id)) : [];
  cache.delete(member);
  vault.dropAll(member);
  return ids;
}

/** 凭据库里存着东西的成员（id）：自己登录的账号，或自己那份模型中心的 Key（model-hub/registry.mjs 也存在这里）。 */
export const membersHolding = () => vault.members().filter(vault.holds);
export const membersWithOwn = () => membersHolding().length;
/** 所有成员的凭据一起删（连同模型中心的 Key）：沙箱关掉以后，有命令行的成员读得到服务器上的文件，留着就等于交出去。 */
export function dropAllMembers() {
  const ids = [];
  for (const m of vault.members()) ids.push(...dropMember(m));
  return ids;
}

export function _resetRegistryForTest() { cache.clear(); }
