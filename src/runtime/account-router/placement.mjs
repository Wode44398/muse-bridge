// 智能分派的打分：一个任务该放到哪个号。纯函数，输入是各号额度、这个任务、其它在跑的任务，输出排好序的候选和理由。
//
// 先分两档：装得下这一段（剩余额度 ≥ 预计用量 × 1.25）的号永远排在装不下的前面——这样长活开跑前就挑能跑完的号，
// 不会跑到一半撞墙再拆到第二个号上。装不下的之间按「能装下多少」排。档内再按这几项加减分：
//   · 留在原号：缓存还热就加分（上下文越长，换号重建缓存越贵）；换到别的号时，重建缓存的量也算进它要装下的量里。
//   · 跟主任务同号：子 agent、后台小请求优先跟会话主线程在一个号上。
//   · 替稀缺额度让路：家族独占的桶（Fable 周限额）只能给那个家族用，共用的 5 小时 / 每周额度谁都能用。
//     一个 Opus 任务放在还有 Fable 余量、且共用额度正卡着 Fable 的号上，每用一点就少一点 Fable 能用的；
//     放在 Fable 已用完（或根本没有 Fable，比如 Pro 号）的号上，一点不耽误 Fable——按「会吃掉多少别的家族的可用量」扣分。
//     共用额度快重置时，被吃掉的那点到重置点就还回来了，Fable 在这之前多半也用不完——按离重置有多近打折（12-11）。
//   · 用别人用不了的额度（维护者 11-23）：Fable 已用完 / 没有 Fable 的号，剩下的共用额度到 Fable 重置前只有非 Fable 任务用得上，
//     非 Fable 任务优先去那里——直接加分，不管共用额度此刻卡不卡 Fable（上面那项只在共用额度正卡着 Fable 时才扣分，
//     Fable 被它自己的周限额先卡住时等于零，Opus 就会被「均衡」「快重置」拉回还能跑 Fable 的号）。Fable 越快恢复，加分越少；
//     但共用周额度跟 Fable 一起（或更早）重置时不打折——剩下的到作废都轮不到 Fable。Fable 周限额到了 98% 也算用完（Fable 任务已不会再来）。
//   · 快重置的先用：过了重置点没用掉的额度就作废了。5 小时桶按「剩下的比例 × 离重置有多近」；周桶（共用周额度、Fable 周限额等）
//     按「这段任务能从快作废的额度里吃到多少」——剩的装得下这一段，就按离重置有多近给分，不再乘「剩几成」
//     （维护者 12-11：周额度 93%、Fable 86% 的号 4 小时后重置，剩的 5% 够 Opus 跑几十 MW，旧公式乘 5% 只给 0.05 分，Opus、Fable 全绕开它）。
//     一个任务同时吃几个周桶时取最不急的那个（有一个桶不快重置，吃它就是真花额度）。半小时内就重置的桶不算（同 capacity）：
//     几分钟里根本用不掉多少，过了点又是满的。
//   · 分开并行：号上已经在跑的任务越多扣分越多，并行的任务各占一个号，也就不会一起把一个号挤满、再一起换号。
//   · 均衡：同样装得下时，周额度（Fable 任务看 Fable 周限额）剩得多的号优先——各号的余量拉平，以后并行的任务都还有号可去；
//     Fable 任务因此落在 Fable 剩得最多的号上。快重置的桶按「重置后又是满的」往上算（单列成 refill），明天就重置的号不会因为此刻剩得少被往后排。
//   · 余量：这一段的预计用量离号的余量越远越从容。
// 其它在跑的任务还要用的量先从各号的余量里预留出来再算。

import { relevantBucket, isShared, DEDICATED } from './buckets.mjs';

