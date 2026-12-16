// Antigravity 订阅号池注册表与路由设置持久化。
// 数据落在数据根 agy/accounts.json，与核心 config.json 解耦，测试实例换 DATA_ROOT 天然隔离。
// 首次启动自动播种一个 source:'local' 的「默认账号」（无 refreshToken，沿用本机 agy 系统钥匙串登录态），
// 保证未添加多号时行为与原先完全一致。
// 冻结（freeze: { at, until }，口径见核心 runtime/pool-freeze.mjs）：冻结的号不接新请求、路由不选它，到点自动解冻。
// 激活号恒不冻结——路由关着时上游代理直接用激活号，靠这一条保证冻结的号一个请求都不接；冻结激活号时当场换到第一个没冻结的号。

import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import { FREEZE_ERR, freezeView, isFrozen, makeFreeze, normFreeze } from '@bridge/core/runtime/pool-freeze.mjs';

export const MANUAL_PLANS = Object.freeze(['free', 'pro', 'ultra']);
export const STRATEGIES = Object.freeze(['smart', 'fill', 'primary']);

const DEFAULT_ROUTER = Object.freeze({ enabled: false, strategy: 'smart', seamless: true });

let storeFile = path.join(DATA_ROOT, 'agy', 'accounts.json');
let accounts = [];
let activeId = '';
let routerCfg = { ...DEFAULT_ROUTER };
const routerListeners = new Set();
// 本机 agy 没登录、常驻进程借了号池里一个槽位号的登录（borrow-login.mjs）：这时「默认账号」签出去的其实就是
// 那个槽位号，同一个 Google 号在池里算了两次——默认账号退出路由、不当激活号。只在内存里，不落盘。
let localSignedOut = false;
const accountsListeners = new Set();

function isLocalAcct(a) {
  return !!a && a.source === 'local' && !a.refreshToken;
}
function usable(a) {
  return !isFrozen(a) && !(localSignedOut && isLocalAcct(a));
}
function notifyAccounts(kind) {
  for (const fn of accountsListeners) {
    try { fn(kind); } catch {}
  }
}

function newId() {
  return 'ag-' + randomBytes(4).toString('hex');
}

export function normPlan(p) {
  const v = String(p || '').trim().toLowerCase();
  return MANUAL_PLANS.includes(v) ? v : '';
}

export function tierToPlan(tierId = '', tierName = '') {
  const s = `${tierId || ''} ${tierName || ''}`.toLowerCase();
  if (!s.trim()) return '';
  if (s.includes('ultra')) return 'ultra';
  if (s.includes('pro') || s.includes('enterprise') || s.includes('standard-paid')) return 'pro';
  if (s.includes('free') || s.includes('legacy') || s.includes('standard')) return 'free';
  return '';
}

// 「自动」档以实测额度为准：free 号的额度只有周桶、没有 5h 桶（11-28 实测），付费号两组都有 5h 桶。
// loadCodeAssist 报的订阅档只在加号 / 首次记 project 时取过，升级、降级、试用到期后会一直停在旧值；
// 额度桶每分钟都在刷新，拿它纠偏。只认上游真回来的桶（429 时 markBucketExhausted 补出来的 5h 桶不算）。
// 只在内存里，启动时由 quota.mjs 读缓存回填。
const planEvidence = new Map(); // accountId -> { has5h, hasWeekly }

export function notePlanEvidence(id, buckets) {
  if (!id) return;
  const real = Array.isArray(buckets) ? buckets.filter((b) => b && !b.synthetic) : [];
  if (!real.length) return;
  planEvidence.set(id, {
    has5h: real.some((b) => b.window === '5h'),
    hasWeekly: real.some((b) => b.window === 'weekly'),
  });
}

export function forgetPlanEvidence(id) {
  planEvidence.delete(id);
}

/** 不看手动档的自动判定：额度桶优先，没有额度读数时退回订阅档名 */
export function autoPlanOf(acct) {
  if (!acct) return '';
  const byTier = tierToPlan(acct.tierId, acct.tierName);
  const ev = planEvidence.get(acct.id);
  if (!ev) return byTier;
  if (ev.has5h) return byTier === 'pro' || byTier === 'ultra' ? byTier : 'pro';
  if (ev.hasWeekly) return 'free';
  return byTier;
}

export function effectivePlan(acct) {
  if (!acct) return '';
  return normPlan(acct.plan) || autoPlanOf(acct);
}

