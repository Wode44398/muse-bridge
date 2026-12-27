// 适配层 · Antigravity 的账号池。键的约定见 panels/agent/README.md；图与表由 state/pool.js 换算。服务器的账号只给主机管理员看；
// 成员自己登录的那几个在 mineAgy（state/own-pool.svelte.js），键相同，页头、明细、冻结、顺序都是同一套。
// 额度分两组：Gemini 自己一组，Claude 与 GPT 合一组，各有 5 小时和每周两个窗口。头上四项都列，组名写一次。
// 数存在 lib/agy/pool.svelte.js 的 agyPool 里（首页的扇子、旧外壳也读它），请求在这里发：那边的取数吞掉用量的失败。
import { api } from '../../../lib/api.js';
import { me } from '../../../lib/state.svelte.js';
import { layout } from '../../../lib/layout.svelte.js';
import { t, tr } from '../../../lib/i18n.js';
import { accLabel, acctById, adoptAgyPool, adoptAgyUsage, agyHhmm, agyPlanPill, agyPool, dropAgyPool, planChoices, routeLogSub, routeLogTitle, routeStrategies, routerEnabled, routerStrategy, runningOn, smartRouting, visibleAgyAccounts, whyText } from '../../../lib/agy/pool.svelte.js';
import { frozenShort, isFrozenNow, watchFreezeClock } from '../../../lib/poolFreeze.svelte.js';
import { HOT_AT, drawable, itemOf, share } from '../../state/pool.js';
import { agyAccounts, timesOf } from '../../state/quota.js';
import { createOwnPool, whyClosed } from '../../state/own-pool.svelte.js';
import { resetNote, whenText } from '../../state/serverView.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';

const PAGE = 'agents/agy/account', BASE = '/api/agy/pool';
const R = createReads(['pool', 'usage']);
const readPool = () => R.read('pool', () => api.get(BASE), adoptAgyPool, dropAgyPool);
const readUsage = (force = false) => { if (force) R.outdate('usage'); return R.read('usage', () => api.get(BASE + '/usage' + (force ? '?force=1' : '')), adoptAgyUsage); };
const again = () => { R.outdate('pool'); return readPool(); };

const raws = $derived(visibleAgyAccounts(agyPool.accounts, agyPool.localAuthed, agyPool.usage));
const raw = (id) => raws.find((a) => a.id === id);
const seen = () => agyPool.accounts.length > 0 || agyPool.loaded;
const poolLoad = () => R.load('pool', seen());
/** 名单和用量合成一样说：哪一个没读到都要让人知道 */
const listLoad = () => { const p = poolLoad(); return p !== 'ready' ? p : R.got.usage === 'failed' ? 'stale' : 'ready'; };

/* —— 一个账号 —— */