export const FIT_MARGIN = 1.25;
const REFILL_SOON = 30 * 60_000;                  // 这么快就重置的桶不算卡脖子（中途会补满）
// 「快重置」的时间尺度：other 给「均衡」往后看（refill）；expire 给「快作废先用」和「挤占稀缺额度」的打折——半天内重置才算真要作废
const TAU = { five_hour: 1.5 * 3600_000, other: 36 * 3600_000, expire: 12 * 3600_000 };
const W = { stickWarm: 0.8, stickCold: 0.25, parent: 0.6, scarce: 1.5, free: 1.4, urgency: 1.2, expiring: 2, load: 0.35, loadSub: 0.15, balance: 0.8, room: 0.6, order: 0.02 };
const FREE_HORIZON = 24 * 3600_000;   // 稀缺家族在这个号上还要挡这么久以上，「用别人用不了的额度」拿满分；更快恢复的按比例减
const RESET_SLACK = 5 * 60_000;       // 两个桶的重置时刻差这么点以内算「一起重置」（Fable 周限额和共用周额度通常同一刻重置）
const UNKNOWN_PCT = { five_hour: 0, seven_day: 30, dedicated: 30 };   // 这个号没报过这个桶：5 小时多半是新窗口，周桶不知道就按 30%
// 没报过也当它存在的独占桶：非 Pro 号都有 Fable 周限额（Pro 没有的由 blocked 挡掉）；Opus / Sonnet 周限额现在多数号没有，没报过就是没有。
const ASSUMED = new Set([DEDICATED.fable]);

/**
 * accounts: [{ id, idx, plan, limits:{[桶]:{pct,resetsAt,label?}}, blocked:{[家族]:bool}, soft:bool（当前任务家族快满了） }]
 * task:     { family, est（MW）, rebuild（MW，换到别的号要重建的缓存）, warm, current（当前绑的号）, parent（主线程的号）, sid（会话，可省） }
 * others:   [{ acct, family, rem（MW）, sub, sid }]
 * rate(acct, 桶, 家族) → 百分点 / MW
 * demanded(家族) → 最近有没有人用
 * 返回 [{ id, fits, cover, cap, score, parts }]，第一个就是选中的。全被挡住时返回 []。
 */
export function rankAccounts({ accounts, task, others = [], rate, demanded = () => true, now = Date.now(), limitPct = 98 }) {
  const fam = task.family;
  let pool = accounts.filter((a) => !a.blocked[fam] && !a.soft);
  let fallback = false;
  if (!pool.length) { pool = accounts.filter((a) => !a.blocked[fam]); fallback = true; }   // 都快满了：退到只排除真用满的
  if (!pool.length) return [];

  const rows = pool.map((a) => {
    const P = projected(a, others, rate, now);
    const cap = capacity(a, fam, P, rate, now, limitPct);
    const moving = !!task.current && a.id !== task.current;
    const need = task.est + (moving ? task.rebuild : 0);
    const cover = need > 0 ? cap / need : Infinity;
    const parts = {};
    if (a.id === task.current) parts.stick = task.warm ? W.stickWarm + Math.min(2, task.rebuild / Math.max(task.est, 1e-6)) : W.stickCold;
    if (!task.current && task.parent && a.id === task.parent) parts.parent = W.parent;
    const loss = scarceLoss(a, fam, task.est, P, rate, now, limitPct, demanded);
    if (loss.total > 0) { parts.scarce = -W.scarce * loss.total; parts.scarceFor = loss.top; }
    const fr = freeShare(a, fam, P, now, limitPct, demanded);
    if (fr.v > 0) { parts.free = W.free * fr.v; parts.freeFor = fr.top; }
    const u = urgency(a, fam, task.est, P, rate, now, limitPct);
    if (u > 0) parts.urgency = u;
    const load = others.filter((o) => o.acct === a.id && countsAsLoad(o, task)).reduce((s, o) => s + (o.sub ? W.loadSub : W.load), 0);
    if (load > 0) parts.load = -load;
    const wl = weeklyLeft(a, fam, P, limitPct, now);
    parts.balance = W.balance * wl.left;
    if (wl.ahead - wl.left > 1e-6) parts.refill = W.balance * (wl.ahead - wl.left);   // 单列出来：理由报「额度快重置了先用掉」
    parts.room = W.room * Math.log10(Math.min(10, Math.max(1, cover)));
    parts.order = -W.order * (a.idx || 0);
    const score = Object.values(parts).reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
    return { id: a.id, fits: cover >= FIT_MARGIN, cover, cap, score, parts, fallback };
  });
  rows.sort((x, y) => (y.fits - x.fits) || (x.fits ? y.score - x.score : (y.cover - x.cover) || (y.score - x.score)));
  return rows;
}