const PLAN_RANK = { ultra: 3, pro: 2, free: 1, '': 0 };

function cleanAccount(raw) {
  const isSlot = raw?.source === 'slot';
  const token = isSlot ? '' : String(raw?.refreshToken || '').trim();
  const source = isSlot ? 'slot' : (raw?.source === 'oauth' || token ? 'oauth' : 'local');
  return {
    id: String(raw?.id || newId()),
    label: String(raw?.label || '').trim() || '默认账号',
    source,
    email: String(raw?.email || '').trim(),
    plan: normPlan(raw?.plan),
    tierId: String(raw?.tierId || '').trim(),
    tierName: String(raw?.tierName || '').trim(),
    project: String(raw?.project || '').trim(),
    refreshToken: token,
    addedAt: Number(raw?.addedAt) || Date.now(),
    ...(normFreeze(raw?.freeze) ? { freeze: normFreeze(raw.freeze) } : {}),
  };
}

function persist() {
  try {
    writeJson(storeFile, {
      accounts,
      activeId,
      router: routerCfg,
    }, 2);
  } catch (err) {
    console.error('[agy-pool] 保存账号池失败：', err?.message || err);
  }
}

function loadFromDisk() {
  const raw = readJson(storeFile, null);
  if (raw && Array.isArray(raw.accounts) && raw.accounts.length > 0) {
    accounts = raw.accounts.filter((a) => a && typeof a === 'object').map(cleanAccount);
    activeId = raw.activeId && accounts.some((a) => a.id === raw.activeId)
      ? raw.activeId
      : accounts[0].id;
    if (isFrozen(accounts.find((a) => a.id === activeId))) {
      const ok = accounts.find((a) => !isFrozen(a));
      if (ok) activeId = ok.id;
    }
  } else {
    accounts = [cleanAccount({ id: newId(), label: '默认账号', source: 'local' })];
    activeId = accounts[0].id;
    persist();
  }
  const r = raw?.router;
  if (r && typeof r === 'object') {
    routerCfg = {
      enabled: !!r.enabled,
      strategy: STRATEGIES.includes(r.strategy) ? r.strategy : DEFAULT_ROUTER.strategy,
      seamless: typeof r.seamless === 'boolean' ? r.seamless : DEFAULT_ROUTER.seamless,
    };
  } else {
    routerCfg = { ...DEFAULT_ROUTER };
  }
}
loadFromDisk();

function safeView(a) {
  const autoPlan = autoPlanOf(a);
  const effActiveId = effectiveActive()?.id || activeId;
  return {
    id: a.id,
    label: a.label,
    active: a.id === effActiveId,
    source: a.source,
    hasToken: !!a.refreshToken || a.source === 'slot',
    tokenTail: a.refreshToken ? a.refreshToken.slice(-6) : '',
    email: a.email,
    plan: a.plan,
    autoPlan,
    effectivePlan: a.plan || autoPlan,
    tierId: a.tierId,
    tierName: a.tierName,
    hasProject: !!a.project,
    addedAt: a.addedAt,
    ...freezeView(a),
  };
}

export function listAccounts() {
  return accounts.map(safeView);
}

// 路由能选的号（没冻结的），列表顺序不变。router.mjs 算候选只看它。
export function routableAccounts() {
  return accounts.filter(usable).map(safeView);
}

export function setLocalSignedOut(v) {
  localSignedOut = !!v;
}
export function localSignedOutNow() {
  return localSignedOut;
}
/** 加号 / 删号 / 改凭据时通知（kind：'add' | 'delete' | 'update'），返回撤销函数 */
export function onAccountsChanged(fn) {
  accountsListeners.add(fn);
  return () => accountsListeners.delete(fn);
}
export function accountFrozen(id) {
  return isFrozen(accounts.find((a) => a.id === id));
}
export function listAccountsInternal() {
  return accounts.map((a) => ({ ...a }));
}

export function getAccountInternal(id) {
  const a = accounts.find((x) => x.id === id);
  return a ? { ...a } : null;
}

// 激活号是没登录的本机号时，实际干活的是号池里第一个能用的号（不改存档里的激活号：本机登录回来就还是它）
function effectiveActive() {
  const a = accounts.find((x) => x.id === activeId) || accounts[0] || null;
  if (a && localSignedOut && isLocalAcct(a)) return accounts.find(usable) || a;
  return a;
}

