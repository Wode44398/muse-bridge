// 适配层 · Codex 的账号池。键的约定见 panels/agent/README.md；图与表由 state/pool.js 换算。
// 数存在 lib/codex/settings.svelte.js 的 cx.pool 里，服务器有变化经总线推来（codex.pool），不用轮询。成员只读得到共享给他的账号；
// 他自己登录的那几个在 mineCodex（state/own-pool.svelte.js），键相同，页头、明细、冻结、顺序都是同一套。
import { untrack } from 'svelte';
import { api } from '../../../lib/api.js';
import { busOn } from '../../../lib/bus.js';
import { me } from '../../../lib/state.svelte.js';
import { layout } from '../../../lib/layout.svelte.js';
import { t, tr } from '../../../lib/i18n.js';
import { adoptCodexPool, cx, dropCodex } from '../../../lib/codex/settings.svelte.js';
import { accLabel, coolingText, hhmm, hostStateText, kindLabel, loginLost, planLabel, routeStrategies, visibleCodexAccounts, windowName } from '../../../lib/codex/settings-logic.js';
import { spendResetCard } from '../../../lib/codex/reset-cards.js';
import { frozenShort, isFrozenNow, watchFreezeClock } from '../../../lib/poolFreeze.svelte.js';
import { HOT_AT, drawable, itemOf, share, usesAt } from '../../state/pool.js';
import { codexAccounts, timesOf } from '../../state/quota.js';
import { createOwnPool, whyClosed } from '../../state/own-pool.svelte.js';
import { resetNote, whenText } from '../../state/serverView.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';

const PAGE = 'agents/codex/account', BASE = '/api/codex/pool';
const R = createReads(['pool']);
/** 名单和用量在一份回包里。quiet：只重读名单，用量沿用手上的 */
const load = ({ force = false, quiet = false } = {}) => { if (force) R.outdate('pool'); return R.read('pool', () => api.get(BASE + (quiet ? '' : '/usage' + (force ? '?force=1' : ''))).then((r) => { if (!quiet) keepUsage(r); return r; }), adoptCodexPool, dropCodex); };
/** 读用量要等各账号的进程，几秒里改了别的，这份回包的名单就不采用了；用量没有人改，照收 */
const keepUsage = (r) => { if (!cx.pool) return; const got = new Map((r?.accounts || []).map((a) => [a.id, a.limits])); cx.pool = { ...cx.pool, accounts: cx.pool.accounts.map((a) => (got.get(a.id) === undefined ? a : { ...a, limits: got.get(a.id) })) }; };
const again = () => { R.outdate('pool'); return load({ quiet: true }); };

const raws = $derived(visibleCodexAccounts(cx.pool?.accounts, cx.pool?.activeId));
const raw = (id) => raws.find((a) => a.id === id);
const router = () => cx.pool?.router || null;
const poolLoad = () => R.load('pool', !!cx.pool);

/* —— 用量：各账号的窗口不一样长（付费的 5 小时与每周，免费的 30 天），列取全部账号的并集 —— */

