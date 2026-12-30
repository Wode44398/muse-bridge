// 换号。两个时机：
//   开跑前（relocation）：会话钉着的号冻结、删了、额度用尽、登录失效，或者用户之后亲手切过当前账号，先把会话迁过去再跑；
//   跑到一半撞了线（switchAfterLimit）：原号进冷却，迁到下一个能用的号，由编排请 Codex 接着做。
// 都要把会话记录搬到那个号的目录里（pool/migrate.mjs）。

import { setThreadAccount, threadPlacedAt } from '../../ownership.mjs';
import * as pool from '../../pool/index.mjs';
import { isAuthError, isLimitError, markLimited, cooling } from '../../pool/limits.mjs';
import { eligible, loggedIn, nextAccount, pickAccount, spent } from '../../pool/router.mjs';
import { migrateThread } from '../../pool/migrate.mjs';
import { LOCAL_ID, activeAccountId, activePickedAt, getAccount, routerSettings } from '../../pool/accounts.mjs';

const AUTH_HOLD_MS = 30 * 60_000;   // 登录失效的号先让选号绕开这么久

/** 没跑成、换个号可能接着跑的原因：'limit' 额度用尽、'auth' 登录失效；不是这两种就是 ''。 */
export function switchCause(r) {
  if (!r?.isError || r.status === 'interrupted') return '';
  return isLimitError(r.errorMsg, r.errorInfo) ? 'limit' : isAuthError(r.errorMsg, r.errorInfo) ? 'auth' : '';
}

/**
 * 换过去又没跑成，还接不接着往下换：明说额度用尽、登录失效的才接着。只说「请求太多」的可能是一时的限流，
 * 一路换下去会把每个号都记成冷却。
 */
export const surelyOut = (r) => switchCause(r) === 'auth' || /usage[_ ]?limit/i.test(`${JSON.stringify(r?.errorInfo || '')} ${String(r?.errorMsg || '').slice(0, 400)}`);

/** 登录失效没换成号时说的话，要说得出他该去哪：本机账号的登录归桌面版管；API Key 没有重新登录；成员动不了服务器的账号。 */
function authText(ctx, id) {
  if (ctx?.kind !== 'admin') return '此账号的登录已失效，请联系管理员。';
  if (id === LOCAL_ID) return '本机账号的登录已失效，请在 Codex 桌面版中重新登录。';
  if (getAccount(id)?.kind === 'apikey') return '此账号的 API Key 已失效，请在设置 › Codex › 账号中重新添加。';
  return '此账号的登录已失效，请在设置 › Codex › 账号中重新登录。';
}

const PINNED = new Set(['account-gone', 'account-disabled', 'account-pending', 'account-frozen']);
/** 开跑前就因为会话钉着的号用不了而拒的：带上是哪个号，界面据此给「切换账号继续」。kind 'account' = 原因看错误正文。 */
export const pinnedLimit = (accountId, e) => (PINNED.has(e?.code) ? { limit: { accountId, until: null, switched: false, kind: 'account' } } : {});

/**
 * 记下这个号这会儿用不了（进冷却），并给出错误事件要带的东西。cause 见 switchCause。
 * @returns {{ limit:object|null, said:string }}
 *   limit：没跑成的是哪个号 { accountId, until, switched, kind?, reason? }，前端据此给「切换账号继续」；kind 'auth' = 登录失效
 *   said：该换成这句话说的原因（空 = 照原话报）
 */
export function stuck(ctx, accountId, cause) {
  const auth = cause === 'auth';
  // 模型中心的额度、Key 是上游服务的：不记冷却，Key 失效照原话报
  if (accountId === 'hub') return { limit: auth ? null : { accountId, until: null, switched: false, reason: 'hub' }, said: '' };
  markLimited(accountId, auth ? { until: Date.now() + AUTH_HOLD_MS, reason: 'auth' } : {});
  return {
    limit: { accountId, until: auth ? null : cooling(accountId)?.until || null, switched: false, ...(auth ? { kind: 'auth' } : {}) },
    said: auth ? authText(ctx, accountId) : '',
  };
}