// 「分开并行」只数别的会话的真活：Haiku 后台小请求（标题、分类之类，一段约 0.03 MW）不算一个任务，界面上的「在跑 N 个任务」也不数它；
// 同一个会话自己的别的任务（它先发的 Haiku、它的子 agent）也不算——它们本该跟主线程同号，拿来把主线程推开就反了
//（维护者 12-04：新会话开口先发一条 Haiku 落到最合适的 A 号，主线程随即被这条自己的 Haiku 以「分开并行」推到次优的 B 号）。
const countsAsLoad = (o, task) => o.family !== 'haiku' && !(task.sid && o.sid === task.sid);

// 各桶「算上别的任务预留之后」的占用（百分点）。
function projected(a, others, rate, now) {
  const P = {};
  for (const k of bucketsOf(a)) P[k] = pctNow(a, k, now);
  for (const o of others) {
    if (o.acct !== a.id) continue;
    for (const k of Object.keys(P)) if (relevantBucket(k, a.limits[k], o.family)) P[k] += rate(a.id, k, o.family) * o.rem;
  }
  return P;
}

function bucketsOf(a) {
  const ks = new Set(['five_hour', 'seven_day', ...ASSUMED, ...Object.keys(a.limits || {})]);
  for (const k of [...ks]) if (k === 'overage' || k === 'seven_day_oauth_apps') ks.delete(k);
  return ks;
}
const known = (a, k) => isShared(k) || ASSUMED.has(k) || !!(a.limits && a.limits[k]);

function pctNow(a, k, now) {
  const b = a.limits && a.limits[k];
  if (b && typeof b.pct === 'number') return b.resetsAt && b.resetsAt <= now ? 0 : b.pct;   // 过了重置点 = 已清零
  return isShared(k) ? UNKNOWN_PCT[k] : UNKNOWN_PCT.dedicated;
}

const refillsSoon = (a, k, now) => { const r = a.limits && a.limits[k] && a.limits[k].resetsAt; return !!r && r > now && r - now < REFILL_SOON; };

// 这个家族在这个号上还能用多少（MW）：所有管它的桶里最紧的那个。快重置的桶不算。
export function capacity(a, fam, P, rate, now, limitPct = 98) {
  let cap = Infinity;
  for (const k of Object.keys(P)) {
    if (!relevantBucket(k, a.limits[k], fam) || !known(a, k)) continue;
    if (refillsSoon(a, k, now)) continue;
    cap = Math.min(cap, Math.max(0, limitPct - P[k]) / rate(a.id, k, fam));
  }
  return Number.isFinite(cap) ? cap : 1e3;
}

// 放这个任务会吃掉多少「别的家族」的可用量（按每 MW 本任务算，0 = 一点不耽误）。只看最近有人用的、在这个号上有独占桶的家族。
// 返回 { total, top（吃得最多的那个家族） }。
function scarceLoss(a, fam, est, P, rate, now, limitPct, demanded) {
  let total = 0, top = '', topLost = 0;
  for (const [c, k] of Object.entries(DEDICATED)) {
    if (c === fam || !demanded(c) || a.blocked[c] || !known(a, k)) continue;
    const before = capacity(a, c, P, rate, now, limitPct);
    if (!(before > 0)) continue;
    const shared = Object.keys(P).filter((s) => isShared(s) && relevantBucket(s, a.limits[s], fam));
    const lostWith = (ks) => {
      const after = { ...P };
      for (const s of ks) after[s] += rate(a.id, s, fam) * est;
      return Math.min(before, Math.max(0, before - capacity(a, c, after, rate, now, limitPct)));
    };
    // 每个共用桶各自吃掉的那份，按它离重置有多近打折（到点就还回来了），合起来不超过一起吃掉的量
    const discounted = shared.reduce((sum, s) => sum + lostWith([s]) * (1 - soonness(a, s, now)), 0);
    const lost = Math.min(lostWith(shared), discounted) / Math.max(est, 1e-6);
    total += lost;
    if (lost > topLost) { topLost = lost; top = c; }
  }
  return { total, top };
}