const buckets = (a) => a.limits?.buckets || [];
/** 全账号共用的那一份额度；另有按型号单算的，只在账号自己的页里列 */
const isMain = (a, b) => b.id === 'codex' || buckets(a).length === 1;
const label = (mins, id) => (Number(mins) === 10080 || (!mins && id === 'secondary') ? t('本周') : windowName(mins, id));
const keyOf = (w) => `w${w.durationMins || w.id}`;
const main = (a) => buckets(a).filter((b) => isMain(a, b)).flatMap((b) => b.windows || []).filter((w) => w.usedPercent != null);
const colsOf = (accounts) => {
  /** @type {Map<string, { id: string, label: string, mins: number }>} */
  const m = new Map();
  for (const a of accounts) for (const w of main(a)) m.set(keyOf(w), { id: keyOf(w), label: label(w.durationMins, w.id), mins: Number(w.durationMins) || 0 });
  if (!m.size) for (const mins of [300, 10080]) m.set(`w${mins}`, { id: `w${mins}`, label: label(mins), mins });
  return [...m.values()].sort((a, b) => a.mins - b.mins);
};
const cols = $derived(colsOf(raws));
const use = (id, name, w) => { const p = share(w.usedPercent); const at = (Number(w.resetsAt) || 0) * 1000; return { id, label: name, p, at, note: resetNote(at), hot: p !== null && p >= HOT_AT }; };
/** @returns {import('../../state/pool.js').Use[]} */
function usesOf(a, columns = cols) {
  const got = new Map(main(a).map((w) => [keyOf(w), w])), why = a.limits?.reason === 'not-running' && a.loggedIn !== false && !cx.pool?.boxed ? t('进程未运行') : '';   // 成员沙箱里跑的是他自己的进程，主机那边的开没开与他无关
  return [
    // 自己没有这个窗口、别的窗口有数的：明细里那一格空着，账号自己的页里不列
    ...columns.map((c) => { const w = got.get(c.id); const span = /** @type {'long' | 'short'} */ (c.mins > 1440 || c.id === 'wsecondary' ? 'long' : 'short'); return w ? { ...use(c.id, c.label, w), span, times: timesOf('codex', a.plan, span === 'long') } : { id: c.id, label: c.label, span, p: null, note: got.size ? '' : why, ...(got.size ? { on: /** @type {('head' | 'table')[]} */ (['head', 'table']) } : {}) }; }),
    ...buckets(a).filter((b) => !isMain(a, b)).flatMap((b) => (b.windows || []).filter((w) => w.usedPercent != null).map((w) => ({ ...use(`${b.id}:${w.id}`, `${b.name} · ${label(w.durationMins, w.id)}`, w), on: /** @type {'detail'[]} */ (['detail']) }))),
  ];
}

/* —— 一个账号 —— */

const lostText = (a) => (!loginLost(a.cooling) ? '' : a.kind === 'apikey' ? t('API Key 已失效') : t('登录已失效'));
const hostBad = (a) => a.host?.state === 'error' || a.host?.state === 'backoff';
/** 用不了、被挡的几种。todo 只放要人处理的，或说得出几点恢复的 */
function blockOf(a) {
  if (a.disabled) return { st: 'suspended', status: t('已停用') };
  if (a.pending) return { st: 'asleep', status: t('登录中'), tone: 'warn', todo: { short: t('登录中'), tone: 'warn' } };
  const out = a.loggedIn === false ? t('未登录') : lostText(a);
  if (out) return { st: 'error', status: out, tone: 'bad', todo: { short: out, tone: 'err', ...(a.kind === 'chatgpt' ? { act: t('重新登录'), go: { sheet: 'codex/Login', title: t('重新登录'), arg: a.id } } : {}) } };
  if (hostBad(a)) return { st: 'error', status: t('进程异常'), tone: 'bad', todo: { short: t('进程异常'), tone: 'err' } };
  const until = Number(a.cooling?.until) || 0;
  if (until <= Date.now()) return null;
  const s = until - Date.now() < 86400_000 ? t('{time} 恢复', { time: hhmm(until) }) : t('已达用量上限');
  // 额度用尽而手上有重置卡的，直接给去处
  return { status: s, tone: 'warn', todo: { short: s, tone: 'warn', ...(a.resetCredits > 0 && mayHold(a) ? { act: t('使用重置卡'), go: { page: PAGE, arg: a.id, row: 'resets' } } : {}) } };
}
/** @param {any} a @returns {import('../../state/pool.js').PoolAccount} */
function view(a) {
  const frozen = isFrozenNow(a), b = frozen && !a.disabled ? null : blockOf(a), turns = a.host?.activeTurns || 0;
  const busy = router()?.enabled ? turns > 0 : a.id === cx.pool?.activeId;
  const calm = router()?.enabled ? (turns ? t('{n} 轮运行中', { n: turns }) : t('空闲')) : busy ? t('使用中') : t('备用');
  const plan = [planLabel(a.plan), a.kind !== 'chatgpt' ? kindLabel(a.kind) : ''].filter(Boolean).join(' · ');
  return {
    id: a.id, name: accLabel(a), plan: plan || t('套餐未知'), times: 1,
    st: /** @type {any} */ (b?.st || (frozen ? 'suspended' : busy ? 'running' : 'asleep')), status: b?.status || (frozen ? frozenShort(a) : calm), ...(b?.tone ? { tone: /** @type {'warn' | 'bad'} */ (b.tone) } : {}),
    ...(a.shared || a.resetCredits > 0 ? { tags: [a.shared ? t('已共享') : '', a.resetCredits > 0 ? t('重置卡 {n}', { n: a.resetCredits }) : ''].filter(Boolean) } : {}),
    uses: usesOf(a), out: !!a.pending, key: keys.get(a.id), todo: /** @type {any} */ (b?.todo || null),
  };
}
// 本机登录的和号池里的可能是同一个账号，合起来时只算一次；认法和首页的扇子同一份
const keys = $derived(new Map(codexAccounts(raws).map((x, i) => [raws[i].id, x.key])));
const list = $derived(raws.map(view));
/** 服务器给的那几个：成员的名单里还接着他自己的 */
const lent = () => list.filter((a) => !raw(a.id)?.own);

