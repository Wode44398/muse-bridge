// 适配层 · Claude Code 的账号池，和成员自己的额度。键的约定五家相同，见 panels/agent/README.md；图与表由 state/pool.js 换算。
// 成员看到的是他自己登录的账号（state/own-pool.svelte.js），键相同，页头、明细、冻结、顺序都是同一套；服主的账号池他读不到。
// 数存在 lib/agentSettings 的 ags 里（首页的扇子、旧外壳也读它），但取数不经过那边的 loadUsage()：它吞掉失败，屏幕上就分不清是旧数据还是没有。
import { asked } from '../../lib/latestRead.js';
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { layout } from '../../lib/layout.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { fetchMyUsage } from '../../lib/me.js';
import { quotaLimit, quotaLimitText, usesOwnAccount, usesOwnKey } from '../../lib/quotaLimit.js';
import { lastPrefs } from '../../lib/chatPrefs.js';
import { cp } from '../../lib/claudeProviders.svelte.js';
import { accLabel, adoptPool, ags, apiKeyNote, hhmm, keep, loadResets, planPill, resetsLeft, routeLogSub, routeLogTitle, routeStrategies, routerStrategy, runRowSub, runRowTitle, runningOn, runningText, smartRouting, subsOn, termsPending, visibleClaudeAccounts, whyText } from '../../lib/agentSettings.svelte.js';
import { frozenShort, isFrozenNow, watchFreezeClock } from '../../lib/poolFreeze.svelte.js';
import { checkLogin } from '../login.js';
import { timesOf } from '../state/quota.js';
import { HOT_AT, drawable, itemOf, share } from '../state/pool.js';
import { createOwnPool } from '../state/own-pool.svelte.js';
import { resetNote, whenText } from '../state/serverView.js';
import { ready } from './cell.js';

const PAGE = 'agents/claude/account', BASE = '/api/admin/claude-account';

/* —— 取数：四样各记各的成败 —— */

const got = $state({ pool: 'idle', usage: 'idle', router: 'idle', mine: 'idle' });
let mine = $state.raw(/** @type {any} */ (null));
const going = {}, seq = { pool: 0, usage: 0, router: 0, mine: 0 };
/**
 * 同一样正在读就等那一次。写入之前发出的读，带回来的可能是旧值：写完先 outdate()，它回来了也不采用
 * @param {keyof typeof got} k @param {() => Promise<any>} fetch @param {(r: any) => void} put
 */
const read = (k, fetch, put) => {
  if (going[k]) return going[k];
  const n = ++seq[k];
  if (got[k] === 'idle') got[k] = 'loading';
  const mineNow = () => seq[k] === n;
  // 没有这个接口（旧服务器）不是读取失败：当作没有账号池
  const p = asked(fetch()).catch((e) => { checkLogin(e); if (k !== 'mine' && [401, 403, 404].includes(e?.status)) return null; throw e; }).then((r) => { if (mineNow()) { put(r); got[k] = 'ready'; } return true; }, () => { if (mineNow()) got[k] = 'failed'; return false; }).finally(() => { if (going[k] === p) delete going[k]; });
  return (going[k] = p);
};
const outdate = (/** @type {(keyof typeof got)[]} */ ...ks) => { for (const k of ks) { seq[k]++; delete going[k]; } };
const loadPool = () => read('pool', () => api.get(BASE + 's'), (r) => { adoptPool(r); ags.poolOk = !!r; keep(); });
const loadUsage = (force = false) => { if (force) outdate('usage'); return read('usage', () => api.get(`${BASE}s/usage${force ? '?force=1' : ''}`), (r) => { ags.usage = r?.usage || {}; keep(); }); };
const loadRouter = () => read('router', () => api.get(BASE + 's/router'), (r) => { ags.router = r; keep(); });
/** 有上次的快照时：读取失败算旧数据，还没读完就先照着画 @param {keyof typeof got} k @param {boolean} have */
const state = (k, have) => (got[k] === 'failed' ? (have ? 'stale' : 'failed') : got[k] === 'ready' || have ? 'ready' : 'loading');