// 这个号的共用额度有多「白给」：别的稀缺家族（有独占桶的，实际就是 Fable）最近有人用、但在这个号上被挡住了（用完 / Pro 没有），
// 它剩下的共用额度那个家族用不上。按挡住还剩多久打折（0–1），取最大的那个家族。
// 只有别的号上那个家族还能用时才有意义——全池都挡住就谁也不占谁的，调用方（rankAccounts）对所有号一视同仁，差值为零。
// 「挡住」不只看 accountBlock（要到 100% / 被拒才算），独占桶到了 limitPct 也算——Fable 99% 的号 Fable 任务已经不会再去了
//（rankAccounts 按 soft 排除），它的共用额度一样只剩别的家族用得上（维护者 12-04：Fable 99% 的号一个 Opus 任务都没分到）。
// 打折：Fable 恢复之前（或同时）共用周额度就重置了，剩下的那些到作废都轮不到 Fable，不按「Fable 恢复得快」打折，
// 只在离重置不到半小时时按比例减（几分钟里用不了多少）；共用周额度比 Fable 晚重置，才按 Fable 还要挡多久打折。
function freeShare(a, fam, P, now, limitPct, demanded) {
  let v = 0, top = '';
  if (a.blocked && a.blocked[fam]) return { v, top };
  const week = a.limits && a.limits.seven_day && a.limits.seven_day.resetsAt;
  for (const c of Object.keys(DEDICATED)) {
    if (c === fam || !demanded(c)) continue;
    const until = scarceUntil(a, c, fam, P, now, limitPct);
    if (!until) continue;
    const together = !!week && week > now && week <= until + RESET_SLACK;
    const x = together ? Math.min(1, (week - now) / REFILL_SOON) : Math.min(1, Math.max(0, until - now) / FREE_HORIZON);
    if (x > v) { v = x; top = c; }
  }
  return { v, top };
}

// 稀缺家族 c 在这个号上到什么时候才能再用（0 = 现在就能用，Infinity = 不知道 / 一直不行）：
// 被挡住（用满、冷却、Pro 没有）按挡到的时刻；没被挡住但只管 c、不管本任务的桶（独占桶）已到 limitPct，按那个桶的重置时刻。
function scarceUntil(a, c, fam, P, now, limitPct) {
  if (a.blocked && a.blocked[c]) return a.until && a.until[c] != null ? a.until[c] : Infinity;
  let until = 0;
  for (const k of Object.keys(P)) {
    const b = a.limits && a.limits[k];
    if (!relevantBucket(k, b, c) || relevantBucket(k, b, fam) || !known(a, k) || P[k] < limitPct) continue;
    until = Math.max(until, b && b.resetsAt > now ? b.resetsAt : Infinity);
  }
  return until;
}

// 这个家族要用的周桶里最紧的那个还剩几成（0–1）。
// ahead：把快重置也算进去的「往后看」余量——离重置越近，越接近重置后的满额（每个桶 剩的 + 用掉的 × 离重置有多近，取最紧的）。
// 均衡是为了以后并行的任务还有号可去，明天就重置的号明天又是满的，不该因为此刻剩得少被往后排（维护者 12-04）。
function weeklyLeft(a, fam, P, limitPct, now) {
  let left = 1, ahead = 1;
  for (const k of Object.keys(P)) {
    if (k === 'five_hour' || !relevantBucket(k, a.limits[k], fam) || !known(a, k)) continue;
    const l = Math.max(0, limitPct - P[k]) / 100;
    const r = a.limits[k] && a.limits[k].resetsAt;
    left = Math.min(left, l);
    ahead = Math.min(ahead, r && r > now ? l + (1 - l) * Math.exp(-(r - now) / TAU.other) : l);
  }
  return { left, ahead };
}

