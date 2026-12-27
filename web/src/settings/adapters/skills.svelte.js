// 适配层 · 技能与连接器：面板自己画正文，这里答列表读得怎么样、详情叫什么名字、还在不在。
import { api } from '../../lib/api.js';
import { agentAllowed } from '../../lib/extStore.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { entryOf, parseSeen, skills } from '../state/skills.svelte.js';
import { ready } from './cell.js';

const TYPE = { skill: t('技能'), connector: t('连接器'), plugin: t('Claude 插件'), skillpack: t('技能包') };
const size = (n) => (!n ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const day = (ts) => { const d = new Date(ts || NaN); return isNaN(+d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const many = (type, n) => (type === 'connector' ? t('{n} 个连接器', { n }) : type === 'plugin' ? t('{n} 个插件', { n }) : t('{n} 个技能', { n }));

/** 名字与页名下的几个字；null 是没有了，undefined 是还没读到 @param {string} [arg] */
function about(arg) {
  const S = skills(), v = parseSeen(arg);
  if (!v) return null;
  if (v.k === 'mk') {
    const e = entryOf(S, v);
    if (!e) return S.mk && !S.mk.building ? null : undefined;
    return { name: e.title || e.name, subs: [TYPE[v.kind] || '', tr((S.mk.markets || []).find((m) => m.repo === e.market)?.label || e.market)] };
  }
  const own = S.items.filter((x) => (v.k === 'item' ? x.id === v.id : x.pkg === v.pkg));
  if (!own.length) return S.loaded && !S.loadErr ? null : undefined;
  const all = own.reduce((n, x) => n + (x.size || 0), 0), one = own[0];
  if (v.k === 'pkg') return { name: v.pkg, subs: [many(one.type, own.length), size(all)] };
  if (one.type === 'connector') return { name: one.name, subs: [one.connector?.transport === 'stdio' ? t('本地') : t('远程'), one.scope === 'shared' ? t('全局') : ''] };
  return { name: one.name, subs: [[TYPE[one.type], one.scope === 'shared' ? t('全局') : '', one.version ? 'v' + one.version : ''].filter(Boolean).join(' · '), [one.files ? t('{n} 个文件', { n: one.files }) : '', size(all)].filter(Boolean).join(' · '), day(one.updated)] };
}
const load = () => { const S = skills(); return { load: /** @type {const} */ (!S.loaded ? 'loading' : !S.loadErr ? 'ready' : S.items.length ? 'stale' : 'failed'), error: S.loadErr }; };

/* —— 能改的 —— item 写着改的是哪一个：enabled 与 policy 是扩展的 id，pkg 是范围加包名（见 scoped）；agent、pkgAgent 后面再跟一个 agent */
const SEP = '\n';
/** 同名的包「个人」「全局」里可以各有一个。没写成的那一条要记在它自己的范围名下，不然换过范围再点重试，改的是另一个 @param {string} key @param {string} item */
export const scoped = (key, item) => (key.startsWith('pkg') ? skills().scope + SEP + item : item);
function target(key, at) {
  const S = skills(), pkg = key.startsWith('pkg'), parts = (at?.item || '').split(SEP), scope = pkg ? parts.shift() : '', [id = '', agent = ''] = parts;
  return { S, id, agent, scope, one: S.items.find((x) => x.id === id), all: pkg && scope === S.scope ? S.items.filter((x) => x.pkg === id) : [] };
}
/** undefined：没有这一项，或包里没有一个支持它 */
function valueOf(key, at) {
  const { S, agent, one, all } = target(key, at);
  if (key === 'enabled') return one?.enabled;
  if (key === 'agent') return one ? !!one.agents?.[agent] : undefined;
  if (key === 'policy') return one ? one.connector?.tools || {} : undefined;
  if (key === 'pkg') return all.length ? all.every((x) => x.enabled) : undefined;
  const able = all.filter((x) => agentAllowed(S.support, x, agent));
  return able.length ? able.every((x) => x.agents?.[agent]) : undefined;
}
const WRITES = ['enabled', 'agent', 'policy', 'pkg', 'pkgAgent'];
const sorted = (o) => JSON.stringify(Object.entries(o || {}).sort(([a], [b]) => (a < b ? -1 : 1)));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'skills',
  async load(force) {
    const S = skills();
    const [ok] = await Promise.all([S.load(), force && (S.mk || S.mkErr) ? S.loadMarket() : null]);
    return ok;
  },
  open(_cx, at) {
    const S = skills();
    if (S.mk?.building || (parseSeen(at?.arg)?.k === 'mk' && !S.mk)) S.loadMarket();   // 服务器还在取市场时隔一会儿再问；离开这一页就停
    return () => S.stop();
  },
  cell(key, at) {
    if (WRITES.includes(key)) return ready(valueOf(key, at), load());
    if (key === 'list') return ready(skills().loaded ? skills().items.length : undefined, load());
    const a = about(at?.arg), S = skills(), lost = parseSeen(at?.arg)?.k === 'mk' ? S.mkErr : S.loadErr;
    const l = { load: /** @type {const} */ (a !== undefined ? 'ready' : lost ? 'failed' : 'loading'), error: lost };
    if (key === 'name') return ready(a?.name, l);
    if (key === 'exists') return ready(a ? true : a === null ? false : undefined, l);
    if (key === 'kind') return ready(a?.subs[0] || '', l);
    if (key === 'size') return ready(a?.subs[1] || '', l);
    if (key === 'day') return ready(a?.subs[2] || '', l);
    return undefined;
  },
  send(key, next, at) {
    const { S, id, agent, scope, one } = target(key, at);
    if (key === 'pkg') return api.post(S.base + '/bulk', { pkg: id, scope, action: next ? 'enable' : 'disable' });
    if (key === 'pkgAgent') return api.post(S.base + '/bulk', { pkg: id, scope, action: 'agents', agents: { [agent]: next } });
    if (key === 'agent') return api.post(S.base + '/update', { id, agents: { [agent]: next } });
    if (key === 'enabled') return api.post(S.base + '/update', { id, enabled: next });
    // 工具权限只交改了的几样；回到「需要批准」是把存着的那一条去掉
    const was = one?.connector?.tools || {}, to = /** @type {Record<string, string>} */ (next);
    return api.post(S.base + '/update', { id, toolPolicy: Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(to)])].filter((k) => was[k] !== to[k]).map((k) => [k, to[k] || 'always_ask'])) });
  },
  apply(key, next, reply, at) {
    const { S, id, agent, one, all } = target(key, at), got = /** @type {any} */ (reply)?.item;
    if (key === 'pkg') S.items = S.items.map((x) => (all.includes(x) ? { ...x, enabled: !!next } : x));
    else if (key === 'pkgAgent') S.items = S.items.map((x) => (all.includes(x) && agentAllowed(S.support, x, agent) ? { ...x, agents: { ...x.agents, [agent]: !!next } } : x));
    else if (one) S.put(got || { ...one, ...(key === 'enabled' ? { enabled: !!next } : key === 'agent' ? { agents: { ...one.agents, [agent]: !!next } } : { connector: { ...one.connector, tools: next } }) });
    if (key.startsWith('pkg')) S.load();
  },
  reread: () => skills().load(),
  same: (key, a, b) => (key === 'policy' ? sorted(a) === sorted(b) : a === b),
};
