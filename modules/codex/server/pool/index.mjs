// Codex 号池（方案第四节）：编排入口。
//   accounts.mjs 注册表、homes.mjs 每号的 CODEX_HOME、hosts.mjs 每号的进程、login.mjs 加号 / 删号、
//   limits.mjs 额度与冷却、router.mjs 选号。这里只做「这一轮 / 这个会话用哪个号」与快照、总线推送。
// 进沙箱的成员另有一套（../member/）：他有自己的账号，用服主的号也是在自己的沙箱里另起进程。每个入口先认他，别的身份照旧。

import { agentEnabled, refreshAgentStatus } from '@bridge/core/runtime/agent-status.mjs';
import { busPublish, busPublishAll } from '@bridge/core/runtime/bus.mjs';
import * as accounts from './accounts.mjs';
import { homeOf, strayHomes, removeHome, hasAuthFile } from './homes.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { useHost, hostOf, hostStatus, startReaper } from './hosts.mjs';
import { pickAccount, loggedIn } from './router.mjs';
import { readLimits, cachedLimits, heldLimits, cooling, resetCredits, onLimitsChange } from './limits.mjs';
import { wakeForLimits } from './wake.mjs';
import { activeFlows, onLoginChange, cleanupPending } from './login.mjs';
import { onCatalogChange } from '../models/catalog.mjs';
import { freezeView, isFrozen } from '@bridge/core/runtime/pool-freeze.mjs';
import { boxApplies, boxed } from '@bridge/core/runtime/member-box.mjs';
import { lendBlock } from './lend.mjs';
import { pickCodex } from '../member/pick.mjs';
import { placeTurn, reachWhy, refuseSeat, routeOf } from '../member/place.mjs';
import { seatOf } from '../member/seats.mjs';
import { ownPool } from '../member/view.mjs';
import { sweepAuth } from '../member/creds.mjs';
import { threadCounts } from '../ownership.mjs';

export { LOCAL_ID } from './accounts.mjs';

const err = (status, message, code) => Object.assign(new Error(message), { status, code });

const NO_CHATGPT = '管理员未向成员提供服务器的 ChatGPT 订阅';
const REASON_TEXT = {
  'none-shared': '管理员还没有共享 Codex 账号',
  'none-chatgpt': NO_CHATGPT,
  'none-available': '账号池中暂无可用的 Codex 账号，所有账号均处于冷却、停用、冻结或未登录状态',
};

/** 池里有没有一个没停用、登录完成的号 */
export const anySignedIn = () => accounts.listAccounts().some((a) => !a.disabled && loggedIn(a));

/** 账号的 CODEX_HOME（兼容旧调用：传 id）。 */
export function homeOfId(id) { return homeOf(accounts.getAccount(id) || id); }

function checkReach(ctx, a, { existing }) {
  if (!a) throw err(409, existing ? '该会话所属的 Codex 账号已被移除，可迁移到其他账号继续' : 'Codex 账号不存在', 'account-gone');
  const lend = lendBlock(ctx, a);
  if (lend) throw err(403, lend === 'chatgpt' ? NO_CHATGPT : '此 Codex 账号未共享给你', 'not-shared');
  // 这几句会进会话记录、交给来操作会话的 agent：只写 label，不用 adminLabel（里面可能是邮箱）
  const name = a.label || a.id;
  if (a.disabled) throw err(409, `Codex 账号「${name}」已停用`, 'account-disabled');
  if (a.pending) throw err(409, `Codex 账号「${name}」尚未完成登录`, 'account-pending');
  // 已有会话钉在冻结的号上：发消息那条路（codex.mjs）会先把它迁走；走到这里说明没号可迁，或者是排队 / 压缩这类不迁的操作
  if (isFrozen(a)) {
    throw err(409, existing ? `该会话所用的 Codex 账号「${name}」已冻结，账号池中暂无可接替的账号` : `Codex 账号「${name}」已冻结`, 'account-frozen');
  }
}

/** 钉在这个号上的会话，开跑前要不要先迁走：'frozen' 冻结着、'removed' 号已经删了，都不是就是 ''。 */
export function mustLeave(id) {
  if (virtual.has(id)) return '';
  const a = accounts.getAccount(id);
  if (a) return isFrozen(a) ? 'frozen' : '';
  // 注册表读不出来时哪个号都像「删了」：不能因此把会话全迁到本机账号上去
  return accounts.registryBroken() ? '' : 'removed';
}

