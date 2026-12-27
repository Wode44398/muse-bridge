// 首页分页扇的数据。只用现成的接口与本机快照；画成什么在 arches.js。
// dimensio 只看快照：读它的任何接口都会把没在运行的它拉起来，不能为了画一片扇面去拉。
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { recall, remember } from '../../lib/lastKnown.js';
import { ags, agentById, loadAgents, loadPool, loadUsage, visibleClaudeAccounts } from '../../lib/agentSettings.svelte.js';
import { fetchMyUsage } from '../../lib/me.js';
import { isFrozenNow } from '../../lib/poolFreeze.svelte.js';
import { agyBay, claudeBay, codexBay, dimensioBay, free, idleBay, memberBay, studioBay, unread } from './arches.js';
import { mods } from './modules.svelte.js';

const LK = 'settings.fan';
// 各家自己的设置页记下的快照（lib/codex、lib/agy、modules/studio 里的键）。那几份模块属于扩展，核心不能引，只读它们存下的数据
const snapshots = () => ({ codex: recall('codex')?.pool || null, agy: recall('agyPool') || null, studio: recall('studio.catalog') || null, dimensio: recall('dimensio.settings')?.info || null });
let kept = $state.raw(snapshots());

/** raw：这次读到的；tried：问过了（读不到也算），还没问完的画成正在加载 */
const got = $state({ codex: null, agy: null, studio: null, mine: null });
const tried = $state({ claude: false, codex: false, agy: false, studio: false, mine: false });
const last = $state({ v: recall(LK) || {} });

// 离刷新越近数越变：开着设置时一分钟重算一次，不用重新取数
let now = $state(Date.now());
export function archClock() {
  const tick = () => { if (!document.hidden) now = Date.now(); }, id = setInterval(tick, 60_000);
  tick(); document.addEventListener('visibilitychange', tick);
  return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
}
const usable = (list) => list.filter((a) => !isFrozenNow(a, now));
// 令牌失效、要同意新条款的，带着的额度是以前读到的，不能算还能用。分派状态由账号池那一层取，打开设置时就会问
const claudeOk = (a) => { const b = ags.router?.blocks?.[a.id]; return b?.type !== 'auth' && !b?.terms; };

const when = {};
const quiet = async (k, load) => { const t0 = Date.now(); try { await load(); when[k] = t0; } catch {} tried[k] = true; };
let at = 0, who = '';
/** 打开设置时取一次；短时间内重复调不再取。force：断线后又连上 */
export function loadArches(force = false) {
  const now = me.kind + ':' + (me.uid || me.user || '');
  if (now !== who) { who = now; at = 0; Object.assign(got, { codex: null, agy: null, studio: null, mine: null }); for (const k of Object.keys(tried)) tried[k] = false; last.v = recall(LK) || {}; }
  kept = snapshots();
  if (me.kind === 'none' || (!force && Date.now() - at < 15_000)) return;
  at = Date.now();
  if (me.kind === 'user') { quiet('mine', async () => { got.mine = await fetchMyUsage(); }); return; }
  loadAgents().then(loadPools);
}
function loadPools() {
  // 没开、没登录的不去问：问了也没有数
  const on = (id) => { const a = agentById(id); return !!(a?.runnable && a.switch && a.authed); };
  quiet('claude', async () => { await loadPool(); if (ags.poolOk) await loadUsage(); });
  if (on('codex')) quiet('codex', async () => { got.codex = await api.get('/api/codex/pool/usage'); }); else tried.codex = true;
  if (on('agy')) quiet('agy', async () => { const [p, u] = await Promise.all([api.get('/api/agy/pool'), api.get('/api/agy/pool/usage')]); got.agy = { ...p, usage: u?.usage || {} }; }); else tried.agy = true;
  if (on('studio')) quiet('studio', async () => { got.studio = (await api.get('/api/studio/catalog'))?.kinds || {}; }); else tried.studio = true;
}

/** 这一次读到的号池原样的回包，还没读到是 null。点进那一家时交给它的账号池，不用等它自己再读一遍 @param {string} id */
export const rawPool = (id) => (id === 'codex' || id === 'agy' ? got[id] : null);
/** 上面那一份的请求是什么时候发出的 @param {string} id */
export const rawAt = (id) => when[id] || 0;
/** 每分钟走一格的时刻：额度跨过重置点时跟着重算 */
export const clockNow = () => now;

const agyList = (p) => (p?.accounts || []).filter((a) => p.localAuthed !== false || a.source !== 'local' || a.hasToken);
/** 这一刻这一家画成什么。没读到、又没有旧的可画，回 loading @param {string} id @returns {import('./arches.js').Bay} */
export function bayOf(id) {
  if (me.kind !== 'admin') return id === 'claude' && me.kind === 'user' ? (tried.mine ? memberBay(got.mine) : { ...unread(), loading: true }) : free();
  const idle = idleBay(agentById(id), id, mods.list.find((m) => m.id === id) || null);
  if (idle) return idle;
  const wait = { ...unread(), loading: true };
  if (id === 'dimensio') return dimensioBay(kept.dimensio);
  if (id === 'claude') { const list = visibleClaudeAccounts(); return list.length || tried.claude ? claudeBay(usable(list).filter(claudeOk), ags.usage, now) : last.v.claude || wait; }
  const raw = got[id] || kept[id];
  if (!raw) return tried[id] ? unread() : last.v[id] || wait;
  return id === 'codex' ? codexBay(usable(raw.accounts || []), now) : id === 'agy' ? agyBay(usable(agyList(raw)), raw.usage, now, raw.router?.blocks) : id === 'studio' ? studioBay(raw) : unread();
}
/** 记下来，下次打开第一帧就画得出 @param {{ id: string, loading?: boolean }[]} items */
export function keepArches(items) {
  if (!items.length || items.some((x) => x.loading)) return;
  remember(LK, Object.fromEntries(items.map(({ id, long, short, note, st, tone }) => [id, { long, short, note, st, tone }])));
}
/** 成员自己的用量（首页「用量」一节）。没读到、不限量的回 null */
export const myUsage = () => (got.mine && !got.mine.unlimited ? got.mine : null);