const WINDOWS = () => [['gemini_5h', t('Gemini 5 小时')], ['gemini_weekly', t('Gemini 本周')], ['tp_5h', t('Claude/GPT 5 小时')], ['tp_weekly', t('Claude/GPT 本周')]];
const anyOf = (u) => !!u && WINDOWS().some(([k]) => u[k]);
/** @returns {import('../../state/pool.js').Use[]} */
const usesOf = (u) => WINDOWS().map(([id, label]) => {
  const b = u?.denied ? null : u?.[id], p = share(b?.usedPct);   // 用不了 Antigravity 的账号带着以前读到的额度，不能算进合计
  const week = id.endsWith('weekly');
  return { id, label, name: week ? t('本周') : t('5 小时'), group: id.startsWith('gemini') ? 'Gemini' : 'Claude / GPT', span: /** @type {'long' | 'short'} */ (week ? 'long' : 'short'), p, times: timesOf('agy', u?.plan, week), at: Number(b?.resetAt) || 0, note: b ? resetNote(b.resetAt) : '', hot: p !== null && p >= HOT_AT };
});
const REAUTH = (id) => ({ act: t('重新授权'), go: { sheet: 'agy/Reauth', title: t('重新授权 Google 账号'), arg: id } });
/** 被挡的几种。两组额度各挡各的：只挡住一组的还能用，不算用不了 */
function blockOf(a) {
  const b = agyPool.router?.blocks?.[a.id], both = [b?.gemini, b?.tp].filter(Boolean);
  if (!both.length) return null;
  const auth = both.find((x) => x.type === 'auth');
  if (auth) return { st: 'error', status: t('授权失效'), tone: 'bad', todo: { short: t('授权失效'), tone: 'err', ...(a.source === 'local' ? {} : REAUTH(a.id)) } };
  if (both.some((x) => x.type === 'validation')) return { st: 'error', status: t('账号需要验证'), tone: 'bad', todo: { short: t('账号需要验证'), tone: 'err' } };
  const x = both.length === 2 ? (both[0].until <= both[1].until ? both[0] : both[1]) : both[0];
  const back = x.until > Date.now() && x.until - Date.now() < 86400_000 ? t('{time} 恢复', { time: agyHhmm(x.until) }) : whyText(x.type);
  const which = both.length === 2 ? back : `${b?.gemini ? 'Gemini' : 'Claude / GPT'} · ${back}`;
  return { status: which, tone: 'warn', todo: { short: which, tone: 'warn' } };
}
/** @param {any} a @returns {import('../../state/pool.js').PoolAccount} */
function view(a) {
  const u = agyPool.usage[a.id], frozen = isFrozenNow(a), b = frozen ? null : blockOf(a), n = runningOn(a.id);
  const busy = routerEnabled() ? n > 0 : !!a.active, calm = routerEnabled() ? (n ? t('{n} 个任务运行中', { n }) : t('空闲')) : a.active ? t('使用中') : t('备用');
  return {
    id: a.id, name: accLabel(a.label), plan: [agyPlanPill(u?.plan || a.effectivePlan) || t('套餐未知'), a.source === 'local' ? t('本机') : ''].filter(Boolean).join(' · '), times: 1,
    st: /** @type {any} */ (frozen ? 'suspended' : b?.st || (busy ? 'running' : 'asleep')), status: frozen ? frozenShort(a) : b?.status || calm, ...(b?.tone ? { tone: /** @type {'warn' | 'bad'} */ (b.tone) } : {}),
    uses: usesOf(u), key: keys.get(a.id), todo: /** @type {any} */ (b?.todo || null),
  };
}
// 本机登录的和号池里的可能是同一个账号，合起来时只算一次；认法和首页的扇子同一份
const keys = $derived(new Map(agyAccounts(raws, agyPool.usage).map((x, i) => [raws[i].id, x.key])));
const list = $derived(raws.map(view));
const tasks = () => raws.reduce((n, a) => n + runningOn(a.id), 0);
const nameOf = (id, fallback) => accLabel(acctById(id)?.label || fallback || '');

/* —— 成员自己的账号 —— */