/**
 * 这一轮用哪个号、哪个进程。accountId：已有会话的号（sidecar）或管理员指定的号；不给就按选号策略挑。
 * peek：只是预热，不算真用上（进沙箱的成员：不因此改他的当前账号）。
 * @returns {Promise<{ accountId:string, server:any, home:string, picked:string, key:string }>} key = 读数、模型目录按它记
 */
export async function serverForTurn(ctx, { accountId = null, sessionId = null, model = null, peek = false } = {}) {
  if (boxed(ctx)) {
    const seat = peek ? seatOf(ctx, pickCodex(ctx, { model }).accountId) : null;
    if (peek && !seat) throw err(409, '没有可用的 Codex 账号', 'no-account');
    return seat ? routeOf(seat) : (await placeTurn(ctx, { threadId: sessionId, fromId: accountId, model })).route;
  }
  let id = accountId;
  let picked = 'fixed';
  if (!id) {
    const p = pickAccount(ctx, { model });
    if (!p.accountId) {
      const why = p.reason === 'none-shared' && accounts.listAccounts().some((a) => !a.disabled && lendBlock(ctx, a) === 'chatgpt') ? 'none-chatgpt' : p.reason;
      throw err(503, REASON_TEXT[why] || REASON_TEXT['none-available'], why);
    }
    id = p.accountId;
    picked = p.reason;
  }
  const a = accounts.getAccount(id);
  checkReach(ctx, a, { existing: !!sessionId });
  const server = useHost(id);
  return { accountId: id, server, home: homeOf(a), picked, key: id };
}

// 不在号池注册表里、但有自己进程的「号」（模型中心那个 hub home）：会话操作与删除照样能路由过去
const virtual = new Map();   // id -> (ctx) => route | null
export function registerVirtualAccount(id, routeFor) { virtual.set(id, routeFor); }

/**
 * 某会话所属的进程（读历史、删除用；不启动）。调用方已核过会话归属（ownership.mjs）。
 * 成员只够得着共享、没停用的号——本机账号也一样（以前对本机账号放行，成员借一个本机线程 id 就能操作管理员的线程）。
 */
export function serverForThread(ctx, { accountId = null } = {}) {
  if (accountId && virtual.has(accountId)) return virtual.get(accountId)(ctx);
  const id = accountId || accounts.LOCAL_ID;
  if (boxed(ctx)) { const seat = seatOf(ctx, id); return ['', 'frozen'].includes(reachWhy(ctx, seat)) ? routeOf(seat) : null; }
  const a = accounts.getAccount(id);
  if (!a) return null;
  if (ctx?.kind !== 'admin' && (lendBlock(ctx, a) || a.disabled || a.pending)) return null;
  return { accountId: id, server: hostOf(id), home: homeOf(a), key: id };
}

/** 同上，但这次操作会让 Codex 开跑（排队、压缩、审查…）：和发消息同一套准入，用不了就抛错（带原因）。 */
export function useThreadServer(ctx, { accountId = null } = {}) {
  if (accountId && virtual.has(accountId)) {
    const r = virtual.get(accountId)(ctx);
    if (!r) throw err(409, '这个会话所属的模型中心服务已不可用', 'account-gone');
    return r;
  }
  const id = accountId || accounts.LOCAL_ID;
  if (boxed(ctx)) { const seat = seatOf(ctx, id), why = reachWhy(ctx, seat); if (why) throw refuseSeat(why); return routeOf(seat); }
  const a = accounts.getAccount(id);
  checkReach(ctx, a, { existing: true });
  return { accountId: id, server: useHost(id), home: homeOf(a), key: id };
}

// ── 快照 ──────────────────────────────────────────────────────────────────────

const WAKE_WAIT_MS = 12_000;

function publicAccount(a, { admin, held }) {
  const base = { id: a.id, label: admin ? accounts.adminLabel(a) : a.label || a.id, kind: a.kind, plan: a.plan || null, shared: !!a.shared, disabled: !!a.disabled, ...freezeView(a) };
  if (!admin) return base;
  return {
    ...base,
    email: a.email || null, workspaceName: a.workspaceName || null, pending: !!a.pending,
    loggedIn: loggedIn(a), addedAt: a.addedAt || null, lastLoginAt: a.lastLoginAt || null,
    host: hostStatus(a.id), cooling: cooling(a.id), resetCredits: resetCredits(a.id),
    threads: held.get(a.id) || 0,   // 多少个会话钉在它上面：删号前要说清
  };
}

