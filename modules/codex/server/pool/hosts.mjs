// 每个号一个 app-server 进程：懒启动、空闲回收、账号推送（account/*）分发、启动后补全账号信息。
// 当前号（设置里选中的那个）随 bridge 启动、切号、登录完成预热（warm.mjs），且不回收；本机账号起过就不回收（和桌面版共用登录）；
// 其余号空闲超过 idleStopMinutes 优雅停止
// （app-server 收 stdin EOF 不等进行中的令牌刷新就退出，所以只在没有在跑的轮、没有挂起的请求时停）。

import { getAppServer, removeAppServer, listAppServers } from '../runtime/instances.mjs';
import { LOCAL_ID, getAccount, noteAccountInfo, poolSettings, activeAccountId } from './accounts.mjs';
import { homeOf } from './homes.mjs';

const lastUsed = new Map();      // accountId -> ms
const infoReadAt = new Map();    // accountId -> 那个进程的 readyAt（每个进程实例补一次账号信息）
const accountListeners = new Set();
const wired = new WeakSet();

/** 订阅所有号的 account/* 推送：fn(accountId, method, params)。 */
export function onAccountEvent(fn) { accountListeners.add(fn); return () => accountListeners.delete(fn); }

function wire(id, server) {
  if (wired.has(server)) return;
  wired.add(server);
  server.subscribe((method, params) => {
    if (typeof method !== 'string' || !method.startsWith('account/')) return;
    for (const fn of accountListeners) { try { fn(id, method, params || {}); } catch {} }
  });
}

const defaultFactory = (account) => getAppServer(account.id, {
  home: account.id === LOCAL_ID ? null : homeOf(account),
  inherit: account.id === LOCAL_ID ? 'local' : 'pool',
  label: account.label || account.id,
});
let factory = defaultFactory;
/** 测试用：换掉「按账号取进程」的工厂（传 null 恢复）。 */
export function _setHostFactoryForTest(fn) { factory = fn || defaultFactory; }

/** 取号的进程（不启动）。号不在注册表里返回 null。 */
export function hostOf(id) {
  const account = getAccount(id || LOCAL_ID);
  if (!account) return null;
  const server = factory(account);
  wire(account.id, server);
  return server;
}

/** 取号的进程并确保在跑；每个新进程补一次账号信息（plan / email / 账号 id）。 */
export async function ensureHost(id) {
  const server = hostOf(id);
  if (!server) throw Object.assign(new Error('Codex 账号不存在：' + id), { status: 404 });
  touch(id);
  await server.ensureStarted();
  if (infoReadAt.get(id) !== server.readyAt) {
    infoReadAt.set(id, server.readyAt);
    refreshAccountInfo(id, server).catch(() => {});
  }
  return server;
}

export function touch(id) { lastUsed.set(id || LOCAL_ID, Date.now()); }

/** 取号的进程但不启动（runTurn 自己会起）；进程已在跑且换过实例时补一次账号信息。 */
export function useHost(id) {
  const server = hostOf(id);
  if (!server) throw Object.assign(new Error('Codex 账号不存在：' + id), { status: 404 });
  touch(id);
  if (server.ready && infoReadAt.get(id) !== server.readyAt) {
    infoReadAt.set(id, server.readyAt);
    refreshAccountInfo(id, server).catch(() => {});
  }
  return server;
}

/** account/read → 注册表。不为这个去拉起停着的进程。 */
export async function refreshAccountInfo(id, server = hostOf(id)) {
  if (!server || !server.ready) return null;
  const r = await server.request('account/read', {}, 15_000);
  const acct = r?.account || null;
  return noteAccountInfo(id, {
    email: acct?.email || null,
    plan: acct?.planType || null,
    workspaceName: acct?.workspaceName || null,
    chatgptAccountId: r?.workspaceRouting?.chatgptAccountId || null,
    authMode: acct?.type || null,
  });
}

/** 进程现状（给号池快照）。 */
export function hostStatus(id) {
  const server = factory === defaultFactory ? listAppServers().find((s) => s.id === id) : hostOf(id);
  if (!server) return { state: 'stopped', pid: null, activeTurns: 0, lastUsed: lastUsed.get(id) || null };
  const s = server.status();
  return { state: s.state, pid: s.pid, activeTurns: s.activeTurns, pendingRequests: s.pendingServerRequests, lastError: s.lastError, lastUsed: lastUsed.get(id) || null, version: s.version || null };
}

export function busy(server) {
  return !!server && (server.turns.size > 0 || server.serverRequests.size > 0 || !!server.starting);
}

/** 停掉并移出某个号的进程（删号、换 home 用）。有活在跑就不动，返回 false。 */
export async function dropHost(id, { force = false } = {}) {
  const server = factory === defaultFactory ? listAppServers().find((s) => s.id === id) : hostOf(id);
  if (!server) return true;
  if (!force && busy(server)) return false;
  infoReadAt.delete(id);
  if (factory !== defaultFactory) return server.stop({ graceful: !force });
  return removeAppServer(id, { graceful: !force });
}

let reaper = null;
/** 空闲回收（启动时开一次）。 */
export function startReaper({ everyMs = 60_000 } = {}) {
  if (reaper) return;
  reaper = setInterval(() => { reapIdle().catch(() => {}); }, everyMs);
  reaper.unref?.();
}
export function stopReaper() { if (reaper) { clearInterval(reaper); reaper = null; } }

export async function reapIdle(now = Date.now()) {
  const minutes = Number(poolSettings().idleStopMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return [];
  const stopped = [];
  const active = activeAccountId();
  for (const server of listAppServers()) {
    // 当前号不停：选择器的模型目录、额度卡都要它在跑才读得到
    if (server.id === LOCAL_ID || server.id === active || !server.proc || busy(server)) continue;
    // 模型中心那个 home 不在注册表里，同样按空闲回收
    const last = lastUsed.get(server.id) || server.readyAt || 0;
    if (now - last < minutes * 60_000) continue;
    if (await server.stop({ graceful: true })) stopped.push(server.id);
  }
  return stopped;
}

export function _resetHostsForTest() { lastUsed.clear(); infoReadAt.clear(); stopReaper(); }