const again1 = (a) => { const what = a.kind === 'apikey' ? t('更换 API Key') : t('重新登录'); return { short: a.broken ? t('需重新登录') : t('登录已失效'), tone: 'err', act: what, go: { sheet: 'agy/OwnAgy', title: what, arg: a.id } }; };
const GROUP = { gemini: 'Gemini', '3p': 'Claude / GPT' };
export const mineAgy = createOwnPool('agy', {
  page: PAGE, sheet: 'agy/OwnAgy', again: again1,
  usesOf: (a) => usesOf(a.usage),
  planOf: (a) => ({ text: a.kind === 'apikey' ? t('API Key') : agyPlanPill(a.plan) || t('套餐未知'), times: 1 }),
  blockOf(a) {
    if (a.closed) return { st: 'error', status: t('管理员已停用'), tone: 'bad' };
    const b = a.block;
    if (!b) return null;
    const bad = (short) => ({ st: 'error', status: short, tone: 'bad', todo: { short, tone: 'err' } });
    if (b.type === 'auth') return { ...bad(t('登录已失效')), todo: again1(a) };
    if (b.type === 'verify') return bad(t('账号需要验证'));
    if (b.type === 'gone') return bad(t('账号已被 Google 停用'));
    // 两组模型的额度各算各的：只用尽一组的还能用
    const back = b.until - Date.now() < 86400_000 ? t('{time} 恢复', { time: agyHhmm(b.until) }) : t('已达用量上限'), s = GROUP[b.group] ? `${GROUP[b.group]} · ${back}` : back;
    return { status: s, tone: 'warn', todo: { short: s, tone: 'warn' } };
  },
  more: ({ one, val, data, missing }) => ({
    choose: () => val(false),   // 没有「服务器账号」这一边可选
    // 管理员只关了一种时，那一种的账号除了移除什么都动不了，另一种照常
    editable: (at) => one(at, live), idle: (at) => one(at, (a) => live(a) && !a.active && !isFrozenNow(a) && !a.broken),
    many: (at) => (at?.arg ? one(at, (a) => live(a) && data().accounts.length > 1) : val(!!data()?.gate?.ok && data().accounts.length > 1)),
    freezable: (at) => one(at, (a) => live(a) && (data().accounts.length > 1 || isFrozenNow(a))),
    email: (at) => one(at, (a) => a.email || ''),
    // Google 登录与 API Key 各归一个开关：名下的账号用不了时，另一种照样能加
    canAdd: () => val(way('login') || way('key')),
    // 这一页上只有他自己的账号：老服务器没有这个接口时也要说一句，不能整页空着
    closed: () => (missing() ? ready(t('服务器版本较旧，更新后才能登录自己的账号')) : val(data()?.gate?.ok || way('login') || way('key') ? '' : whyClosed(data()?.gate?.why))),
    shut: () => (missing() ? ready(true, { text: t('未开放') }) : val(data() ? !data().gate?.ok : undefined, { text: t('未开放') })),
    relogin: (at) => one(at, (a) => a.kind !== 'apikey' && way('login')), rekey: (at) => one(at, (a) => a.kind === 'apikey' && way('key')),
    trouble: (at) => one(at, (a) => (a.usage?.error && !anyOf(a.usage) ? tr(a.usage.error) : '')), troubleText: () => val(''),
    note: () => val(data()?.accounts?.some((a) => a.usage?.stale) ? t('部分账号的用量为上次读取的结果。') : ''),
  }),
});
const way = (k) => !!mineAgy.data?.ways?.[k]?.ok, live = (a) => !!mineAgy.data?.gate?.ok && !a.closed;
const mine = (key) => me.kind === 'user' && mineAgy.has(key);

/* —— 键 —— */

const routed = (value, more) => ready(agyPool.router ? value : undefined, { load: R.load('pool', !!agyPool.router), ...more });
const one = (at, get) => { const a = raw(at?.arg); return ready(a ? get(a) : undefined, { load: poolLoad() }); };
const place = (at) => list.findIndex((a) => a.id === at?.arg);

