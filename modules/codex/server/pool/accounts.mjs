// 号池注册表：DATA_ROOT/codex/accounts.json。一个账号 = 一个 CODEX_HOME = 一个 app-server 进程。
// 凭据只在各自 home 的 auth.json 里，这里不存、不抄（同一号的 auth.json 复制到两个 home 会互相作废 refresh token）。
// 本机账号 local（home = CODEX_HOME 或 ~/.codex，与 Codex 桌面版共用）恒在：不能删、不能登出（会把桌面版登出），只能停用 / 取消共享。
// 停用（disabled）与冻结（freeze: { at, until }，口径见核心 runtime/pool-freeze.mjs）的区别：停用是这个号整个不用了，
// 钉在它上面的会话也打不开；冻结是暂时让它歇着——不开新会话、选号与撞线换号都不选它，钉在它上面的会话下一轮先迁到别的号再跑，
// 到点自动解冻。删掉的号同冻结：钉在它上面的会话下一轮先迁走。当前号恒不冻结（选号关着时新会话直接用当前号）。

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { readGuarded, writeGuarded } from './guarded-json.mjs';
import { FREEZE_ERR, isFrozen, makeFreeze, normFreeze } from '@bridge/core/runtime/pool-freeze.mjs';

export const LOCAL_ID = 'local';
export const STRATEGIES = Object.freeze(['smart', 'fill', 'primary']);
// 登录前还不知道是谁，先占位的名字
export const PLACEHOLDER_LABEL = 'ChatGPT 账号';
export const KINDS = Object.freeze(['local', 'chatgpt', 'apikey']);

const DEFAULT_SETTINGS = Object.freeze({
  idleStopMinutes: 60,   // 非本机号空闲多久停进程（0 = 不停）
  memberMaxRuns: 1,      // 成员每人同时最多几轮
  goalsEnabled: false,   // 目标（无人时自己续跑、耗额度）：只给管理员，默认关
});

let registryFile = path.join(DATA_ROOT, 'codex', 'accounts.json');
let cache = null;
const listeners = new Set();

/** 测试用：换注册表文件并清缓存。 */
export function _setRegistryFileForTest(file) { registryFile = file; cache = null; broken = false; }
export function registryDir() { return path.dirname(registryFile); }

function blank() {
  return { v: 1, accounts: [], activeId: LOCAL_ID, router: { enabled: false, strategy: 'smart', seamless: true }, settings: { ...DEFAULT_SETTINGS } };
}

function localEntry() {
  return { id: LOCAL_ID, label: '本机账号', kind: 'local', shared: false, disabled: false, addedAt: Date.now() };
}

function normalize(raw) {
  const reg = blank();
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.accounts)) {
      reg.accounts = raw.accounts.filter((a) => a && typeof a.id === 'string' && a.id).map((a) => {
        const f = normFreeze(a.freeze);
        const { freeze: _f, ...rest } = a;
        return f ? { ...rest, freeze: f } : rest;
      });
    }
    if (typeof raw.activeId === 'string') reg.activeId = raw.activeId;
    if (Number(raw.pickedAt) > 0) reg.pickedAt = Number(raw.pickedAt);
    if (raw.router && typeof raw.router === 'object') {
      reg.router.enabled = raw.router.enabled === true;
      reg.router.strategy = STRATEGIES.includes(raw.router.strategy) ? raw.router.strategy : 'smart';
      reg.router.seamless = raw.router.seamless !== false;
    }
    if (raw.settings && typeof raw.settings === 'object') reg.settings = { ...DEFAULT_SETTINGS, ...raw.settings };
  }
  if (!reg.accounts.some((a) => a.id === LOCAL_ID)) reg.accounts.unshift(localEntry());
  if (!reg.accounts.some((a) => a.id === reg.activeId)) reg.activeId = LOCAL_ID;
  if (isFrozen(reg.accounts.find((a) => a.id === reg.activeId))) {
    const ok = reg.accounts.find((a) => usableForActive(a));
    if (ok) reg.activeId = ok.id;
  }
  return reg;
}

// 能当「当前号」的：没停用、没在登录、没冻结
function usableForActive(a) { return !!a && !a.disabled && !a.pending && !isFrozen(a); }
export { isFrozen as accountIsFrozen };