/* —— 重置卡：张数随名单一起来，每张的到期时间要另读，打开那个账号的页才读 —— */

const NEXT = 'next', DAY = 86400_000;   // NEXT：只知道张数时列出的那一项，用哪张由上游定
const C = createReads(/** @type {string[]} */ ([]));   // 键是账号 id
/** @type {Record<string, { count: number, cards: any[] | null } | null>} */
const cards = $state({});
const mayHold = (a) => a.kind !== 'apikey' && !a.disabled && !a.pending && a.loggedIn !== false;
/** 旧服务器没有这个接口（404）：记成 null，照名单里的张数列 */
const readCards = (id) => C.read(id, () => api.get(`${BASE}/reset-cards?id=${encodeURIComponent(id)}`), (r) => { cards[id] = r; }, () => { cards[id] = null; });
const cardsLoad = (a) => C.load(a.id, !!cards[a.id] || a.resetCredits === 0);
let here = '';   // 正开着哪个账号的页
/** 打开时读一次；之后张数和手上的对不上（别的设备用掉了、新发了一张）再读 */
function watchCards(id) {
  let first = true;
  here = id;
  $effect(() => {
    const a = raw(id), n = a?.resetCredits;
    if (!a || !mayHold(a)) return;
    untrack(() => { if (first || (typeof n === 'number' && cards[id] && n !== cards[id].count)) { first = false; readCards(id); } });
  });
  return () => { if (here === id) here = ''; };
}
/** @returns {import('../../manifest/types').Item[]} */
function cardItems(id) {
  const a = raw(id), got = cards[id];
  if (!a || (!got && cardsLoad(a) !== 'ready')) return [];
  const n = got ? got.count : a.resetCredits || 0;
  if (!n) return [];
  const left = usesAt(view(a), 'head').filter((u) => u.p !== null).map((u) => `${u.label} ${Math.round((1 - (u.p ?? 0)) * 100)}%`).join(t('、'));
  const use = { id: 'use', label: t('使用'), act: /** @type {const} */ ('codexPool.useReset'), busy: t('正在使用…'), danger: true, confirm: { title: t('对「{name}」使用重置卡？', { name: accLabel(a) }), body: [left && t('当前剩余：{list}。', { list: left }), t('该账号的额度将立即重置。重置卡使用后无法撤回。')].filter(Boolean).join(''), yes: t('使用') } };
  if (!got?.cards) return [{ id: NEXT, title: t('完整重置'), value: t('剩余 {n} 张', { n }), acts: [use] }];
  const rows = got.cards.map((c) => ({ id: c.id, title: !c.title || /^full reset$/i.test(c.title) ? t('完整重置') : tr(c.title), sub: c.description ? tr(c.description) : '', value: c.expiresAt ? t('{time} 到期', { time: whenText(c.expiresAt, { day: c.expiresAt - Date.now() > DAY }) }) : t('永不过期'), ...(c.expiresAt && c.expiresAt - Date.now() < DAY ? { tone: /** @type {const} */ ('warn') } : {}), acts: [use] }));
  return n > rows.length ? [...rows, { id: 'more', title: t('另有 {n} 张', { n: n - rows.length }) }] : rows;   // 上游的明细可能只给前几张
}
/** 名单说得出这张卡不在了才算：明细这次读不到、或只给了前几张，都不能当成用掉了 */
function cardGone(id, item) {
  const got = cards[id];
  return !!got && (got.count === 0 || (item !== NEXT && !!got.cards && got.count <= got.cards.length && !got.cards.some((c) => c.id === item)));
}
async function useReset(id, item) {
  let r;
  try { r = await spendResetCard(id, item === NEXT ? '' : item); }
  catch (e) {
    // 没等到结果的也重读：真用掉了的话，那张卡会从名单里消失。卡已经不在的，原因写不到行上，改用提示条
    const code = e?.body?.code;
    if (code !== 'nothingToReset' && code !== 'busy' && (await readCards(id)) && cardGone(id, item)) return { toast: t('该重置卡已使用或已过期') };
    throw e;
  }
  C.outdate(id);
  const n = typeof r?.count === 'number' ? r.count : null;
  if (n === null) readCards(id); else cards[id] = { count: n, cards: r.cards };
  patch(id, { ...(r?.limits ? { limits: r.limits } : {}), ...(n === null ? {} : { resetCredits: n }) });
  await again();
  return { toast: n === null ? t('额度已重置') : t('额度已重置，剩余 {n} 张重置卡', { n }) };
}