// 这个桶离重置有多近（0–1，越近越大）：过了重置点还没用掉的就作废了。没有重置时刻 / 已过点 = 0。
function soonness(a, k, now) {
  const r = a.limits && a.limits[k] && a.limits[k].resetsAt;
  if (!r || r <= now) return 0;
  return Math.exp(-(r - now) / (k === 'five_hour' ? TAU.five_hour : TAU.expire));
}

// 快重置的额度先用（返回已加权的分）。两种桶分开算，取大的：
//   · 5 小时桶：「剩下的比例 × 离重置有多近」——5 小时窗口个个都快重置，按剩几成区分；
//   · 周桶：「离重置有多近 × 这一段能从它里面吃到的比例」（剩的装得下这一段 = 1），不乘剩几成——剩 5% 的号照样能把这一段全吃在
//     快作废的额度上（12-11）。这个家族要吃的周桶都得快重置才算：取最不急的那个，有一个桶不快重置、没有重置时刻都是 0。
function urgency(a, fam, est, P, rate, now, limitPct) {
  let short = 0, week = Infinity;
  for (const k of Object.keys(P)) {
    const b = a.limits && a.limits[k];
    if (!relevantBucket(k, b, fam) || !known(a, k)) continue;
    const s = refillsSoon(a, k, now) ? 0 : soonness(a, k, now);
    if (k === 'five_hour') { short = (Math.max(0, limitPct - P[k]) / 100) * s; continue; }
    const cap = Math.max(0, limitPct - P[k]) / rate(a.id, k, fam);
    week = Math.min(week, s * Math.min(1, est > 0 ? cap / est : 1));
  }
  return Math.max(W.urgency * short, W.expiring * (Number.isFinite(week) ? week : 0));
}

/**
 * 选中的号为什么是它：跟第二名比，哪一项拉开的差距最大。返回理由代号（界面翻成人话）。
 *   fit_only 只有它装得下这一段 · room 剩余额度最多 · keep_<家族> 不占那个家族（多是 Fable）的额度 · fable_room Fable 剩得最多 ·
 *   expiring 额度快重置了先用掉 · spread 和在跑的任务分开 · with_parent 跟主任务同号 · fallback 都快满了挑最空的 · only 只有这一个号能用
 *   refit（vsId = 原号时）原号剩下的装不下这一段
 * vsId：跟指定的号比（新一段开跑前换号时跟原号比），不给就跟第二名比。
 */
export function reasonFor(rows, task, vsId = '') {
  const a = rows[0];
  const b = (vsId && rows.find((r) => r.id === vsId)) || rows[1];
  if (!a) return '';
  if (a.fallback) return 'fallback';
  if (!b || b === a) return 'only';
  if (a.fits && !b.fits) return vsId ? 'refit' : 'fit_only';
  const gap = {};
  for (const k of new Set([...Object.keys(a.parts), ...Object.keys(b.parts)])) if (k !== 'scarceFor' && k !== 'freeFor') gap[k] = (a.parts[k] || 0) - (b.parts[k] || 0);
  const top = Object.entries(gap).filter(([k, v]) => v > 0.05 && k !== 'order' && k !== 'stick').sort((x, y) => y[1] - x[1])[0];
  const k = top ? top[0] : 'room';
  if (k === 'scarce') return 'keep_' + (b.parts.scarceFor || 'fable');
  if (k === 'free') return 'keep_' + (a.parts.freeFor || 'fable');
  if (k === 'urgency' || k === 'refill') return 'expiring';
  if (k === 'load') return 'spread';
  if (k === 'parent') return 'with_parent';
  return task.family === 'fable' ? 'fable_room' : 'room';
}