const poolLoad = () => state('pool', ags.accounts.length > 0);
const hasUsage = () => Object.keys(ags.usage || {}).length > 0;
/** 名单和用量合成一样说：哪一个没读到都要让人知道 */
const listLoad = () => { const p = poolLoad(); return p !== 'ready' ? p : got.usage === 'failed' ? 'stale' : 'ready'; };
const routerLoad = () => state('router', !!ags.router);

/* —— 一个账号 —— */

// 套餐倍数，几个账号合起来时按它加权。只认得出「是 Max」、分不出 5x 还是 20x 时不猜
const TIMES = { pro: 1, max5x: 5, ultra: 20 };
const WINDOWS = () => [['five_hour', t('5 小时')], ['seven_day', t('本周')], ['fable', 'Fable']];
const reset = (b) => (b?.resetsAt ? resetNote(b.resetsAt) : '');

/** 被挡的几种。only：只列要人处理、或说得出几点恢复的 */
function blockOf(a) {
  const b = ags.router?.blocks?.[a.id];
  if (termsPending(a.id)) return { status: t('待同意条款'), tone: 'warn', todo: { short: t('待同意条款'), tone: 'warn', act: t('前往 claude.ai'), go: { url: 'claudePool.termsUrl' } } };
  if (!b) return null;
  if (b.type === 'auth') return { status: t('令牌已失效'), tone: 'bad', st: 'error', todo: { short: t('令牌已失效'), tone: 'err', act: t('更新令牌'), go: { sheet: 'ClaudeAccount', title: t('编辑账号'), arg: a.id } } };
  if (String(b.type).startsWith('near:')) return { status: whyText(b.type), tone: 'warn' };
  const at = b.until > Date.now() ? (b.until - Date.now() < 86400_000 ? t('{time} 恢复', { time: hhmm(b.until) }) : whyText(b.type)) : whyText(b.type);
  return { status: at, tone: 'warn', todo: { short: at, tone: 'warn' } };
}
/** @param {any} a @returns {import('../state/pool.js').PoolAccount} */
function view(a) {
  const u = ags.usage?.[a.id], plan = u?.plan || a.plan || '', frozen = isFrozenNow(a), block = frozen ? null : blockOf(a);
  const broken = !frozen && u?.error && !u.five_hour && !u.seven_day ? tr(u.error) : '';
  const busy = smartRouting() ? runningOn(a.id) + subsOn(a.id) > 0 : !!a.active;
  const calm = smartRouting() ? runningText(a.id) || t('空闲') : a.active ? t('使用中') : t('备用');
  // 列表里那一格窄，任务和子 agent 两样都有时只写任务
  const n = !frozen && !block && !broken && smartRouting() ? runningOn(a.id) : 0;
  const cards = ags.resetsOk ? resetsLeft(ags.resets[a.id]) : 0;
  return {
    id: a.id, name: accLabel(a.label), plan: planPill(plan) || t('套餐未知'), times: TIMES[plan] || 0,
    st: frozen ? 'suspended' : block?.st || (broken ? 'error' : busy ? 'running' : 'asleep'),
    status: frozen ? frozenShort(a) : block?.status || broken || calm, ...(n ? { brief: t('{n} 个任务运行中', { n }) } : {}),
    ...(block?.tone || broken ? { tone: /** @type {'warn' | 'bad'} */ (block?.tone || 'bad') } : {}),
    ...(cards ? { tags: [t('重置卡 {n}', { n: cards })] } : {}),
    uses: usesOf(u, plan), out: termsPending(a.id),
    todo: block?.todo || (broken ? { short: broken, tone: 'err' } : null),
  };
}
/* —— 成员自己的账号 —— */

