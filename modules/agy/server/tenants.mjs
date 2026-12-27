// 注册用户的 agy：每人一个独立的 `agy acp` 进程，用他自己的一份 agy 配置与数据目录（--gemini-dir）。
//
// 管理员用的那个常驻进程读的是主机上 ~/.gemini（管理员自己的全部 agy 会话、插件、MCP 都在里面），不能让注册用户共用：
// agy 的会话库不按人分，session/list 会把本机所有会话列出来；它自带的文件 / 命令工具也没有围栏。
// 换一个 gemini 目录后（实测）：登录存在系统钥匙串里时（Windows 默认）登录态照旧、所有进程共用主机上登录的那个 Google 账号；
// 文件凭据模式（Linux 没有钥匙串）下凭据就在 <gemini 目录>/antigravity-cli 里，成员进程读不到主机的登录——
// 这时借号池槽位号的登录（acp/client.mjs 起进程时，见 pool/borrow-login.mjs）；
// 会话库是空的、<目录>/config 被当成全局配置——工具调用守卫（guard/）就装在那里，对这个进程的每个会话与子代理生效。
//
// 目录放在服务器数据目录下、不在任何人的文件夹里：用户改不到自己的守卫。
//
// 开着成员沙箱时不是上面这样：进程在他自己的沙箱里跑，用他自己的账号，一个在用的账号一个进程（member/）；没有守卫，也不碰服务器的账号。
// 两种都登记在这一张表里：键 = 身份键，进沙箱的再加「|账号」。

import { rmSync } from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { PORT } from '@bridge/core/config/index.mjs';
import { mintAgentDeviceToken } from '@bridge/core/runtime/agent-device-token.mjs';
import { memberProcessEnv } from '@bridge/core/runtime/member-boundary.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { AcpClient } from './acp/client.mjs';
import { defaultDaemonCwd } from './acp/binary.mjs';
import { installGuard } from './guard/install.mjs';
import { AGY_BRIDGE_SERVER } from './mcp/call-mcp-tool.mjs';
import { guardBroken, markGuardBroken, GUARD_BROKEN_MESSAGE } from './guard/liveness.mjs';
import { daemonCwd, launchSeat, logFile } from './member/launch.mjs';
import { canUse, pickAgy } from './member/pick.mjs';
import { runningLane } from './member/running.mjs';
import { agyData, seatOf } from './member/seats.mjs';
import { TENANT_ROOT, tenantIdOf, tenantRootOf } from './member/tenant-dir.mjs';
import { lendsAgy, NOT_LENT } from './pool/lend.mjs';

// 没有在跑的轮、也没人挂着审批时，闲置这么久就把进程收掉（每个 agy 进程带一个 language server，常驻不起）
const IDLE_MS = 10 * 60_000;
// 进沙箱的成员换了账号以后，原来那个账号的进程闲下来就收
const SPARE_IDLE_MS = 60_000;
// 进沙箱的成员每个进程最多留几个闲着的会话：一个会话一百多 MB，这种部署多半是小机器
const BOXED_IDLE_SESSIONS = 1;
// 同时起着的成员进程上限：到了先收一个眼下没在用的，全都在忙就让新来的稍后再试
const MAX_TENANTS = Math.max(1, Number(process.env.BRIDGE_AGY_MAX_TENANTS) || 8);

const tenants = new Map();   // 键 -> { client, lastUse, seat? }
let idleTimer = null;
let clientFactory = null;    // 测试用：(opts) => AcpClient

/** 这个身份是不是要走自己的 agy 进程（注册用户）；管理员用主机上那个常驻进程。 */
export const isAgyTenant = (ctx) => !!ctx && ctx.kind === 'user' && !!ctx.user;

const tenantId = (ctx) => tenantIdOf(ctx.user);
/** 没进沙箱的成员的 agy gemini 目录（--gemini-dir）。 */
export const tenantGeminiDir = (ctx) => tenantRootOf(ctx.user);
/** 这个身份键名下的全部登记（进沙箱的可能有好几个账号）。 */
const entriesOf = (key) => [...tenants].filter(([k]) => k === key || k.startsWith(key + '|'));