/** @type {Record<string, (at?: import('../../manifest/types').At) => any>} */
const CELLS = {
  accounts: () => ({ ...ready(list, { load: listLoad() }), ...(['failed', 'loading'].includes(poolLoad()) ? { value: undefined } : {}) }),
  count: () => ready(list.length, { load: poolLoad(), text: list.length ? t('{n} 个', { n: list.length }) : '' }),
  size: () => ready(list.length ? t('{n} 个账号', { n: list.length }) : t('暂无账号')),
  routing: () => ready(list.length > 1 && smartRouting() ? t('智能分派') : ''),
  busy: () => ready(me.kind === 'admin' && tasks() ? t('{n} 个任务运行中', { n: tasks() }) : ''),
  many: () => ready(list.length > 1, { load: poolLoad() }),
  few: () => ready(list.length < 2 ? t('至少需要 2 个账号') : ''),
  // 有图才有水。一项用量都没读到就不画；还没读完时先留着水面
  quota: () => ready(me.kind === 'admin' && (list.length ? drawable(list) || ['idle', 'loading'].includes(R.got.usage) : false)),
  quotaWide: () => ready(layout.side && !!CELLS.quota().value),

  // 某个账号
  name: (at) => one(at, (a) => accLabel(a.label)),
  exists: (at) => ready(R.got.pool === 'ready' || raw(at?.arg) ? !!raw(at?.arg) : undefined, { load: poolLoad() }),
  label: (at) => one(at, (a) => accLabel(a.label)),
  plan: (at) => one(at, (a) => a.plan || ''),
  email: (at) => one(at, (a) => a.email || agyPool.usage[a.id]?.email || ''),
  // 四项都没有数时说得出为什么
  trouble: (at) => { const u = agyPool.usage[at?.arg || '']; return ready(u?.error && (u.denied || !anyOf(u)) ? tr(u.error) : '', { text: t('读取失败') }); },
  troubleText: (at) => { const u = agyPool.usage[at?.arg || '']; return ready(u?.error ? tr(u.error) : ''); },
  idle: (at) => one(at, (a) => !a.active && !smartRouting() && !isFrozenNow(a)),
  order: (at) => { const i = place(at); return ready(i + 1, { text: `${i + 1} / ${list.length}` }); },
  up: (at) => ready(place(at) > 0),
  down: (at) => { const i = place(at); return ready(i >= 0 && i < list.length - 1); },
  freeze: (at) => one(at, (a) => ({ frozen: isFrozenNow(a), at: a.frozenAt || 0, until: a.frozenUntil || 0 })),
  remote: (at) => one(at, (a) => a.source !== 'local'),
  manual: () => ready(!!agyPool.manualTokenSupported),
  signedHere: (at) => one(at, (a) => a.source === 'local' && !!agyPool.localAuthed),
  // 看得见的只剩一个时不能删；手动加的那种，本机的空壳也算一个
  spare: (at) => one(at, (a) => (a.source !== 'local' ? agyPool.accounts.length : list.length) > 1),
  freezable: () => ready(list.length > 1, { load: poolLoad() }),
  // 下面几格只有成员用得上（mineAgy 答）
  own: () => ready(false), held: () => ready(false), canAdd: () => ready(false), closed: () => ready(''), shut: () => ready(false),
  relogin: () => ready(false), rekey: () => ready(false), editable: () => ready(true), dropText: () => ready(''), note: () => ready(''),

  // 达到用量上限时
  auto: () => routed(routerEnabled()),
  strategy: () => routed(routerStrategy(), { options: routeStrategies() }),
  seamless: () => routed(!!agyPool.router?.settings?.seamless),
  smart: () => routed(smartRouting()),
  log: () => ready((routerEnabled() && agyPool.router?.log?.length) || 0, { load: R.load('pool', !!agyPool.router) }),
};

const SPAN = 120_000;
const post = (path, body) => api.post(BASE + path, body);
/** 写操作的回包里都带着最新的名单与分派；看不懂的（旧服务器）重读一遍 */
const take = (r) => { R.outdate('pool'); if (r?.accounts || r?.router) adoptAgyPool(r); else readPool(); };

