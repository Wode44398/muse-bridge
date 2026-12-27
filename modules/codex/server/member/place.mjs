// 进沙箱的成员：一轮在哪个号上跑。Codex 的会话钉在号上，换号 = 把会话记录迁过去（pool/migrate.mjs）。下面几种情形都在下一条
// 消息开跑之前先搬好再续聊，并在对话里说明：他换了用谁的账号；那个号移除、冻结、不再共享了，或自己的用尽了；
// 会话是从别的服务器迁来的（记在 moved-<他> 名下）；沙箱是后来才开的，记录还在服主那边的目录里。
import path from 'node:path';
import { lastSource, ownAccounts, ownPrefs } from '@bridge/core/runtime/member-accounts.mjs';
import { readThreadMeta } from '../codex-history.mjs';
import { HUB_ID, hubModelFor, hubSeat, resolveHubModel } from '../hub/provider.mjs';
import { ownsThread, setThreadAccount, threadAccount } from '../ownership.mjs';
import { LOCAL_ID, accountIsFrozen, getAccount } from '../pool/accounts.mjs';
import { touch } from '../pool/hosts.mjs';
import { lendBlock } from '../pool/lend.mjs';
import { cooling } from '../pool/limits.mjs';
import { findRollouts, migrateThread } from '../pool/migrate.mjs';
import { loggedIn } from '../pool/router.mjs';
import { kindGate, pickCodex, settlePick } from './pick.mjs';
import { AGENT, seatOf, seatServer } from './seats.mjs';

const err = (status, message, code) => Object.assign(new Error(message), { status, code });

/** 他此刻为什么用不了这个号：'' 能用。 */
export function reachWhy(ctx, seat) {
  if (!seat) return 'gone';
  if (seat.own) {
    const a = ownAccounts(seat.member, AGENT).find((x) => x.id === seat.accountId);
    return !a ? 'gone' : !kindGate(ctx, a.kind).ok ? 'closed' : a.broken ? 'auth' : a.frozen ? 'frozen' : '';
  }
  const a = getAccount(seat.accountId);
  return !a || a.disabled || a.pending || lendBlock(ctx, a) ? 'gone' : accountIsFrozen(a) ? 'frozen' : loggedIn(a) ? '' : 'auth';
}
const WHY = { gone: '原账号已移除或不再提供', closed: '原账号已停用', auth: '原账号的登录已失效', frozen: '原账号已冻结' };
/** 号用不了时抛出去的错。 */
export function refuseSeat(why) { return err(409, `此会话的 Codex 账号无法使用：${WHY[why] || WHY.gone}`, 'account-' + (why || 'gone')); }

/** 在这个号上跑一轮要的东西（同 pool/index.mjs serverForTurn 的返回，另带 key / seat）。 */
export function routeOf(seat, picked = 'fixed') {
  touch(seat.key);
  return { accountId: seat.accountId, server: seatServer(seat), home: seat.home, key: seat.key, seat, picked };
}

/** 会话现在在哪个座位上；接着跑的话还能留在那儿（stay），还是得照 p 换一个。只看，不搬东西。 */
function standing(ctx, threadId, fromId, p) {
  const cur = threadId ? seatOf(ctx, fromId) : null;
  if (!cur || reachWhy(ctx, cur)) return { cur, stay: false };
  // 他点名让这个会话留在这个号上的（侧车 pinAccount）：不管「使用的账号」选的是哪一边
  if (cur.own !== (p.side === 'own') && readThreadMeta(threadId, ctx.codexHist)?.pinAccount !== fromId) return { cur, stay: false };
  // 自己的用尽了、自己还有别的可换，才挪；服主那边的撞线由那一轮自己报（lane.mjs），规矩和没进沙箱时一样
  return { cur, stay: !(cur.own && p.side === 'own' && ownPrefs(cur.member, AGENT).autoNext && cooling(cur.accountId) && !cooling(p.accountId)) };
}
/** 下一条消息会不会先换号（预热用）。 */
export const staysPut = (ctx, threadId) => standing(ctx, threadId, threadAccount(threadId), pickCodex(ctx)).stay;
/** 模型中心那个进程里，服主共享的和他自己的服务都有：这一轮算谁的，看用的是哪个型号。别的座位原样回。 */
export const turnSeat = (ctx, seat, model) => (seat?.hub ? { ...seat, own: resolveHubModel(model, ctx)?.service.own === true } : seat);
/**
 * 下一条消息花的是不是他自己的账号（开跑前的额度闸用）。照编排（agents/codex.mjs）的规矩算：已有的会话走不走模型中心，
 * 由它所在的号定，型号改不了这一点；新会话看型号。不给会话、或给的不是他的 = 新会话。model = 这次点名的型号。
 */