const SPANS = { five_hour: /** @type {const} */ ('short'), seven_day: /** @type {const} */ ('long') };
const usesOf = (u, plan) => WINDOWS().map(([id, label]) => {
  const b = u?.[id], p = share(b?.pct), free = id === 'five_hour' && p === null && !!u?.no_five_hour;
  return { id, label, p, ...(SPANS[id] ? { span: SPANS[id] } : {}), ...(free ? { free } : {}), at: Number(b?.resetsAt) || 0, note: p === null ? (free ? t('无限制') : id === 'fable' && plan === 'pro' ? t('Pro 无此额度') : '') : reset(b), hot: p !== null && (p >= HOT_AT || b.status === 'rejected'), ...(id === 'fable' ? {} : { times: timesOf('claude', plan, id === 'seven_day') }) };
});
export const mineClaude = createOwnPool('claude', {
  page: PAGE, sheet: 'OwnClaude',
  usesOf: (a) => usesOf(a.usage, a.usage?.plan || ''),
  planOf: (a) => { const p = a.usage?.plan || ''; return { text: planPill(p) || t('套餐未知'), times: TIMES[p] || 0 }; },
  blockOf(a) {
    const b = a.block;
    if (!b) return null;
    if (b.type === 'auth') return { status: t('登录已失效'), tone: 'bad', st: 'error', todo: { short: t('登录已失效'), tone: 'err', act: t('重新登录'), go: { sheet: 'OwnClaude', title: t('重新登录'), arg: a.id } } };
    const s = b.until > Date.now() && b.until - Date.now() < 86400_000 ? t('{time} 恢复', { time: hhmm(b.until) }) : whyText(b.type);
    return { status: s, tone: 'warn', todo: { short: s, tone: 'warn' } };
  },
});

const shown = () => visibleClaudeAccounts();
const list = $derived(shown().map(view));
const raw = (id) => shown().find((a) => a.id === id);
const one = (id) => list.find((a) => a.id === id);
const nameOf = (id, fallback) => accLabel(ags.accounts.find((a) => a.id === id)?.label || fallback);

const running = () => { const n = list.reduce((k, a) => k + runningOn(a.id), 0); return n ? t('{n} 个任务运行中', { n }) : ''; };

/* —— 键 —— */

const S = () => ags.router?.settings || {};
const routed = (value, more) => ready(ags.router ? value : undefined, { load: routerLoad(), ...more });
const own = (k, cap) => {
  if (me.kind !== 'user') return null;
  const load = state('mine', !!mine);
  if (load === 'loading' || (load === 'failed' && !mine)) return { value: undefined, state: 'ok', load };
  const used = mine?.[k]?.turns || 0, most = mine?.unlimited ? 0 : mine?.limits?.[cap] || 0;
  return ready(used, { load, text: most ? t('{used} / {n} 轮', { used, n: most }) : t('{n} 轮', { n: used }), ...(most ? { progress: Math.min(1, used / most), tone: used >= most ? 'warn' : undefined } : {}) });
};