/** 隔着看不见的空壳账号时，要挪几格才跟上一个看得见的换过来 */
async function move(id, step) {
  const next = raws[raws.findIndex((a) => a.id === id) + step];
  if (!next) return;
  const from = agyPool.accounts.findIndex((a) => a.id === id), to = agyPool.accounts.findIndex((a) => a.id === next.id);
  try { for (let k = Math.abs(to - from); k > 0; k--) await post('/move', { id, delta: step }); } finally { await again(); }
}

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'agyPool', ext: 'agy',
  adopt(raw, at) { if (me.kind !== 'admin') return; if (at > R.at('pool')) adoptAgyPool(raw); if (at > R.at('usage')) adoptAgyUsage(raw); },
  load: () => (me.kind === 'admin' ? Promise.all([readPool(), readUsage()]).then((r) => r.every(Boolean)) : me.kind === 'user' ? mineAgy.load() : Promise.resolve(true)),
  open() {
    if (me.kind === 'user') { const clock = watchFreezeClock(), off = mineAgy.open(); return () => { clock(); off(); }; }
    if (me.kind !== 'admin') return undefined;
    const stop = watchFreezeClock(), id = setInterval(() => { if (document.visibilityState === 'visible') readPool(); }, 15_000);   // 运行中的任务一直在变
    return () => { stop(); clearInterval(id); };
  },
  cell: (key, at) => (mine(key) ? mineAgy.cell(key, at) : key === 'list' ? ready(list.length, { load: listLoad() }) : Object.hasOwn(CELLS, key) ? CELLS[key](at) : undefined),
  items(key) {
    if (mine(key)) return mineAgy.items(key);
    if (key === 'list') return list.map((a) => itemOf(a, PAGE));
    if (key === 'log') return (agyPool.router?.log || []).map((l, i) => ({ id: `${l.at}-${i}`, value: whenText(l.at), title: l.kind ? routeLogTitle(l) : `${nameOf(l.from, l.fromLabel)} → ${nameOf(l.to, l.toLabel)}`, sub: l.kind ? routeLogSub(l, nameOf) : whyText(l.reason) }));
    return [];
  },
  // Google 没说准不准用几个账号延长用量：默认就开着，成员关掉后再打开时先说清楚
  ask: (key, next) => (me.kind === 'user' && key === 'auto' && next ? { title: t('允许在自己的账号之间自动切换？'), yes: t('允许'), body: t('当前账号的用量用尽后，对话将改用下一个账号继续。Google 的服务条款未说明是否允许个人以多个账号延长用量，请自行确认后再开启。') } : null),
  send(key, next, at) {
    if (me.kind === 'user') return mineAgy.send(key, next, at);
    if (key === 'freeze') return post('/freeze', { id: at?.arg, frozen: /** @type {any} */ (next).frozen, forMs: /** @type {any} */ (next).forMs || 0 });
    if (key === 'label' || key === 'plan') return post('/update', { id: at?.arg, [key]: next });
    return post('/router', { [key === 'auto' ? 'enabled' : key]: next });
  },
  apply(key, next, reply, at) {
    if (me.kind === 'user') return;   // 回包就是最新的一份，已经采用
    const n = /** @type {any} */ (next), now = Date.now(), id = at?.arg;
    const own = key === 'freeze' ? { frozen: n.frozen, frozenAt: n.frozen ? now : 0, frozenUntil: n.frozen && n.forMs ? now + n.forMs : 0 } : key === 'label' || key === 'plan' ? { [key]: next } : null;
    if (own) agyPool.accounts = agyPool.accounts.map((a) => (a.id === id ? { ...a, ...own } : a));
    else if (agyPool.router) agyPool.router = { ...agyPool.router, settings: { ...agyPool.router.settings, [key === 'auto' ? 'enabled' : key]: next } };
    take(reply);
    if (key === 'plan') readUsage(true);
  },
  reread: () => (me.kind === 'user' ? mineAgy.load(true) : again()),
  // 冻结的值带着时长：重读回来的解冻时刻和要的差不到两分钟就是它
  same(key, now, next) {
    if (key !== 'freeze') return now === next;
    const a = /** @type {any} */ (now), b = /** @type {any} */ (next);
    if (!a || a.frozen !== b.frozen || !b.frozen) return !!a && a.frozen === b.frozen;
    return b.forMs ? !!a.until && Math.abs(a.until - (Date.now() + b.forMs)) < SPAN : !a.until;
  },
  async act(key, at) {
    const id = at?.arg;
    if (me.kind === 'user') return mineAgy.act(key, at);
    if (key === 'refresh') { if (!(await readUsage(true))) throw new Error(t('读取失败')); }
    else if (key === 'activate') take(await post('/active', { id }));
    else if (key === 'moveUp') await move(id, -1);
    else if (key === 'moveDown') await move(id, 1);
    else if (key === 'logout') { await api.post('/api/agy/logout', {}); await Promise.all([again(), readUsage(true)]); return { toast: t('已退出登录') }; }
    else if (key === 'delete') { const name = nameOf(id, ''); take(await post('/delete', { id })); return { toast: t('已删除「{name}」', { name }) }; }
    return undefined;
  },
};

/** 授权、令牌都办完以后：名单和用量一起换新 @param {any} r 回包里带着名单 */
export function settled(r) { take(r); readUsage(true); }
