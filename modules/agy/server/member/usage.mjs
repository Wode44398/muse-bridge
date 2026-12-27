// 成员自己账号的额度：问官方程序，不拿他的令牌去请求任何地方。官方在 ACP 会话里支持 /usage（不跑模型、不进会话记录），读它回的那段文字。
//   · 这个账号的进程开着、有空闲的会话 → 就在那个会话里问；
//   · 没开着 → 在他的沙箱里临时起一个，问完就停，什么都不留下。全服同时只起一个：小机器上一个就要两百多 MB。
import { ownAccount, updateOwn } from '@bridge/core/runtime/member-accounts.mjs';
import { groupInfo } from '../pool/quota.mjs';
import { tierToPlan } from '../pool/accounts.mjs';
import { forgetAccount, markCooling, noteCatalog, noteQuota, quotaOf } from './limits.mjs';
import { AGENT } from './seats.mjs';

const FRESH_MS = 5 * 60_000, FORCE_GAP_MS = 60_000, AUTH_HOLD_MS = 30 * 60_000;
const NO_LOGIN = /authentication required|invalid_grant|expired or revoked|not signed in/i;

// 官方写的是「2026-12-23 22:31 EST」。时区缩写有歧义（CST 就有两个），不解析：和这台服务器是同一个时区，按本地时间算
function resetOf(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)(?: (\w+))?/.exec(text || '');
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  return /^(UTC|GMT|Z)$/.test(m[6] || '') ? Date.UTC(y, mo - 1, d, h, mi) : new Date(y, mo - 1, d, h, mi).getTime();
}
const windowOf = (label) => (/week/i.test(label) ? 'weekly' : /(?:\b5|five)[\s-]*h/i.test(label) ? '5h' : '');
/** /usage 的回答 → 和号池同一个样子的额度桶；没有额度那一节（API Key、企业账号）回 []，认不出来回 null。 */
export function parseUsage(text) {
  const body = String(text || '').split(/^###\s+Quota\s*$/m)[1];
  if (body == null) return null;
  const out = [];
  let g = null;
  for (const line of body.split('\n')) {
    const head = /^- \*\*(.+?)\*\*/.exec(line), row = head ? null : /^\s+- (.+?): (.+?)(?: \(resets (.+?)\))?\s*$/.exec(line);
    if (head) { g = groupInfo(head[1]); continue; }
    const window = row && g && windowOf(row[1]), left = row && /^(\d+(?:\.\d+)?)%/.exec(row[2]);
    // 上游没带数字时官方写成 quota info unavailable：界面上当满额（同 pool/quota.mjs 的口径），但说不准，标上 unsure
    if (window && (left || /unavailable/i.test(row[2]))) out.push({ id: `${g.groupKey}-${window}`, group: g.group, groupKey: g.groupKey, window, usedPct: left ? Math.max(0, 100 - Number(left[1])) : 0, resetAt: resetOf(row[3]), ...(left ? {} : { unsure: true }) });
  }
  return out;
}

/** 官方程序报上来的订阅档记到账号上（变了才写）。 */
export function notePlan(seat, tier) {
  const plan = tier ? tierToPlan(tier.id, tier.name) : '';
  if (plan && ownAccount(seat.member, AGENT, seat.accountId)?.plan !== plan) updateOwn(seat.member, AGENT, seat.accountId, { plan });
}

let turn = Promise.resolve();
const serial = (fn) => { const p = turn.then(fn, fn); turn = p.catch(() => {}); return p; };
const oneShot = (seat, open) => open({ ...seat, slot: 'usage-' + seat.accountId, temp: true }, async (client) => {
  const s = await client.createSession({ cwd: client.daemonCwd });
  noteCatalog(seat.accountId, client.lastCatalog);
  return { text: await client.readUsage(s.sessionId), tier: client.lastTier };
});

const inflight = new Map(), asked = new Map();
/**
 * 读一次，回 { buckets, at, error } 或 null（API Key 没有额度读数）。
 * live = 这个账号开着的进程（AcpClient）或 null；open(临时座位, 用它做什么) 起一个临时的，用完就停。
 */
export function readQuota(seat, { live = null, open, force = false } = {}) {
  const id = seat.accountId, had = quotaOf(id);
  if (seat.kind !== 'google') return Promise.resolve(null);
  if (inflight.has(id)) return inflight.get(id);
  if (Date.now() - (force ? asked.get(id) || 0 : had?.at || 0) < (force ? FORCE_GAP_MS : FRESH_MS)) return Promise.resolve(had);
  asked.set(id, Date.now());
  const p = (async () => {
    try {
      const idle = live && [...live.mountedSessions.keys()].find((s) => !live.turns.has(s));
      let r = idle ? { text: await live.readUsage(idle), tier: live.lastTier } : null;
      if (!r?.text) r = await serial(() => oneShot(seat, open));
      const buckets = parseUsage(r.text);
      notePlan(seat, r.tier);
      noteQuota(id, buckets, buckets ? null : 'unreadable');
    } catch (e) {
      const auth = NO_LOGIN.test(String(e?.message || ''));
      if (auth) markCooling(id, { until: Date.now() + AUTH_HOLD_MS, reason: 'auth' });
      else console.error('[agy] 成员账号的额度没读到：', e?.code || e?.name || 'Error');
      noteQuota(id, null, auth ? 'auth' : 'failed');
    }
    if (!ownAccount(seat.member, AGENT, id)) forgetAccount(id);   // 读着的时候账号被移除了
    return quotaOf(id);
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}
export function _resetUsageForTest() { inflight.clear(); asked.clear(); }