export function paysSelfAt(ctx, threadId = null, model = null) {
  const at = threadId && ownsThread(ctx, threadId) ? threadAccount(threadId) || LOCAL_ID : '';
  if (at ? at === HUB_ID : resolveHubModel(model, ctx)) {
    return resolveHubModel(hubModelFor(ctx, model || (at && readThreadMeta(threadId, ctx.codexHist)?.model) || ''), ctx)?.service.own === true;
  }
  const p = pickCodex(ctx), { cur, stay } = p && at ? standing(ctx, threadId, at, p) : {};
  return stay ? cur.own : p?.side === 'own';
}

/** 模型中心的会话：沙箱是后来才开的，记录还在主机那边的话先搬过来。 */
export async function settleHub(ctx, threadId) {
  if (!recorded(hubSeat(ctx), threadId)) await migrateThread({ ctx, threadId, fromId: HUB_ID, toId: HUB_ID, seed: true, stripReasoning: false });
}

// 会话搬过家、还没在对话里说的：下一轮开跑时说（搬了以后那一轮可能没跑成，比如额度不够、压缩没起来）
const moves = new Map();
/** 这个会话有没有还没说的换号；取走就算说过了。 */
export function takeMove(threadId) { const m = moves.get(threadId) || null; moves.delete(threadId); return m; }

const recorded = (seat, id) => ['sessions', 'archived_sessions'].some((d) => findRollouts(path.join(seat.home, d), id).length > 0);

/**
 * @param {{ threadId?: string|null, fromId?: string|null, model?: string|null, billed?: boolean }} [o] billed 同 pickCodex
 * @returns {Promise<{ route, pick, from: string, reason: string, crossed: ''|'own'|'shared', chose?: ''|'own'|'shared', back?: ''|'own'|'shared' }>}
 *   from 有值 = 换了号（这个会话原来的号，或自己这边原来的当前号）；crossed = 按「不可用时改用…」换了边；back、chose = 换到了照他的选择
 *   该用的那一边，back 是自动换走以后那一边又能用了，别的都算 chose；
 *   没得用就抛，原因给人看
 */
export async function placeTurn(ctx, { threadId = null, fromId = null, model = null, billed = false } = {}) {
  const p = pickCodex(ctx, { model, billed }), { cur, stay } = standing(ctx, threadId, fromId, p);
  if (stay) {
    if (!seatServer(cur).loadedThreads.has(threadId) && !recorded(cur, threadId)) await migrateThread({ ctx, threadId, fromId, toId: fromId, seed: true, stripReasoning: false });
    return { route: routeOf(cur), pick: { ...p, side: cur.own ? 'own' : 'shared', accountId: fromId, label: cur.label }, from: '', reason: '', crossed: '' };
  }
  if (p.side === 'none') throw err(409, `${p.title}。${p.message}`, 'no-account');
  if (!p.accountId) throw err(503, '服务器的 Codex 账号暂不可用，所有账号均处于冷却、停用、冻结或未登录状态', 'none-available');
  const told = { pick: p, reason: p.reason, crossed: p.moved ? p.side : '' };
  if (!threadId) { settlePick(p); return { route: routeOf(seatOf(ctx, p.accountId), p.side), from: p.from?.id || '', ...told }; }

  const why = reachWhy(ctx, cur);
  await migrateThread({ ctx, threadId, fromId, toId: p.accountId, onCopied: () => setThreadAccount(ctx, threadId, p.accountId) });
  settlePick(p);
  // 从别的服务器迁来的，本来就没有「原账号」可说
  const moved = fromId === 'moved-' + p.member, turned = !moved && !why && !p.moved && cur.own !== (p.side === 'own') ? p.side : '';
  // 不是用不了才换的边：上一次是按开关自动换过去的、这一边又能用了，才叫恢复。别的（他改选了、关掉了开关、没选过而服主撤掉又放回）
  // 只说改用了谁的，不替他猜原因
  const back = turned && lastSource(ctx, AGENT, threadId)?.x && !cooling(p.accountId) ? turned : '', chose = back ? '' : turned;
  const now = { route: routeOf(seatOf(ctx, p.accountId), p.side), from: fromId, ...told, chose, back, reason: moved || turned ? '' : p.reason || WHY[why] || '' };
  moves.set(threadId, now);
  if (moves.size > 500) moves.delete(moves.keys().next().value);
  return now;
}