let broken = false;
function load() {
  if (!cache) {
    const r = readGuarded(registryFile);
    // 是合法 JSON、却没有账号表的（被别的程序写坏）同样算读不出来：当成空表的话，每个号都像删了
    broken = r.broken || (!!r.data && !Array.isArray(r.data.accounts));
    cache = normalize(r.data);
  }
  return cache;
}

/** 注册表文件在、却读不出来（连备份也坏了）：这时不写盘，启动清理之类按「不知道有哪些号」处理、一律不做。 */
export function registryBroken() { load(); return broken; }

function save(why) {
  if (broken) {
    console.error('[codex] 号池注册表读不出来，这次改动只在内存里、没写盘（修好 accounts.json 后重启）');
  } else {
    try { mkdirSync(path.dirname(registryFile), { recursive: true }); } catch {}
    writeGuarded(registryFile, cache, 2);
  }
  for (const fn of listeners) { try { fn(why); } catch {} }
}

/** 注册表变了（增删改、选号设置、全局设置）。返回取消函数。 */
export function onRegistryChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function listAccounts() { return load().accounts.map((a) => ({ ...a })); }
export function getAccount(id) { const a = load().accounts.find((x) => x.id === id); return a ? { ...a } : null; }
export function activeAccountId() { return load().activeId; }
/** 用户最近一次亲手选当前号的时刻（冻结、删号、「用满再换」引起的不算）；没选过 = 0。 */
export function activePickedAt() { return load().pickedAt || 0; }
export function routerSettings() { return { ...load().router }; }
export function poolSettings() { return { ...load().settings }; }

export function newAccountId() {
  let id;
  do { id = 'cx-' + randomBytes(4).toString('hex'); } while (load().accounts.some((a) => a.id === id));
  return id;
}

/**
 * 给管理员看的账号名：没起过名字的显示登录邮箱（同一邮箱可以在几个工作区里，有工作区名就带上）。
 * 只算不存：共享给成员的号，成员看到的仍是 label，管理员的邮箱不会跟着名字露出去。
 */
export function adminLabel(a) {
  if (a.label === PLACEHOLDER_LABEL && a.email) return [a.email, a.workspaceName].filter(Boolean).join(' · ');
  return a.label || a.id;
}

/** 两份登录是不是同一个 ChatGPT 账号（本机登录的那份常和池里的某个号相同）：额度是同一份。同一工作区里的不同成员不算，邮箱没读到的也不当成同一个。 */
export function sameLogin(a, b) {
  return !!a?.chatgptAccountId && a.chatgptAccountId === b?.chatgptAccountId && !!a.email && a.email.toLowerCase() === b.email?.toLowerCase();
}

/** 新增或整条更新（登录成功后补全信息用）。 */
export function upsertAccount(entry) {
  const reg = load();
  const i = reg.accounts.findIndex((a) => a.id === entry.id);
  if (i >= 0) reg.accounts[i] = { ...reg.accounts[i], ...entry };
  else reg.accounts.push({ shared: false, disabled: false, addedAt: Date.now(), ...entry });
  save('upsert');
  return getAccount(entry.id);
}

// 管理员在界面上能改的字段
const EDITABLE = { label: (v) => String(v || '').trim().slice(0, 40), shared: (v) => v === true, disabled: (v) => v === true };
export function updateAccount(id, patch = {}) {
  const reg = load();
  const a = reg.accounts.find((x) => x.id === id);
  if (!a) return null;
  for (const [k, fix] of Object.entries(EDITABLE)) {
    if (!Object.hasOwn(patch, k)) continue;
    const v = fix(patch[k]);
    if (k === 'label' && (!v || v === fix(adminLabel(a)))) continue;   // 原样存回来的显示名不算起名，邮箱不能就此变成成员也看得到的 label
    a[k] = v;
  }
  save('update');
  return { ...a };
}

/** 记登录 / 账号信息（来自 account/read）。只收这几个键。 */
export function noteAccountInfo(id, info = {}) {
  const reg = load();
  const a = reg.accounts.find((x) => x.id === id);
  if (!a) return null;
  let changed = false;
  for (const k of ['email', 'plan', 'workspaceName', 'chatgptAccountId', 'authMode', 'lastLoginAt']) {
    if (!Object.hasOwn(info, k)) continue;
    const v = info[k] == null ? null : (typeof info[k] === 'number' ? info[k] : String(info[k]).slice(0, 200));
    if (a[k] !== v) { a[k] = v; changed = true; }
  }
  if (changed) save('info');
  return { ...a };
}