/** 没跑成又不再换号的那一轮：结果里带上是哪个号、为什么（stuck 或 switchAfterLimit、switchSeat 给的）。 */
export const withStuck = (r, { limit, said }) => ({ ...r, limit, ...(said ? { errorMsg: said, said: true } : {}) });

/**
 * 在 accountId 上没跑成的会话接下来能换到哪个号；不换回 ''。模型中心的会话不换：换到 ChatGPT 号上提供方对不上。
 * 没开自动换号，但这一轮跑着的时候用户已经亲手切到了另一个号，照他选的。
 */
export function nextFor(ctx, { accountId, threadId, model = null }) {
  return accountId === 'hub' ? '' : nextAccount(ctx, accountId, { model }) || handPicked(ctx, threadId, accountId);
}

/**
 * @returns {Promise<{ route:object|null, limit:object|null, said?:string }>}
 *   route：接手的号（已迁好会话、改好 sidecar）；null = 不换（选号关、无缝换号关、没有可用的号、迁移失败）；limit / said 见 stuck
 */
export async function switchAfterLimit(ctx, { route, threadId, model, cause = 'limit' }) {
  const { limit, said } = stuck(ctx, route.accountId, cause);
  const toId = nextFor(ctx, { accountId: route.accountId, threadId, model });
  if (!toId) return { route: null, limit: { ...limit, reason: 'no-switch' }, said };
  try {
    if (threadId) {
      await migrateThread({ ctx, threadId, fromId: route.accountId, toId, onCopied: () => setThreadAccount(ctx, threadId, toId) });
    }
    const next = await pool.serverForTurn(ctx, { accountId: toId, sessionId: threadId || null, model });
    return { route: next, limit: { ...limit, switched: true, to: toId } };
  } catch (e) {
    return { route: null, limit: { ...limit, reason: 'migrate-failed', error: String(e?.message || e).slice(0, 300) }, said };
  }
}

/** 会话落到 fromId 之后，用户又亲手把当前账号切成了别的：回那个号；没切过、那个号此刻用不了、当前账号不由用户定的，回 ''。 */
function handPicked(ctx, threadId, fromId) {
  const to = activeAccountId(), r = routerSettings();
  if (to === fromId || (r.enabled && r.strategy !== 'fill')) return '';
  return activePickedAt() > threadPlacedAt(threadId) && eligible(ctx).some((a) => a.id === to) ? to : '';
}

/**
 * 已有的会话开跑前要不要先换个号：
 *   原号冻结、删了 → 一定要走，不看选号开没开：两种都是管理员明说「别用这个号」，删掉的不迁这个会话就再也续不上；
 *   用户之后亲手切过当前账号 → 跟过去（从桌面版导入的不跟，桌面版还在用那份记录）；
 *   原号额度用尽、登录失效 → 选号开着按选号挑，关着用当前账号；都用不了就不动，由这一轮照实报。
 * 只是停用的不替他换：那个号随时可能再启用；他停用之后又亲手切了当前账号，就是要换了。
 * @param {{ threadId:string, fromId:string, model?:string|null, desktop?:boolean, peek?:boolean }} o  peek：只看会不会换（预热用）
 * @returns {{ to:string, reason:string }|null}
 */
export function relocation(ctx, { threadId, fromId, model = null, desktop = false, peek = false }) {
  if (fromId === 'hub') return null;
  const leave = pool.mustLeave(fromId);
  if (leave) { const to = heir(ctx, { model, fromId }); return to ? { to, reason: leave } : null; }
  const a = getAccount(fromId);
  if (!a) return null;   // 注册表读不出来
  const out = spent(a), hand = out || !desktop ? handPicked(ctx, threadId, fromId) : '';
  if (hand) return { to: hand, reason: 'picked' };
  if (!out || a.disabled) return null;
  const exclude = [fromId], active = activeAccountId();
  const to = !routerSettings().enabled ? eligible(ctx, { exclude }).find((x) => x.id === active)?.id
    : peek ? eligible(ctx, { exclude })[0]?.id : pickAccount(ctx, { model, exclude }).accountId;
  return to ? { to, reason: cooling(fromId)?.reason === 'auth' ? 'auth' : 'rate-limit' } : null;
}