/* —— 成员自己的账号 —— */

const again1 = (a) => ({ short: t('需重新登录'), tone: 'err', act: a.kind === 'apikey' ? t('更换 API Key') : t('重新登录'), go: { sheet: 'codex/OwnCodex', title: a.kind === 'apikey' ? t('更换 API Key') : t('重新登录'), arg: a.id } });
export const mineCodex = createOwnPool('codex', {
  page: PAGE, sheet: 'codex/OwnCodex', again: again1,
  usesOf: (a) => usesOf(a, mineCols),
  planOf: (a) => ({ text: a.kind === 'apikey' ? kindLabel('apikey') : planLabel(a.plan) || t('套餐未知'), times: 1 }),
  blockOf(a) {
    if (a.closed) return { st: 'error', status: t('管理员已停用'), tone: 'bad' };
    if (!a.block) return null;
    if (a.block.type === 'auth') return { status: t('登录已失效'), tone: 'bad', st: 'error', todo: again1(a) };
    const s = a.block.until - Date.now() < 86400_000 ? t('{time} 恢复', { time: hhmm(a.block.until) }) : t('已达用量上限');
    return { status: s, tone: 'warn', todo: { short: s, tone: 'warn' } };
  },
  more: ({ one, val, data }) => ({
    // 管理员只关了一种时，那一种的账号除了移除什么都动不了，另一种照常
    editable: (at) => one(at, live), idle: (at) => one(at, (a) => live(a) && !a.active && !isFrozenNow(a) && !a.broken),
    many: (at) => (at?.arg ? one(at, (a) => live(a) && data().accounts.length > 1) : val(!!data()?.gate?.ok && data().accounts.length > 1)),
    freezable: (at) => one(at, (a) => live(a) && (data().accounts.length > 1 || isFrozenNow(a))),
    email: (at) => one(at, (a) => a.email || ''),
    // 登录 ChatGPT 与 API Key 各归一个开关：名下的账号用不了时，另一种照样能加
    canAdd: () => val(way('login') || way('key')),
    closed: () => val(data()?.gate?.ok || way('login') || way('key') ? '' : whyClosed(data()?.gate?.why)),
    relogin: (at) => one(at, (a) => a.kind !== 'apikey' && way('login')), rekey: (at) => one(at, (a) => a.kind === 'apikey' && way('key')),
    // 账号的进程在跑时读得到此刻的用量；停着的给的是上次的
    note: () => ready(data()?.accounts?.some((a) => a.limits?.stale) ? t('用量为上次使用时的读数。') : ''),
  }),
});
const way = (k) => !!mineCodex.data?.ways?.[k]?.ok, live = (a) => !!mineCodex.data?.gate?.ok && !a.closed;
const mineCols = $derived(colsOf(mineCodex.data?.accounts || []));
/** 这一格归他自己的账号管。自己的一个都没有、也加不了，或这台服务器还没有这个接口时，个数照旧报共享给他的那几个 */
const mine = (key) => me.kind === 'user' && mineCodex.has(key) && !(['size', 'count'].includes(key) && !mineCodex.cell('held').value);
const turns = () => raws.reduce((n, a) => n + (a.host?.activeTurns || 0), 0);