export function removeAccount(id) {
  if (id === LOCAL_ID) return false;
  const reg = load();
  const i = reg.accounts.findIndex((a) => a.id === id);
  if (i < 0) return false;
  reg.accounts.splice(i, 1);
  if (reg.activeId === id) reg.activeId = (reg.accounts.find((x) => x.id === LOCAL_ID && usableForActive(x)) || reg.accounts.find(usableForActive) || { id: LOCAL_ID }).id;
  save('remove');
  return true;
}

/** byHand：用户亲手切的——之前建的会话下一条消息也跟过来（agents/codex/switch.mjs）。 */
export function setActive(id, { byHand = false } = {}) {
  const reg = load();
  if (!reg.accounts.some((a) => a.id === id)) return false;
  if (isFrozen(reg.accounts.find((a) => a.id === id))) return false;
  if (reg.activeId === id && !byHand) return true;
  reg.activeId = id;
  if (byHand) reg.pickedAt = Date.now();
  save('active');
  return true;
}

/**
 * 冻结 / 解冻。forMs：冻多久（0 = 直到手动解冻）。号池里得留一个没停用、没冻结的号；冻的是当前号就换到列表里第一个能用的号。
 * @returns {{ ok:true, account:object, switchedTo?:string } | { error:string, status:number }}
 */
export function setFreeze(id, { frozen, forMs = 0 } = {}) {
  const reg = load();
  const a = reg.accounts.find((x) => x.id === id);
  if (!a) return { error: '账号不存在', status: 404 };
  if (!frozen) {
    delete a.freeze;
    save('freeze');
    return { ok: true, account: { ...a } };
  }
  const next = reg.accounts.find((x) => x.id !== id && usableForActive(x));
  if (!next) return { error: FREEZE_ERR.lastOne, status: 409 };
  a.freeze = makeFreeze(forMs);
  let switchedTo = '';
  if (reg.activeId === id) { reg.activeId = next.id; switchedTo = next.id; }
  save('freeze');
  return { ok: true, account: { ...a }, ...(switchedTo ? { switchedTo } : {}) };
}

/** 调整顺序（primary / fill 策略按这个顺序取号）。 */
export function moveAccount(id, toIndex) {
  const reg = load();
  const i = reg.accounts.findIndex((a) => a.id === id);
  if (i < 0) return false;
  const [a] = reg.accounts.splice(i, 1);
  const j = Math.max(0, Math.min(reg.accounts.length, Math.floor(Number(toIndex) || 0)));
  reg.accounts.splice(j, 0, a);
  save('move');
  return true;
}

export function setRouterSettings(patch = {}) {
  const r = load().router;
  if (Object.hasOwn(patch, 'enabled')) r.enabled = patch.enabled === true;
  if (Object.hasOwn(patch, 'strategy') && STRATEGIES.includes(patch.strategy)) r.strategy = patch.strategy;
  if (Object.hasOwn(patch, 'seamless')) r.seamless = patch.seamless !== false;
  save('router');
  return { ...r };
}

/** 全局设置（第十一节）：只认已知键，类型不对的丢掉。 */
export function setPoolSettings(patch = {}) {
  const s = load().settings;
  const num = (v, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : undefined; };
  if (Object.hasOwn(patch, 'idleStopMinutes')) { const n = num(patch.idleStopMinutes, 0, 24 * 60); if (n !== undefined) s.idleStopMinutes = n; }
  if (Object.hasOwn(patch, 'memberMaxRuns')) { const n = num(patch.memberMaxRuns, 1, 20); if (n !== undefined) s.memberMaxRuns = n; }
  if (Object.hasOwn(patch, 'goalsEnabled')) s.goalsEnabled = patch.goalsEnabled === true;
  for (const k of ['features', 'behavior']) {
    if (Object.hasOwn(patch, k) && patch[k] && typeof patch[k] === 'object') s[k] = { ...(s[k] || {}), ...patch[k] };
  }
  // 审批按身份再合一层：只改管理员的审批策略时，不能把他已存的沙箱档冲掉
  if (Object.hasOwn(patch, 'approval') && patch.approval && typeof patch.approval === 'object') {
    const cur = s.approval && typeof s.approval === 'object' ? s.approval : {};
    const next = { ...cur };
    for (const [who, v] of Object.entries(patch.approval)) {
      if (v && typeof v === 'object') next[who] = { ...(cur[who] || {}), ...v };
    }
    s.approval = next;
  }
  save('settings');
  return { ...s };
}