/** 照 relocation 说的迁。迁不动回 false：会话留在原号上，随后照实报原因。 */
export async function moveTo(ctx, { threadId, fromId, toId }) {
  try {
    await migrateThread({ ctx, threadId, fromId, toId, onCopied: () => setThreadAccount(ctx, threadId, toId) });
    return true;
  } catch (e) {
    console.warn('[codex] 会话换号失败：', e?.message || e);
    return false;
  }
}

const STEP_MS = 100, QUEUED_MAX_MS = 12_000, IDLE_MAX_MS = 3_000;
/**
 * 一轮撞线收场时，Codex 会接着把排队的消息在同一个号上一条条开跑，多半当场也撞。等它们都收了才迁得动（在跑的会话不能迁）；
 * 这期间撞掉的由认领者记进 list（adopt.mjs），换过去一起做。有号可换时才调：别的时候各条照常自己报。
 * @returns {Promise<{ go:boolean, list:Array<{ turnId:string, text:string, attachments:object[] }> }>} go false = 有一条跑起来了（号又能用了），或用户停了：别换
 */
export async function takeQueued(server, threadId, gen) {
  gen.tookQueue = true;   // 不清：换号要好几秒，这期间认领到的轮得等这一轮收尾才占得到槽
  const list = gen.handover = [], idle = await drained(server, threadId, gen);
  gen.handover = null;   // 之后再撞的各报各的
  return { go: idle && !gen.abort.signal.aborted, list };
}

async function drained(server, threadId, gen) {
  const waiting = async () => { try { return (await server.request('thread/queue/list', { threadId, limit: 1 }, 5_000))?.data?.length > 0; } catch { return false; } };
  let at = null, since = Date.now();
  // 上一条收了到下一条开跑之间有个空档：连着三次都没在跑、队列也空了才算完；队列一直不动的（Codex 把它停住了）不一直等
  for (let quiet = 0; !gen.abort.signal.aborted;) {
    await new Promise((r) => { setTimeout(r, STEP_MS); });
    const turn = server?.turns?.get(threadId) || null;
    if (turn !== at) {
      // 刚收掉的那条不是撞限额收场的：这个号能用
      if (at && !switchCause({ isError: true, errorMsg: at.errorMsg, errorInfo: at.errorInfo })) return false;
      at = turn;
      since = Date.now();
    }
    if (turn && Date.now() - since > QUEUED_MAX_MS) return false;
    quiet = turn ? 0 : quiet + 1;
    // 查队列的工夫里下一条可能正好开跑：回来再看一眼
    if (quiet >= 3 && (Date.now() - since > IDLE_MAX_MS || !await waiting()) && !server?.turns?.get(threadId)) return true;
  }
  return true;
}

// 选号关着时 pickAccount 对管理员直接回当前号，不看它登没登录、在不在冷却（那一轮自己会报）。替会话换号不能这样：
// 删掉当前号后，当前号会退回本机账号，它多半没登录过。先要此刻能用的，都不行才用登录着的那个当前号（额度用尽的，过去等恢复）
function heir(ctx, { model, fromId }) {
  const exclude = [fromId], first = pickAccount(ctx, { model, exclude }).accountId;
  const fit = eligible(ctx, { model, exclude }), list = fit.length ? fit : eligible(ctx, { exclude });
  if (list.length) return list.some((a) => a.id === first) ? first : list[0].id;
  return first && first !== fromId && loggedIn(getAccount(first)) ? first : null;
}

// 收到了消息、还没占住 gen 的（在等迁移、在换号，记录大的要几秒）：停止接口在 gen 表里找不到它们，记在这里
const entering = new Map();   // threadId -> Set<{ stopped, leave }>
/** 从收到消息到占住 gen（或被拒）之间挂着；leave 之后停止就走 gen 那条路了。 */
export function enter(threadId) {
  const all = entering.get(threadId) || new Set();
  const door = { stopped: false, leave() { all.delete(door); if (!all.size && entering.get(threadId) === all) entering.delete(threadId); } };
  entering.set(threadId, all.add(door));
  return door;
}
/** 停止接口没找到在跑的轮时调（调用方已核过归属）。 */
export function stopEntering(threadId) { for (const d of entering.get(threadId) || []) d.stopped = true; }