/* —— 键 —— */

const routed = (value, more) => ready(router() ? value : undefined, { load: poolLoad(), ...more });
const one = (at, get) => { const a = raw(at?.arg); return ready(a ? get(a) : undefined, { load: poolLoad() }); };
const place = (at) => list.findIndex((a) => a.id === at?.arg);

/** @type {Record<string, (at?: import('../../manifest/types').At) => any>} */
const CELLS = {
  accounts: () => ({ ...ready(list, { load: poolLoad() }), ...(cx.pool ? {} : { value: undefined }) }),
  count: () => ready(list.length, { load: poolLoad(), text: list.length ? t('{n} 个', { n: list.length }) : '' }),
  size: () => ready(list.length ? t('{n} 个账号', { n: list.length }) : t('暂无账号')),
  routing: () => ready(list.length > 1 && router()?.enabled && router().strategy === 'smart' ? t('智能分派') : ''),
  busy: () => ready(me.kind === 'admin' && turns() ? t('{n} 轮运行中', { n: turns() }) : ''),
  many: () => ready(list.length > 1, { load: poolLoad() }),
  few: () => ready(list.length < 2 ? t('至少需要 2 个账号') : ''),
  // 有图才有水。一项用量都没读到就不画；还没读完时先留着水面
  quota: () => ready(me.kind === 'admin' && (list.length ? drawable(list) || ['idle', 'loading'].includes(R.got.pool) : false)),
  quotaWide: () => ready(layout.side && !!CELLS.quota().value),

  // 某个账号
  name: (at) => one(at, accLabel),
  exists: (at) => ready(R.got.pool === 'ready' || raw(at?.arg) ? !!raw(at?.arg) : undefined, { load: poolLoad() }),
  label: (at) => one(at, accLabel),
  email: (at) => one(at, (a) => [a.email, a.workspaceName].filter(Boolean).join(' · ')),
  shared: (at) => one(at, (a) => !!a.shared),
  disabled: (at) => one(at, (a) => !!a.disabled),
  chatgpt: (at) => one(at, (a) => a.kind === 'chatgpt'),
  // 下面几格只有成员用得上（mineCodex 答）
  own: () => ready(false), held: () => ready(false), canAdd: () => ready(false), closed: () => ready(''), shut: () => ready(false), choose: () => ready(false),
  source: () => null, ownToShared: () => null, sharedToOwn: () => null, using: () => null, sharedOk: () => ready(true),
  relogin: () => ready(false), rekey: () => ready(false), editable: () => ready(true), dropText: () => ready(''), note: () => ready(''),
  removable: (at) => one(at, (a) => a.kind !== 'local'),
  threads: (at) => one(at, (a) => a.threads || 0),
  login: (at) => { const a = raw(at?.arg); return a && !a.pending && a.loggedIn !== false && !loginLost(a.cooling) ? null : { ...one(at, (x) => (x.pending ? t('登录中') : x.loggedIn === false ? t('未登录') : lostText(x))), tone: 'warn' }; },
  host: (at) => { const a = raw(at?.arg); return { ...one(at, (x) => hostStateText(x.host) || t('未运行')), ...(a && hostBad(a) ? { tone: 'bad' } : {}) }; },
  // 进程没在运行就读不到用量，头上只有「—」，原因写在这一行
  hostNote: (at) => { const a = raw(at?.arg); return ready(!a ? '' : hostBad(a) && a.host?.lastError ? tr(a.host.lastError) : a.limits?.reason === 'not-running' && a.kind !== 'apikey' && a.loggedIn !== false ? (me.kind === 'admin' && !a.disabled ? t('刷新用量后显示') : t('使用一次后显示用量')) : a.limits?.stale ? t('用量为上次读取的结果') : ''); },
  cooling: (at) => { const a = raw(at?.arg), s = a && !loginLost(a.cooling) ? coolingText(a.cooling) : ''; return a && !s ? null : { ...one(at, () => s), tone: 'warn' }; },
  idle: (at) => one(at, (a) => !router()?.enabled && a.id !== cx.pool?.activeId && !a.disabled && !a.pending && a.loggedIn !== false && !isFrozenNow(a)),
  freezable: (at) => one(at, (a) => list.length > 1 && !a.disabled),
  order: (at) => { const i = place(at); return ready(i + 1, { text: `${i + 1} / ${list.length}` }); },
  up: (at) => ready(place(at) > 0),
  down: (at) => { const i = place(at); return ready(i >= 0 && i < list.length - 1); },
  freeze: (at) => one(at, (a) => ({ frozen: isFrozenNow(a), at: a.frozenAt || 0, until: a.frozenUntil || 0 })),
  mayReset: (at) => one(at, mayHold),
  cards: (at) => { const a = raw(at?.arg); return ready(a ? cards[a.id]?.count ?? a.resetCredits ?? 0 : undefined, { load: a ? cardsLoad(a) : poolLoad() }); },

  // 达到用量上限时
  auto: () => routed(!!router()?.enabled),
  strategy: () => routed(router()?.strategy || 'smart', { options: routeStrategies().map((o) => (o.value === 'primary' ? { ...o, label: t('回到首选账号') } : o)) }),
  seamless: () => routed(router()?.seamless !== false),
};