const isBusy = (c) => c.turns.size > 0 || c.preparingTurns > 0 || c.pendingPermissions.size > 0 || c.pendingQuestions.size > 0;

// 到上限时腾一个位置：收掉闲得最久的那个；全都在忙就腾不出来。只拿来看旧会话的（closed）没有进程，不算
const running = () => [...tenants.values()].filter((t) => !t.closed);
function makeRoom() {
  if (running().length < MAX_TENANTS) return true;
  let pick = null;
  for (const [key, t] of tenants) {
    if (t.closed || isBusy(t.client)) continue;
    if (!pick || t.lastUse < pick.t.lastUse) pick = { key, t };
  }
  if (!pick) return false;
  try { pick.t.client.shutdown(); } catch {}
  tenants.delete(pick.key);
  return true;
}
/** 这个人的 agy 数据目录（会话库、brain 产物都在里面）。 */
export function tenantDataDir(ctx) {
  const member = boxed(ctx);
  return member ? agyData(member) : path.join(tenantRootOf(ctx.user), 'antigravity-cli');
}
/** 守卫放行读写的产物目录：自带生图的成品、agy 的草稿区。 */
export function tenantArtifactDirs(ctx) {
  const data = tenantDataDir(ctx);
  return [path.join(data, 'brain'), path.join(data, 'scratch')];
}
/** 守卫只许读的目录：agy 给 bridge 工具生成的参数表（只开 bridge 这一份，别的服务与上层目录不开）。 */
export function tenantReadOnlyDirs(ctx) {
  return [path.join(tenantDataDir(ctx), 'mcp', AGY_BRIDGE_SERVER)];
}

function ensureIdleTimer() {
  if (idleTimer) return;
  idleTimer = setInterval(() => {
    for (const [key, t] of tenants) {
      const c = t.client;
      if (isBusy(c) || (t.seat && c.bgHandlers?.hasAnyProtectedBackground?.())) { t.lastUse = Date.now(); continue; }
      if (Date.now() - t.lastUse > (t.spare?.() ? SPARE_IDLE_MS : IDLE_MS)) {
        try { c.shutdown(); } catch {}
        tenants.delete(key);
      }
    }
    if (!tenants.size) { clearInterval(idleTimer); idleTimer = null; }
  }, 60_000);
  idleTimer.unref?.();
}

/** 没有能用的账号、或服主没给用：不起进程，只拿来看旧会话。why() = 此刻的原因，真要用的时候说。 */
function closedClient(ctx, why) {
  const key = ctx.key + '|';
  if (!tenants.has(key)) {
    const launch = async () => { const { title, message } = why(); throw Object.assign(new Error(`${title}。${message}`), { status: 409, code: 'no-account' }); };
    tenants.set(key, { client: new AcpClient({ label: 'closed:' + tenantId(ctx), dataDir: tenantDataDir(ctx), logFile: null, autoRecover: false, launch }), lastUse: Date.now(), closed: true });
    ensureIdleTimer();
  }
  const t = tenants.get(key);
  t.lastUse = Date.now();
  return t.client;
}
const seatOpts = (seat) => ({
  label: `member:${seat.member}|${seat.slot}`, dataDir: seat.temp ? null : agyData(seat.member), daemonCwd: daemonCwd(seat), logFile: seat.temp ? null : logFile(seat),
  maxIdleMountedSessions: BOXED_IDLE_SESSIONS, processPerSession: !seat.temp, autoRecover: !seat.temp,
  launch: () => launcher(seat),
  // 官方的两种登录：Google 账号照登录文件来，不用再说；API Key 要先选一次
  afterInit: seat.kind === 'apikey' ? (client) => client._requestRaw('authenticate', { methodId: 'gemini-api-key' }, 20_000) : null,
});
let launcher = launchSeat;
/** 测试用：换掉「在沙箱里起进程」那一步。 */
export function _setLauncherForTest(fn) { launcher = fn || launchSeat; }
const temps = new Set();   // 临时起的（读额度）：{ seat, client }。不算在用的进程，收回时一并停
/** 临时起一个座位上的进程，use(client) 跑完就停。 */
export async function withSeat(seat, use) {
  const t = { seat, client: new AcpClient(seatOpts(seat)) };
  temps.add(t);
  try { return await use(t.client); } finally { temps.delete(t); t.client.shutdown(); }
}
const dropTemps = (match) => { for (const t of temps) if (match(t.seat)) { try { t.client.shutdown(); } catch {} } };

