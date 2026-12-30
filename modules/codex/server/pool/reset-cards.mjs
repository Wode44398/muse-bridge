// 重置卡（Codex 的额度重置）：逐张列出、用掉一张。张数跟着平常读额度一起来（limits.mjs 的 resetCredits），
// 每张的名字与到期时间上游要另查一次，只在有人打开账号页时读。

import { randomUUID } from 'node:crypto';
import { getAccount, listAccounts, sameLogin } from './accounts.mjs';
import { ensureHost, hostOf, hostStatus, probeHost } from './hosts.mjs';
import { clearCooldown, cooling, isAuthError, readLimits, readLimitsWithCredits } from './limits.mjs';
import { loggedIn } from './router.mjs';

const KEEP_MS = 15 * 60_000;   // 比前端留编号的时间（lib/codex/reset-cards.js 的 KEEP）长一些
const SETTLE_MS = 5_000;
const UNKNOWN = '未能确认重置卡是否已使用。10 分钟内重试不会重复扣除。';
const tries = new Map();   // 账号 -> 最近一次 { key, creditId, at, asked, outcome }；outcome 空着 = 发出去了、没等到结果；asked：哪些请求算在这一次里
const using = new Set();   // 正在用卡的账号

const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const ms = (sec) => (Number(sec) > 0 ? Number(sec) * 1000 : null);
const line = (s) => String(s || '').trim().slice(0, 300);

function accountWithCards(id) {
  const a = getAccount(id);
  if (!a) throw err(404, '账号不存在');
  if (a.kind === 'apikey') throw err(400, 'API Key 账号没有重置卡', 'no-cards');
  if (a.disabled) throw err(409, '该账号已停用', 'account-disabled');
  if (!loggedIn(a)) throw err(409, '该账号尚未登录', 'not-signed-in');
  return a;
}

/** 上游的一份 → 界面用的：只留可用的，快到期的在前。cards 为 null = 只知道张数、读不到明细（上游的明细接口可能单独失败）。 */
export function cardsView(summary) {
  const count = Math.max(0, Number(summary?.availableCount) || 0);
  if (!Array.isArray(summary?.credits)) return { count, cards: count ? null : [] };
  const cards = summary.credits.filter((c) => c?.id && c.status === 'available').map((c) => ({
    id: String(c.id), title: line(c.title), description: line(c.description), grantedAt: ms(c.grantedAt), expiresAt: ms(c.expiresAt),
  })).sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  // 明细里一张可用的都没有、张数却不是零：两处对不上，按只知道张数处理，不说成没有
  return { count, cards: count && !cards.length ? null : cards };
}

/** 这个账号的重置卡。进程停着就起一次来读，没人接着用几分钟后自己停。 */
export async function listResetCards(id) {
  accountWithCards(id);
  const server = ['stopped', 'stopping'].includes(hostStatus(id).state) ? await probeHost(id) : hostOf(id);
  if (!server) throw err(404, '账号不存在');
  const { credits } = await readLimitsWithCredits(id, server);
  if (!credits) throw err(502, '未能读取重置卡信息', 'unknown');
  return cardsView(credits);
}

async function consume(id, server, one) {
  one.at = Date.now();
  try {
    const r = await server.request('account/rateLimitResetCredit/consume', { idempotencyKey: one.key, ...(one.creditId ? { creditId: one.creditId } : {}) }, 30_000);
    if (['reset', 'alreadyRedeemed', 'nothingToReset', 'noCredit'].includes(r?.outcome)) return r.outcome;
  } catch (e) {
    const why = String(e?.message || e);
    console.warn(`[codex] 使用重置卡没有得到结果（${id}）：`, why.split('\n')[0].slice(0, 200));
    if (isAuthError(why)) throw err(409, '账号登录已失效，请重新登录', 'auth');
  }
  throw err(502, UNKNOWN, 'unknown');
}

/** 额度重置了：解开冷却。同一个 ChatGPT 账号的另一份登录用的是同一份额度，它还冷却着，选号会连这个账号一起跳过。 */
function thaw(id) {
  clearCooldown(id);
  const a = getAccount(id);
  for (const b of listAccounts()) if (b.id !== id && sameLogin(a, b) && cooling(b.id)?.reason !== 'auth') { clearCooldown(b.id); readLimits(b.id, { force: true }).catch(() => {}); }
}

/**
 * 用掉一张。creditId 不给就由上游挑下一张。用了撤不回来，所以同一个账号短时间内再来的，先看上一次：
 * - 没等到结果的，可能已经用掉了：不管这次点的是哪一张，都带原来的编号把那一次问清楚，上游认得出是同一次；
 * - 已经用成、只是回包没送到的（带着同一个 idempotencyKey 再来）：照用成了答，不再发。
 */
export async function useResetCard(id, { creditId = '', idempotencyKey = '' } = {}) {
  accountWithCards(id);
  if (using.has(id)) throw err(409, '正在使用重置卡，请稍候', 'busy');
  using.add(id);
  try {
    const server = await ensureHost(id);
    const kept = tries.get(id), last = kept && Date.now() - kept.at < KEEP_MS ? kept : null;
    const begin = () => { const one = { key: idempotencyKey || randomUUID(), creditId, at: 0, asked: new Set(), outcome: '' }; tries.set(id, one); return one; };
    let one = last && (!last.outcome || (idempotencyKey && last.asked.has(idempotencyKey))) ? last : begin();
    if (idempotencyKey) one.asked.add(idempotencyKey);
    if (!one.outcome) {
      let outcome = await consume(id, server, one);
      // 上一次问清楚了，没用成（那张卡不在了）；这次点的是另一张，接着用它
      if (outcome === 'noCredit' && one === last && one.creditId !== creditId) { one = begin(); if (one.key === last.key) one.key = randomUUID(); if (idempotencyKey) one.asked.add(idempotencyKey); outcome = await consume(id, server, one); }
      if (outcome === 'nothingToReset') { tries.delete(id); throw err(409, '当前额度无需重置，重置卡未使用', outcome); }
      if (outcome === 'noCredit') { tries.delete(id); throw err(409, one.creditId ? '该重置卡已使用或已过期' : '此账号暂无可用的重置卡', outcome); }
      one.outcome = outcome;
    }
    thaw(id);
    // 额度已经重置了，后面这次读不到也不算失败
    const now = await readLimitsWithCredits(id, server).catch(() => null);
    // 读回来还是用满的，这个账号会被重新冷却到旧的重置时间、一直选不上：过几秒再读一次
    if (cooling(id)) setTimeout(() => { readLimits(id, { force: true }).catch(() => {}); }, SETTLE_MS).unref?.();
    return { outcome: one.outcome, limits: now?.limits || null, ...(now?.credits ? cardsView(now.credits) : { count: null, cards: null }) };
  } finally { using.delete(id); }
}

export function _resetCardsForTest() { tries.clear(); using.clear(); }
