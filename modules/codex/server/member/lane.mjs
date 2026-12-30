// 进沙箱的成员的一轮，从开跑到收尾：占住服主给的额度、记下花的是谁的、断在门上的把话说明白、该换号的换号。
// 编排在 agents/codex.mjs（发消息）与 agents/codex/adopt.mjs（Codex 自己续跑）；别的身份没有这一层。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { noteSource, takeLent } from '@bridge/core/runtime/member-accounts.mjs';
import { doorNote, holdAdmitted } from '@bridge/core/runtime/member-accounts/lease.mjs';
import { noteTurnUsage } from '@bridge/core/runtime/audit-log.mjs';
import { quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { noteTurnStart } from '@bridge/core/users.mjs';
import { readThreadMeta } from '../codex-history.mjs';
import { setThreadAccount } from '../ownership.mjs';
import { routerSettings } from '../pool/accounts.mjs';
import { cooling, isAuthError, isLimitError, markLimited, noteHealthy } from '../pool/limits.mjs';
import { migrateThread } from '../pool/migrate.mjs';
import { pickCodex, sayWhy, settlePick } from './pick.mjs';
import { keepAuth } from './creds.mjs';
import { routeOf } from './place.mjs';
import { AGENT, dropSeats, seatOf } from './seats.mjs';

const AUTH_HOLD_MS = 30 * 60_000;
const failed = (r) => !!r && r.isError && r.status !== 'interrupted';

/**
 * 会话此刻待在这一边，是不是靠「不可用时改用另一边」：他选的是另一边，也没有点名让这个会话留在这个号上。只看他选了什么，不看此刻
 * 换不换得动（换过来的这一轮可能正好用完额度）。每一轮都记进来源台账，之后换回来时才分得清是「恢复」还是他自己改选了（place.mjs）。
 */
function onFallback(ctx, seat, sid) {
  const want = seat.hub ? '' : pickCodex(ctx)?.want;
  return !!want && (want === 'own') !== seat.own && readThreadMeta(sid, ctx.codexHist)?.pinAccount !== seat.accountId;
}

/** @param {{ billed?: boolean }} [o] billed = 开跑前已经过了服主给的额度闸、记过一轮 */
export function openLane(ctx, gen, { billed = false } = {}) {
  const member = boxed(ctx);
  if (!member) return null;
  const since = Date.now();
  let seat = null, sid = '', free = null, ownTokens = 0, seen = 0, counted = billed, told = null;
  const lane = {
    get seat() { return seat; },
    /** 这一轮过了服主给的额度闸、记过数了没有。 */
    get counted() { return counted; },
    /**
     * 接下来在这个座位上跑。要花服主的、开跑前又没过额度闸的（那时算出来花的是他自己的、Codex 自己续跑的），在这里过：过不了回 { title, message }，不能跑。
     */
    take(next) {
      seat = next;
      if (!seat.own) {
        const over = counted ? null : quotaBlock(member);
        if (over) return over;
        if (!counted) { counted = true; try { noteTurnStart(member); } catch {} }
        free ||= holdAdmitted(member);
      }
      if (sid) lane.started(sid);
      return null;
    },
    started(threadId) { sid = threadId; noteSource(ctx, { agent: AGENT, sid, side: seat.own ? 'own' : 'shared', ref: seat.own ? seat.accountId : '', auto: onFallback(ctx, seat, sid) }); },
    /** 他自己的账号花了多少：官方程序报的累计数，只用来给服主一个总量。 */
    used(total) { if (seat?.own && total > seen) ownTokens += total - seen; seen = Math.max(seen, total || 0); },
    /**
     * 一轮跑完了：结果换成该说的话。hit = 为什么没跑成、可能换个号接着跑（'limit' 'auth' 'quota' 'gone' 'changed'…），没有就是 ''。
     * 他自己的号信官方程序说的（错了也只影响他自己）；服主的号只看门上记下的。
     */
    settle(r) {
      if (gen.stopText) return { r, hit: '' };
      if (seat.own) {
        if (seat.hub) return { r, hit: '' };   // 他自己模型中心里的服务：换不换线路是网关的事，这里照实报
        if (r?.status === 'completed' && !r.isError) noteHealthy(seat.key);
        if (!failed(r)) return { r, hit: '' };
        if (isLimitError(r.errorMsg, r.errorInfo)) { markLimited(seat.key); return { r, hit: 'limit' }; }
        if (isAuthError(r.errorMsg, r.errorInfo)) { markLimited(seat.key, { until: Date.now() + AUTH_HOLD_MS, reason: 'auth' }); return { r: { ...r, errorMsg: '此账号的登录已失效，请在设置 › Codex › 账号中重新登录。', said: true }, hit: 'auth' }; }
        return { r, hit: '' };
      }
      // 门上记的原因只认一次：换过一次号以后又没跑成，可能是别的事，不能拿上一个号的原因来说
      const last = failed(r) ? doorNote(member, sid || r.threadId, since) : null, no = last === told ? null : last;
      told = last || told;
      return no ? { r: no.title ? { ...r, errorMsg: `${no.title}。${no.message || ''}`, said: true } : r, hit: no.why || no.kind } : { r, hit: '' };
    },
    /** 这一轮彻底完了（换过号的也只收一次）。 */
    close() {
      free?.();
      if (!seat) return;
      const lent = takeLent(member, sid);
      if (lent.tokens) noteTurnUsage(ctx, { billTo: member, accountId: seat.own ? '' : seat.accountId, tokens: lent.tokens, cost: lent.costUsd, source: 'chat' });
      if (ownTokens) noteTurnUsage(ctx, { own: true, tokens: ownTokens });
      if (seat.own) { try { keepAuth(seat); } catch {} }
    },
  };
  gen.codexLane = lane;
  return lane;
}

/** 换了号，在对话里说的那一句（界面写法在 web/src/lib/codex/thread/words.js switchText）。placed = placeTurn 的返回。 */
export const switchEvent = (sessionId, { from, route, reason, crossed, chose = '', back = '', pick }) => ({ type: 'account-switch', sessionId, from, to: route.accountId, reason: 'member', because: reason, crossed, chose, back, own: route.seat.own, label: pick.label });

/**
 * 没跑成的那一轮换到哪接着跑。返回同 agents/codex/switch.mjs switchAfterLimit，换成了的 route 之外另带 told（对话里那一句，同 switchEvent 的参数）。
 */
export async function switchSeat(ctx, { route, threadId, model, hit, billed = false }) {
  const seat = route.seat, limit = { accountId: seat.accountId, until: cooling(seat.accountId)?.until || null, switched: false };
  // kind: 'auth' = 不是额度用完，是登录失效：界面照原因写，不写几点恢复
  const stay = (reason, more = {}) => ({ route: null, limit: hit === 'limit' ? { ...limit, reason, ...more } : hit === 'auth' ? { ...limit, until: null, kind: 'auth', reason, ...more } : null });
  if (seat.hub) return { route: null, limit: null };   // 模型中心的会话不换到账号上去：提供方、型号都对不上
  if (hit === 'changed') { await dropSeats((s) => s.key === seat.key); const again = seatOf(ctx, seat.accountId); return again ? { route: routeOf(again), limit, told: null } : stay('no-switch'); }
  if (!['limit', 'auth', 'quota', 'gone'].includes(hit)) return stay('refused');
  const p = pickCodex(ctx, { model, billed });
  if (p.side === 'none' || !p.accountId || p.accountId === seat.accountId) return stay('no-switch');
  // 跨到另一边只认他打开了的「不可用时改用…」。这个会话是他点名放在这一边的话，两边会对不上，也不算他答应过
  if (seat.own !== (p.side === 'own') && !p.moved) return stay('no-switch');
  // 服主共享的几个号之间换不换，照服主的「会话中无缝切换账号」
  if (p.side === 'shared' && !seat.own && hit !== 'gone' && !(routerSettings().enabled && routerSettings().seamless)) return stay('no-switch');
  try {
    if (threadId) await migrateThread({ ctx, threadId, fromId: seat.accountId, toId: p.accountId, onCopied: () => setThreadAccount(ctx, threadId, p.accountId) });
    settlePick(p);
    const next = routeOf(seatOf(ctx, p.accountId), p.side);
    return { route: next, limit: { ...limit, switched: true, to: p.accountId }, told: { from: seat.accountId, route: next, reason: p.reason || sayWhy(hit), crossed: seat.own === (p.side === 'own') ? '' : p.side, pick: p } };
  } catch (e) { return stay('migrate-failed', { error: String(e?.message || e).slice(0, 300) }); }
}