/**
 * 会话要在 to 上打开、或接着跑了：别的座位上不许还开着，也不留旧内容——两边各开各的，后来的那个会接着旧状态说话。
 * 开着的那边内存里的历史带过来，少一次整份回放。调用方拿着这个会话的锁（几个座位共用一张锁表）。
 */
async function takeOver(key, to, sid) {
  for (const from of entriesOf(key).map(([, t]) => t.client).filter((c) => c !== to)) {
    if (from.turns.has(sid)) throw Object.assign(new Error('该会话正在生成回复，请连接实时输出'), { status: 409 });
    if (from.mountedSessions.has(sid)) {
      const hist = from.historyUpdates.get(sid), mount = from.mountedSessions.get(sid);
      if (hist) to.seedHistory(sid, hist, { rawUsage: from.historyRawUsages.get(sid) || null, force: true });
      await from.closeUnlocked(sid).catch((e) => { try { letGo(from, e); } catch (busy) { from.mountedSessions.set(sid, mount); throw busy; } });
    }
    from.forgetSession(sid);
  }
}
// 关会话没有回音：那边可能还开着旧的，不能在这边再开一份。没有别的事就整个停掉；正忙着（别的会话派出去的后台活也算），就让他稍后再试。
// 明确回了错的（本来就没开着）不算
function letGo(from, e) {
  if (!/请求超时/.test(String(e?.message || ''))) return;
  if (isBusy(from) || from.bgHandlers?.hasAnyProtectedBackground?.()) throw Object.assign(new Error('原账号上的会话未能关闭，请稍后重试'), { status: 503 });
  const at = [...tenants].find(([, t]) => t.client === from);
  if (at) drop(...at);
}
/** 这一轮要在 client 上跑：先把会话接过来。 */
export const claimSession = (ctx, client, sid) => client._withSessionLock(sid, () => takeOver(ctx.key, client, sid));

const FULL = () => Object.assign(new Error('同时在用 Antigravity 的成员已到上限，请稍后再试。'), { status: 503 });
/** 一个座位上的进程（懒启动）。 */
export function seatClient(ctx, seat) {
  const key = `${ctx.key}|${seat.slot}`;
  let t = tenants.get(key);
  if (!t) {
    if (!makeRoom()) throw FULL();
    // spare：不再是他当前的账号，闲下来早点收
    const { sessionLocks } = entriesOf(ctx.key).find(([, x]) => x.seat)?.[1].client || {};
    t = { client: new AcpClient({ ...seatOpts(seat), sessionLocks, beforeMount: (to, sid) => takeOver(ctx.key, to, sid) }), spare: () => pickAgy(ctx)?.accountId !== seat.accountId };
    tenants.set(key, t);
    ensureIdleTimer();
  }
  Object.assign(t, { seat, lastUse: Date.now() });   // 账号改了名字，留最新的
  return t.client;
}
/** 他名下此刻开着某个会话的进程。 */
export const holdersOf = (ctx, sid) => entriesOf(ctx.key).map(([, t]) => t.client).filter((c) => c.mountedSessions.has(sid));
/** 这个会话此刻开在他的哪几个账号上（交接好的只有一个）。 */
export const seatsHolding = (ctx, sid) => entriesOf(ctx.key).filter(([, t]) => t.seat && t.client.mountedSessions.has(sid)).map(([, t]) => t.seat.accountId);
/** 会话还离不开原来那个进程：正在跑，或者后台还有它派出去的活（关掉会一起停）。 */
const pinned = (ctx, sid) => entriesOf(ctx.key).find(([, t]) => t.seat && t.client.mountedSessions.has(sid) && (t.client.turns.has(sid) || t.client.bgHandlers?.hasAliveBackground?.(sid)))?.[1] || null;
/** 进沙箱的成员这一轮（或看这个会话时）用哪个座位。null = 没有能用的账号。 */
export function seatFor(ctx, sid = '', { model = '' } = {}) {
  const lane = runningLane(ctx, sid);   // 正在核对用量、换账号的那一会儿进程上是空的，也还归这一轮
  if (lane) return lane.seat;
  const at = sid ? pinned(ctx, sid) : null;
  // 那个账号用尽了、停用了就不等它：后台的活在它上面也做不下去
  if (at && (at.client.turns.has(sid) || canUse(ctx, at.seat.accountId, model))) return at.seat;
  const p = pickAgy(ctx, { model });
  return p?.side === 'own' ? seatOf(ctx, p.accountId) : null;
}