/** 号池快照。管理员看全量；成员只看共享号的名字、套餐与额度概况，进沙箱的另有他自己的号与「现在用的是哪个」。 */
export async function poolSnapshot(ctx, { withLimits = false, force = false } = {}) {
  const admin = ctx?.kind === 'admin';
  const list = accounts.listAccounts().filter((a) => admin || (!lendBlock(ctx, a) && !a.disabled && !a.pending && !isFrozen(a) && loggedIn(a)));
  const held = admin ? threadCounts() : null;
  // 只传比较结果，不向客户端公开工作区 ID。
  const local = admin && list.find((a) => a.kind === 'local');
  const out = list.map((a) => {
    const view = publicAccount(a, { admin, held });
    // 工作区相同、两边邮箱都读到又不同的，是同一工作区里的两个人，不算同一份
    if (local?.chatgptAccountId && a.kind === 'chatgpt' && a.chatgptAccountId) view.sameAsLocal = a.chatgptAccountId === local.chatgptAccountId && (!a.email || !local.email || accounts.sameLogin(a, local));
    return view;
  });
  if (withLimits) {
    // 停着的号要先起进程才读得到：平常打开页面先答手上有的，手动刷新等它们一会儿；没赶上的读到后经总线推来
    const waking = admin && agentEnabled('codex') ? wakeForLimits({ force }) : { ids: [], done: null };
    const slow = new Set(waking.ids);
    await Promise.all([
      force && slow.size ? Promise.race([waking.done, new Promise((r) => { setTimeout(r, WAKE_WAIT_MS).unref?.(); })]) : null,
      ...out.filter((a) => !slow.has(a.id)).map(async (a) => { try { a.limits = await readLimits(a.id, { force }); } catch { a.limits = null; } }),
    ]);
    for (const a of out) if (slow.has(a.id)) { a.limits = heldLimits(a.id); a.host = hostStatus(a.id); }
  }
  if (boxed(ctx)) return { ...ownPool(ctx, out), boxed: true };
  return {
    accounts: out,
    ...(admin ? { activeId: accounts.activeAccountId(), router: accounts.routerSettings(), settings: accounts.poolSettings(), logins: activeFlows() } : {}),
  };
}

// 号池状态变了就推全量快照给管理员（总线每个 key 只留 8 条订阅，不能只靠增量）。合并一小段时间内的多次变化。
let pushTimer = null;
function schedulePush() {
  if (pushTimer) return;
  pushTimer = setTimeout(async () => {
    pushTimer = null;
    try {
      const pool = await poolSnapshot({ kind: 'admin', key: 'admin' });
      // 带上已经读到的额度（只读缓存，不发请求）：号刚起来、额度刚读到时设置页的用量条能跟着出来；没读过的不带，前端沿用旧值
      for (const a of pool.accounts) { const l = cachedLimits(a.id); if (l) a.limits = l; }
      busPublish('admin', { type: 'codex.pool', pool });
    } catch {}
  }, 300);
  pushTimer.unref?.();
}

let started = false;
/** 扩展启动时调一次：清掉登录到一半的残留、开空闲回收、接上推送。 */
export async function startPool() {
  if (started) return;
  started = true;
  try { await cleanupPending(); } catch (e) { console.warn('[codex] 清理未完成的登录失败：', e?.message || e); }
  if (boxApplies()) { try { sweepAuth(); } catch (e) { console.warn('[codex] 清理成员的登录文件失败：', e?.code || e?.name || 'Error'); } }
  // 号池目录下没登记的 home（建了 home、还没写进注册表时 bridge 就重启了）。注册表读不出来时什么都不清
  //（那时每个号都像「没登记」）；就算读得出来，也只清既没有登录凭据、也没有会话记录的空壳——有东西的留着等人看
  if (!accounts.registryBroken()) {
    for (const dir of strayHomes(accounts.listAccounts().map((a) => a.id))) {
      if (hasAuthFile(dir) || existsSync(path.join(dir, 'sessions')) || existsSync(path.join(dir, 'archived_sessions'))) continue;
      try { removeHome(dir); } catch {}
    }
  }
  accounts.onRegistryChange(schedulePush);
  // 第一个号登录完、最后一个号删掉：分页名单里的「未登录」有缓存，得叫它重探，不然刚登录完还写着未登录
  let ready = anySignedIn();
  accounts.onRegistryChange(() => { const now = anySignedIn(); if (now !== ready) { ready = now; refreshAgentStatus(); } });
  onLimitsChange(schedulePush);
  onLoginChange((flow) => { busPublish('admin', { type: 'codex.login', flow }); schedulePush(); });
  // 某个号的模型目录变了（号刚起来第一次拉到）：只发个信号，各端按自己的身份重拉 /api/codex/models
  onCatalogChange(() => busPublishAll({ type: 'codex.models' }));
  startReaper();
}