export function getActiveAccount() {
  const a = effectiveActive();
  return a ? { ...a } : null;
}

export function activeAccountId() {
  return effectiveActive()?.id || '';
}

export function localAccountId() {
  const local = accounts.find((a) => a.source === 'local' && !a.refreshToken);
  return local ? local.id : '';
}

export function hasNonLocalAccounts() {
  return accounts.some((a) => !!a.refreshToken || a.source === 'slot');
}

// 供宿主拉取模型目录（fetchAvailableModels）时选档位最高的号，避免低档号把高档模型从列表里隐藏掉。
export function highestTierAccountId() {
  if (!accounts.length) return '';
  let best = effectiveActive();
  let bestRank = PLAN_RANK[effectivePlan(best)] || 0;
  for (const a of accounts) {
    if (!usable(a)) continue;
    const r = PLAN_RANK[effectivePlan(a)] || 0;
    if (r > bestRank) {
      best = a;
      bestRank = r;
    }
  }
  return best.id;
}

export function setActive(id) {
  const target = String(id || '').trim();
  if (!accounts.some((a) => a.id === target)) return { error: '未找到该账号' };
  if (isFrozen(accounts.find((a) => a.id === target))) return { error: FREEZE_ERR.frozenActive };
  activeId = target;
  persist();
  return { ok: true, active: activeId };
}

// 冻结 / 解冻。forMs：冻多久（0 = 直到手动解冻）。冻的是激活号就换到第一个没冻结的号（回 switchedTo）；最后一个没冻结的号不许冻。
export function setFreeze(id, { frozen, forMs = 0 } = {}) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return { error: '未找到该账号' };
  if (!frozen) {
    delete a.freeze;
    persist();
    return { ok: true, frozen: false };
  }
  const next = accounts.find((x) => x.id !== id && !isFrozen(x));
  if (!next) return { error: FREEZE_ERR.lastOne };
  a.freeze = makeFreeze(forMs);
  let switchedTo = '';
  if (activeId === id) {
    activeId = next.id;
    switchedTo = next.id;
  }
  persist();
  return { ok: true, frozen: true, until: a.freeze.until, ...(switchedTo ? { switchedTo, active: activeId } : {}) };
}

export function addAccount({
  label = '',
  source = 'oauth',
  refreshToken = '',
  email = '',
  project = '',
  tierId = '',
  tierName = '',
  plan = '',
  autoActivateIfOnlyEmptyLocal = false,
} = {}) {
  const isSlot = source === 'slot';
  const tok = isSlot ? '' : String(refreshToken || '').trim();
  if (!isSlot && !tok) return { error: 'Refresh Token 不能为空' };

  const cleanEmail = String(email || '').trim();
  // 同邮箱的池内号已存在时原地更新凭据，避免重复登录造出两个同邮箱条目。
  if (cleanEmail) {
    const dup = accounts.find((a) => a.source !== 'local' && a.email && a.email.toLowerCase() === cleanEmail.toLowerCase());
    if (dup) {
      dup.source = isSlot ? 'slot' : 'oauth';
      dup.refreshToken = tok;
      if (label && String(label).trim()) dup.label = String(label).trim();
      if (project) dup.project = String(project).trim();
      if (tierId) dup.tierId = String(tierId).trim();
      if (tierName) dup.tierName = String(tierName).trim();
      if (typeof plan === 'string' && plan.trim()) dup.plan = normPlan(plan);
      persist();
      notifyAccounts('update');
      return { ok: true, id: dup.id, updated: true, account: safeView(dup) };
    }
  }

  const defaultName = cleanEmail ? cleanEmail.split('@')[0] : ('账号 ' + (accounts.length + 1));
  const entry = cleanAccount({
    id: newId(),
    label: String(label || '').trim() || defaultName,
    source: isSlot ? 'slot' : 'oauth',
    email: cleanEmail,
    project: String(project || '').trim(),
    tierId: String(tierId || '').trim(),
    tierName: String(tierName || '').trim(),
    plan: normPlan(plan),
    refreshToken: tok,
    addedAt: Date.now(),
  });
  accounts.push(entry);

  let activated = false;
  if (autoActivateIfOnlyEmptyLocal) {
    const act = accounts.find((a) => a.id === activeId);
    if (!act || (act.source === 'local' && !act.refreshToken && !act.email)) {
      activeId = entry.id;
      activated = true;
    }
  }
  persist();
  notifyAccounts('add');
  return { ok: true, id: entry.id, activated, account: safeView(entry) };
}