/** @type {Record<string, (at?: import('../manifest/types').At) => any>} */
const CELLS = {
  accounts: () => ({ ...ready(list, { load: listLoad() }), ...(poolLoad() === 'failed' || poolLoad() === 'loading' ? { value: undefined } : {}) }),
  count: () => ready(list.length, { load: poolLoad(), text: list.length ? t('{n} 个', { n: list.length }) : '' }),
  size: () => ready(list.length ? t('{n} 个账号', { n: list.length }) : t('暂无账号')),
  routing: () => ready(list.length > 1 && smartRouting() ? t('智能分派') : ''),
  // 首页页名下的一句：管理员看有几个任务在跑，成员看自己还剩多少（用自己的账号、自己接的模型服务时不受额度管）
  busy: () => ready(me.kind === 'user' ? (usesOwnAccount(mine, 'claude') || usesOwnKey(lastPrefs()?.model, cp.models) ? '' : quotaLimitText(quotaLimit(mine))) : running()),
  many: () => ready(list.length > 1, { load: poolLoad() }),
  few: () => ready(list.length < 2 ? t('至少需要 2 个账号') : ''),
  // 有图才有水。一项用量都没读到就不画；还没读完时先留着水面，读到了再立上去
  quota: () => ready(me.kind === 'admin' && ags.poolOk && (list.length ? drawable(list) || (got.usage !== 'ready' && got.usage !== 'failed') : false)),
  quotaWide: () => ready(layout.side && !!CELLS.quota().value),
  note: () => ready(apiKeyNote()),
  termsUrl: () => ready('https://claude.ai'),
  terms: (at) => ready(termsPending(at?.arg)),

  // 某个账号
  name: (at) => ready(one(at?.arg)?.name, { load: poolLoad() }),
  exists: (at) => ready(got.pool === 'ready' || one(at?.arg) ? !!one(at?.arg) : undefined, { load: poolLoad() }),
  idle: (at) => { const a = raw(at?.arg); return ready(!!a && !a.active && !smartRouting() && !isFrozenNow(a)); },
  order: (at) => { const i = list.findIndex((a) => a.id === at?.arg); return ready(i + 1, { text: `${i + 1} / ${list.length}` }); },
  up: (at) => ready(list.findIndex((a) => a.id === at?.arg) > 0),
  down: (at) => { const i = list.findIndex((a) => a.id === at?.arg); return ready(i >= 0 && i < list.length - 1); },
  own: () => ready(false), held: () => ready(false), closed: () => ready(''), shut: () => ready(false), choose: () => ready(false), dropText: () => ready(''), thaw: () => ready(false),
  source: () => null, ownToShared: () => null, sharedToOwn: () => null, using: () => null, sharedOk: () => ready(true),
  spare: (at) => { const a = raw(at?.arg); return ready(!!a && (a.hasToken ? ags.accounts.length : list.length) > 1); },
  freeze: (at) => { const a = raw(at?.arg); return ready(a ? { frozen: isFrozenNow(a), at: a.frozenAt || 0, until: a.frozenUntil || 0 } : undefined, { load: poolLoad() }); },
  resets: () => ready(ags.resetsOk),
  credential: (at) => { const a = raw(at?.arg); return ready(a ? (a.hasToken ? '…' + (a.tokenTail || '') : t('本机登录凭证')) : undefined, { load: poolLoad() }); },

  // 达到用量上限时
  auto: () => routed(!!S().enabled),
  strategy: () => routed(routerStrategy(), { options: routeStrategies() }),
  seamless: () => routed(!!S().seamless),
  smart: () => routed(smartRouting()),
  running: () => ready((S().enabled && smartRouting() && ags.router?.dispatch?.running?.length) || 0, { load: routerLoad() }),
  log: () => ready((S().enabled && ags.router?.log?.length) || 0, { load: routerLoad() }),

  // 成员自己的额度
  day: () => own('today', 'dayTurns'),
  week: () => own('week', 'weekTurns'),
  weekBy: () => ready(mine?.limits?.weekTurns && !mine.unlimited ? t('由管理员设定') : ''),
};

const SPAN = 120_000;
const post = (path, body) => api.post(BASE + path, body);
const after = async () => { outdate('pool', 'router'); await Promise.all([loadPool(), loadRouter()]); };