/** 他此刻为什么用不了：{ title, message }；用得了回 null。 */
export function refusalOf(ctx) {
  if (!isAgyTenant(ctx)) return null;
  const p = pickAgy(ctx);
  return p ? (p.side === 'none' ? p : null) : lendsAgy(ctx) ? null : NOT_LENT;
}

/** 这个注册用户的 agy 进程（懒启动；闲置自动退出，下次用到再起）。sid / model：进沙箱的成员据此定用哪个账号。 */
export function tenantClient(ctx, sid = '', { model = '' } = {}) {
  if (!isAgyTenant(ctx)) throw new Error('tenantClient: 不是注册用户身份');
  if (boxed(ctx)) {
    const seat = seatFor(ctx, sid, { model });
    return seat ? seatClient(ctx, seat) : closedClient(ctx, () => refusalOf(ctx) || NOT_LENT);
  }
  // 服主不向成员提供服务器的账号：旧会话照样能看
  if (!lendsAgy(ctx)) return closedClient(ctx, () => NOT_LENT);
  // 守卫被认定没生效的（guard/liveness.mjs）：不再给他起进程
  if (guardBroken(ctx.key)) throw Object.assign(new Error(GUARD_BROKEN_MESSAGE), { status: 503 });
  let t = tenants.get(ctx.key);
  if (!t) {
    if (!makeRoom()) throw FULL();
    const dir = tenantRootOf(ctx.user);
    const user = ctx.user;
    const opts = {
      label: 'tenant:' + tenantId(ctx),
      extraArgs: ['--gemini-dir', dir],
      upstreamScope: 'member',
      // 不把 bridge 自己的环境变量原样交给成员的进程：里面有 bridge 的内部变量与各种密钥（BRIDGE_*、*_TOKEN、*_KEY…），
      // 成员在自己的 agy 里跑一句 `Get-ChildItem env:` 就全看见了。与成员的 Claude CLI 同一套清洗；
      // 完全信任档保留真实用户目录与代理变量（agy 的登录态在用户目录里，联网要走代理）。
      env: memberProcessEnv(process.env, { shell: true }),
      // 占位目录落在系统临时目录下（不进主仓库，避免把主仓库 AGENTS.md 注入成员会话），各进程按人分槽
      daemonCwd: defaultDaemonCwd(`tenant-${tenantId(ctx)}`, DATA_ROOT),
      logFile: path.join(dir, 'acp.log'),
      dataDir: path.join(dir, 'antigravity-cli'),
      // 每次起进程前重装守卫：脚本、令牌、端口都以此刻为准。装不上就不起进程——没有守卫的 agy 不能给注册用户用
      beforeSpawn: () => installGuard({
        configDir: path.join(dir, 'config'),
        api: `http://127.0.0.1:${PORT}`,
        token: mintAgentDeviceToken(user, 'agy'),
      }),
    };
    t = { client: clientFactory ? clientFactory(opts, ctx) : new AcpClient(opts), lastUse: Date.now() };
    tenants.set(ctx.key, t);
    ensureIdleTimer();
  }
  t.lastUse = Date.now();
  return t.client;
}