export function updateAccount(id, { label, source, refreshToken, email, project, tierId, tierName, plan } = {}) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return { error: '未找到该账号' };
  if (typeof label === 'string' && label.trim()) a.label = label.trim().slice(0, 60);
  if (source === 'slot') {
    a.source = 'slot';
    a.refreshToken = '';
  } else if (typeof refreshToken === 'string' && refreshToken.trim()) {
    a.refreshToken = refreshToken.trim();
    a.source = 'oauth';
  }
  if (typeof email === 'string' && email.trim()) a.email = email.trim();
  if (typeof project === 'string' && project.trim()) a.project = project.trim();
  if (typeof tierId === 'string' && tierId.trim()) a.tierId = tierId.trim();
  if (typeof tierName === 'string' && tierName.trim()) a.tierName = tierName.trim();
  if (typeof plan === 'string') a.plan = normPlan(plan);
  persist();
  return { ok: true, account: safeView(a) };
}

export function noteAccountMeta(id, { email, project, tierId, tierName } = {}) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return false;
  let dirty = false;
  if (email && String(email).trim() && a.email !== String(email).trim()) {
    a.email = String(email).trim();
    dirty = true;
  }
  if (project && String(project).trim() && a.project !== String(project).trim()) {
    a.project = String(project).trim();
    dirty = true;
  }
  if (tierId && String(tierId).trim() && a.tierId !== String(tierId).trim()) {
    a.tierId = String(tierId).trim();
    dirty = true;
  }
  if (tierName && String(tierName).trim() && a.tierName !== String(tierName).trim()) {
    a.tierName = String(tierName).trim();
    dirty = true;
  }
  if (dirty) persist();
  return dirty;
}

// 本机登录换了人（桌面版 agy 换号）：默认账号上一任的邮箱、订阅档、project 全作废，换成新邮箱，其余等新进程上报。
// noteAccountMeta 只会补写非空值，清不掉旧档，所以单开一个。
export function resetAccountIdentity(id, { email = '' } = {}) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return false;
  a.email = String(email || '').trim();
  a.tierId = '';
  a.tierName = '';
  a.project = '';
  planEvidence.delete(id);
  persist();
  notifyAccounts('update');
  return true;
}

export function moveAccount(id, delta) {
  const i = accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: '未找到该账号' };
  const j = i + (delta < 0 ? -1 : 1);
  if (!delta || j < 0 || j >= accounts.length) return { ok: true };
  [accounts[i], accounts[j]] = [accounts[j], accounts[i]];
  persist();
  return { ok: true };
}

export function deleteAccount(id) {
  const i = accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: '未找到该账号' };
  if (accounts.length <= 1) return { error: '至少保留一个账号' };
  if (!accounts.some((a, j) => j !== i && !isFrozen(a))) return { error: FREEZE_ERR.deleteLeavesFrozen };
  const wasActive = activeId === id;
  accounts.splice(i, 1);
  if (wasActive) activeId = (accounts.find((a) => !isFrozen(a)) || accounts[0]).id;
  persist();
  notifyAccounts('delete');
  return { ok: true, active: activeId };
}

export function routerSettings() {
  return { ...routerCfg };
}

export function onRouterSettings(fn) {
  routerListeners.add(fn);
  return () => routerListeners.delete(fn);
}

export function setRouterSettings({ enabled, strategy, seamless } = {}) {
  if (typeof enabled === 'boolean') routerCfg.enabled = enabled;
  if (typeof strategy === 'string' && STRATEGIES.includes(strategy)) routerCfg.strategy = strategy;
  if (typeof seamless === 'boolean') routerCfg.seamless = seamless;
  persist();
  const snap = routerSettings();
  for (const fn of routerListeners) {
    try { fn(snap); } catch {}
  }
  return { ok: true, settings: snap };
}

export function _setAccountsFileForTest(filePath) {
  storeFile = filePath || path.join(DATA_ROOT, 'agy', 'accounts.json');
  localSignedOut = false;
  loadFromDisk();
}

export function _resetAccountsForTest() {
  localSignedOut = false;
  accounts = [cleanAccount({ id: newId(), label: '默认账号', source: 'local' })];
  activeId = accounts[0].id;
  routerCfg = { ...DEFAULT_ROUTER };
  persist();
}