/** 隔着看不见的空壳账号时，要挪几格才跟上一个看得见的换过来 */
async function move(id, step) {
  const seen = shown(), i = seen.findIndex((a) => a.id === id), next = seen[i + step];
  if (i < 0 || !next) return;
  const from = ags.accounts.findIndex((a) => a.id === id), to = ags.accounts.findIndex((a) => a.id === next.id);
  try { for (let k = Math.abs(to - from); k > 0; k--) await post('/move', { id, delta: step }); } finally { outdate('pool'); await loadPool(); }
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'claudePool',
  async load() {
    if (me.kind === 'user') return Promise.all([read('mine', fetchMyUsage, (r) => { mine = r; }), mineClaude.load()]).then((all) => all.every(Boolean));
    if (me.kind !== 'admin') return true;
    loadResets();
    const all = await Promise.all([loadPool(), loadUsage(), loadRouter()]);
    return all.every(Boolean);
  },
  open() {
    if (me.kind === 'user') { const clock = watchFreezeClock(), bus = mineClaude.open(); return () => { clock(); bus(); }; }
    if (me.kind !== 'admin') return undefined;
    const stop = watchFreezeClock();
    const id = setInterval(() => { if (document.visibilityState === 'visible') loadRouter(); }, 10_000);   // 运行中的对话一直在变
    return () => { stop(); clearInterval(id); };
  },
  cell: (key, at) => (me.kind === 'user' && mineClaude.has(key) ? mineClaude.cell(key, at) : key === 'list' ? { ...ready(list.length, { load: listLoad() }) } : Object.hasOwn(CELLS, key) ? CELLS[key](at) : undefined),
  items(key) {
    if (me.kind === 'user') return mineClaude.items(key);
    if (key === 'list') return list.map((a) => itemOf(a, PAGE));
    if (key === 'running') return (ags.router?.dispatch?.running || []).map((r) => ({ id: String(r.sid), title: runRowTitle(r), sub: runRowSub(r, nameOf) }));
    if (key === 'log') return (ags.router?.log || []).map((l, i) => ({ id: `${l.at}-${i}`, value: whenText(l.at), title: l.kind ? routeLogTitle(l) : `${nameOf(l.from, l.fromLabel)} → ${nameOf(l.to, l.toLabel)}`, sub: l.kind ? routeLogSub(l, nameOf) : whyText(l.reason) }));
    return [];
  },
  send(key, next, at) {
    if (me.kind === 'user') return mineClaude.send(key, next, at);
    if (key === 'freeze') return post('/freeze', { id: at?.arg, frozen: /** @type {any} */ (next).frozen, forMs: /** @type {any} */ (next).forMs || 0 });
    return post('/router', { [key === 'auto' ? 'enabled' : key]: next });
  },
  apply(key, next, reply, at) {
    if (me.kind === 'user') return;   // 回包就是最新的一份，已经采用
    if (key === 'freeze') {
      const n = /** @type {any} */ (next), now = Date.now();
      ags.accounts = ags.accounts.map((a) => (a.id === at?.arg ? { ...a, frozen: n.frozen, frozenAt: n.frozen ? now : 0, frozenUntil: n.frozen && n.forMs ? now + n.forMs : 0 } : a));
      outdate('pool', 'router');   // 冻的是使用中的账号时服务器会当场换走，随后的重读带回来
      return;
    }
    if (ags.router) ags.router = { ...ags.router, settings: /** @type {any} */ (reply)?.settings || { ...ags.router.settings, [key === 'auto' ? 'enabled' : key]: next } };
    outdate('router'); keep();
  },
  reread: (key) => (me.kind === 'user' ? mineClaude.load(true) : key === 'freeze' ? after().then(() => got.pool === 'ready') : loadRouter()),
  // 冻结的值带着时长：重读回来的解冻时刻和要的差不到两分钟就是它
  same(key, now, next) {
    if (key !== 'freeze') return now === next;
    const a = /** @type {any} */ (now), b = /** @type {any} */ (next);
    if (!a || a.frozen !== b.frozen || !b.frozen) return !!a && a.frozen === b.frozen;
    return b.forMs ? !!a.until && Math.abs(a.until - (Date.now() + b.forMs)) < SPAN : !a.until;
  },
  async act(key, at) {
    const id = at?.arg;
    if (me.kind === 'user') return mineClaude.act(key, at);
    if (key === 'refresh') { if (!(await loadUsage(true))) throw new Error(t('读取失败')); }
    else if (key === 'activate') { await post('/active', { id }); await after(); }
    else if (key === 'moveUp') await move(id, -1);
    else if (key === 'moveDown') await move(id, 1);
    else if (key === 'delete') { const name = nameOf(id, ''); await post('/delete', { id }); await after(); return { toast: t('已删除「{name}」', { name }) }; }
    return undefined;
  },
};

/** 添加与编辑，只给账号表单用。失败抛出去，由表单写在按钮旁边 @param {{ id?: string, label: string, token: string, plan: string }} f */
export async function saveAccount({ id, label, token, plan }) {
  await post(id ? '/update' : '/add', { ...(id ? { id } : {}), label: label.trim(), token: token.trim(), plan });
  await after();
  loadUsage(true);
}