const SPAN = 120_000;
const post = (path, body) => api.post(BASE + path, body);
/** 只动手上这一个账号的几格，别的由随后的重读和总线带回来 */
const patch = (id, more) => { cx.pool = { ...cx.pool, accounts: (cx.pool?.accounts || []).map((a) => (a.id === id ? { ...a, ...more } : a)) }; };

/** 隔着看不见的空壳账号时，直接插到上一个看得见的那个位置上 */
async function move(id, step) {
  const next = raws[raws.findIndex((a) => a.id === id) + step];
  if (next) await post('/move', { id, index: cx.pool.accounts.findIndex((a) => a.id === next.id) });
}

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'codexPool', ext: 'codex',
  adopt(raw, at) { if (me.kind === 'admin' && at > R.at('pool')) adoptCodexPool(raw); },
  load: () => (me.kind === 'none' ? Promise.resolve(true) : Promise.all([load(), me.kind === 'user' ? mineCodex.load() : here && C.got[here] === 'failed' && raws.some((a) => a.id === here && mayHold(a)) ? readCards(here) : true]).then((all) => all.every(Boolean))),
  // 成员：服主开关向成员提供的订阅时，共享给他的那几个跟着变
  open(_cx, at) { const clock = watchFreezeClock(), offs = me.kind === 'admin' && at?.arg ? [watchCards(at.arg)] : me.kind === 'user' ? [mineCodex.open(), busOn((e) => { if (e.type === 'own.accounts' && e.agent === 'codex') again(); }, { replay: false })] : []; return () => { clock(); for (const off of offs) off(); }; },
  cell: (key, at) => (mine(key) ? mineCodex.cell(key, at) : key === 'list' || key === 'shared.list' ? ready(lent().length, { load: poolLoad() }) : Object.hasOwn(CELLS, key) ? CELLS[key](at) : undefined),
  items(key, at) {
    if (mine(key)) return mineCodex.items(key);
    if (key === 'cards') return cardItems(at?.arg);
    if (key === 'list') return list.map((a) => itemOf(a, PAGE));
    if (key === 'shared.list') return lent().map((a) => { const { go, tone, ...it } = itemOf(a, PAGE), full = a.uses.some((u) => u.p !== null && u.p >= 1); return { ...it, value: full ? t('已达用量上限') : a.uses.some((u) => u.p !== null) ? t('可用') : '', ...(full ? { tone: /** @type {const} */ ('warn') } : {}) }; });   // 成员只看得到用量，点不进去
    return [];
  },
  send(key, next, at) {
    if (me.kind === 'user') return mineCodex.send(key, next, at);
    if (key === 'freeze') return post('/freeze', { id: at?.arg, frozen: /** @type {any} */ (next).frozen, forMs: /** @type {any} */ (next).forMs || 0 });
    if (['label', 'shared', 'disabled'].includes(key)) return post('/update', { id: at?.arg, [key]: next });
    return post('/router', { [key === 'auto' ? 'enabled' : key]: next });
  },
  apply(key, next, reply, at) {
    if (me.kind === 'user') return;   // 回包就是最新的一份，已经采用
    if (key === 'freeze') { const n = /** @type {any} */ (next), now = Date.now(); patch(at?.arg, { frozen: n.frozen, frozenAt: n.frozen ? now : 0, frozenUntil: n.frozen && n.forMs ? now + n.forMs : 0 }); again(); }   // 冻的是使用中的账号时服务器当场换走
    else if (['label', 'shared', 'disabled'].includes(key)) { patch(at?.arg, { [key]: next }); again(); }
    else { cx.pool = { ...cx.pool, router: /** @type {any} */ (reply)?.router || { ...cx.pool?.router, [key === 'auto' ? 'enabled' : key]: next } }; again(); }
  },
  reread: () => (me.kind === 'user' ? mineCodex.load(true) : again()),
  // 冻结的值带着时长：重读回来的解冻时刻和要的差不到两分钟就是它
  same(key, now, next) {
    if (key !== 'freeze') return now === next;
    const a = /** @type {any} */ (now), b = /** @type {any} */ (next);
    if (!a || a.frozen !== b.frozen || !b.frozen) return !!a && a.frozen === b.frozen;
    return b.forMs ? !!a.until && Math.abs(a.until - (Date.now() + b.forMs)) < SPAN : !a.until;
  },
  async act(key, at) {
    const id = at?.arg;
    if (me.kind === 'user') return mineCodex.act(key, at);
    if (key === 'refresh') { if (!(await load({ force: true }))) throw new Error(t('读取失败')); return undefined; }
    if (key === 'moveUp' || key === 'moveDown') { try { await move(id, key === 'moveUp' ? -1 : 1); } finally { await again(); } return undefined; }
    if (key === 'activate') await post('/active', { id });
    else if (key === 'restart') await post('/restart', { id });
    else if (key === 'useReset') return useReset(id, at?.item || NEXT);
    else if (key === 'readCards') { C.outdate(id); if (!(await readCards(id))) throw new Error(t('读取失败')); return undefined; }
    else if (key === 'delete') { const name = accLabel(raw(id)); await post('/delete', { id }); await again(); return { toast: t('已删除「{name}」', { name }) }; }
    await again();
    return undefined;
  },
};