/** 现在起着的全部成员进程（号池变化时让它们换登录，见 acp/index.mjs） */
export function liveTenantClients() {
  return [...tenants.values()].map((t) => t.client);
}

/** 他名下登记着的全部进程（不为了查状态去起进程）；进沙箱的成员可能有好几个账号的。 */
export const peekTenantClients = (ctx) => (isAgyTenant(ctx) ? entriesOf(ctx.key).map(([, t]) => t.client) : []);
export const peekTenantClient = (ctx) => peekTenantClients(ctx)[0] || null;

function drop(key, t) {
  try { t.client.shutdown(); } catch {}
  if (tenants.get(key) === t) tenants.delete(key);
}
export function shutdownTenant(ctx) {
  const all = isAgyTenant(ctx) ? entriesOf(ctx.key) : [];
  for (const [k, t] of all) drop(k, t);
  return all.length > 0;
}
/** 收掉符合条件的座位（移除账号、停用成员、服主关了开关）。match(座位)，回收了几个。 */
export function dropSeats(match) {
  const all = [...tenants].filter(([, t]) => t.seat && match(t.seat));
  for (const [k, t] of all) drop(k, t);
  dropTemps(match);
  return all.length;
}
/** 某个座位上的进程（没开着回 null）。 */
export const liveSeat = (member, accountId) => [...tenants.values()].find((t) => t.seat?.member === member && t.seat.accountId === accountId && t.client.proc)?.client || null;

/**
 * 账号被停用 / 删除 / 降成普通档：收掉他的 agy 进程（在跑的轮由调用方先中止）；purge 时连他的 agy 数据一起删
 *（会话库、产物、守卫配置——账号都没了，留着就是没人管的残留）。key = 身份键（u:<账号 id>）。
 */
export function endTenantByKey(key, { userId = '', purge = false } = {}) {
  const all = key ? entriesOf(String(key)) : [];
  for (const [k, t] of all) drop(k, t);
  if (userId) dropTemps((s) => s.member === userId);
  const stopped = all.length > 0;
  let purged = false;
  if (purge && userId) {
    const dir = tenantRootOf(userId);
    // 目录名由账号 id 算出来，必须确实在租户根下面一层才删
    if (path.dirname(dir) === TENANT_ROOT) {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); purged = true; } catch {}
    }
  }
  return { stopped, purged };
}

/** 守卫没生效：记下来、收掉他的进程（在跑的轮由调用方中止）。之后 tenantClient 不再给他起。 */
export function tripTenantGuard(ctx, why = '') {
  if (!isAgyTenant(ctx)) return;
  markGuardBroken(ctx.key, why);
  shutdownTenant(ctx);
}

// 测试里成员进程换成假 agy（不会来问守卫）时默认不探活；专门测探活的用例自己打开
let livenessInTest = false;
export const guardLivenessOn = () => !clientFactory || livenessInTest;
export function setGuardLivenessForTest(on) { livenessInTest = !!on; }

/** 成员进程的概况（控制台用）：起着几个、几个在忙。 */
export function tenantStats() {
  const all = running();
  return { count: all.length, busy: all.filter((t) => isBusy(t.client)).length, max: MAX_TENANTS };
}

export function shutdownTenants() {
  for (const t of tenants.values()) { try { t.client.shutdown(); } catch {} }
  tenants.clear();
  dropTemps(() => true);
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
}

/** 全部租户进程（管理员控制台的状态、空闲重启的忙闲判断用）。 */
export function allTenantClients() {
  return [...tenants.values()].map((t) => t.client);
}

export function setTenantClientFactoryForTest(fn) {
  shutdownTenants();
  clientFactory = fn || null;
}

process.once('exit', () => { try { shutdownTenants(); } catch {} });
