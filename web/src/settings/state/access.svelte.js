// Agent 接入的数据：给 agent 的密钥、MCP 接入的状态与授权、调用记录。几个适配层和面板共用这几份。
// 刚生成的密钥只在接口的那一次回答里有，放在内存里，离开这一页就扔掉，不落任何存储。
import { SvelteMap } from 'svelte/reactivity';
import { api } from '../../lib/api.js';
import { fmtClock } from '../../lib/connector.svelte.js';
import { sa } from '../../lib/serverAdmin.svelte.js';
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { whoKey } from '../who.js';
import { ownerName } from './deviceView.js';
import { whenText } from './serverView.js';
import { createSource } from './source.svelte.js';
import { whole } from './whole.js';

/** 代理页、登录页也是 200，不能当成没有密钥、没有授权 */
const listed = (path, key) => async () => { const r = await api.get(path); if (!Array.isArray(r?.[key])) throw new Error('invalid'); return r; };
export const keys = createSource(listed('/api/agent-keys', 'keys'));
export const mcp = createSource(listed('/api/connector', 'grants'));

/** 调用记录：一条授权一份，空串是全部。换来换去时各有各的，不会先露出上一份 @type {SvelteMap<string, ReturnType<typeof createSource>>} */
const logs = new SvelteMap();
/** 没开始看之前是 undefined。不在这里现建：在 $derived 里建出来的状态，那个 $derived 自己收不到它的变化 */
export const logOf = (grant = '') => logs.get(grant);
/** 正在看的那几份记录：重新读取时连它们一起 @type {Map<string, number>} */
const watched = new Map();
export function watchLog(grant = '') {
  if (!logs.has(grant)) logs.set(grant, createSource(listed('/api/connector/audit?limit=100' + (grant ? '&grant=' + encodeURIComponent(grant) : ''), 'calls')));
  watched.set(grant, (watched.get(grant) || 0) + 1);
  logs.get(grant)?.read();
  return () => { const n = (watched.get(grant) || 1) - 1; if (n) watched.set(grant, n); else watched.delete(grant); };
}
export const readLogs = (force = false) => Promise.all([...watched.keys()].map((g) => logs.get(g)?.read(force))).then((r) => r.every((x) => x !== false));

/** 只显示一次的：刚生成的密钥、刚登记的应用。登记时没要密钥的 secret 是空串 */
export const fresh = $state({
  key: /** @type {{ who: string, id: string, label: string, key: string, prompt: string } | null} */ (null),
  app: /** @type {{ who: string, id: string, name: string, secret: string } | null} */ (null),
});
/** 回答晚到时人可能已经换了：只给当初要它的那个人看 @param {'key' | 'app'} k @returns {any} */
export const freshOf = (k) => (fresh[k]?.who === whoKey() ? fresh[k] : null);

const send = async (path, body) => { const r = await api.post(path, body); if (r?.error) throw Object.assign(new Error(r.error), { body: r, rejected: true }); return r; };
export async function createKey(label) {
  const who = whoKey();
  const r = await send('/api/agent-keys/create', { label });
  if (!r?.key) throw new Error('invalid');
  fresh.key = { who, id: r.id, label: r.label || label, key: r.key, prompt: r.prompt || '' };
  keys.read(true);
}
export async function createApp({ name, redirectUri, secret }) {
  const who = whoKey();
  const r = await send('/api/connector/clients', { name, redirectUri, secret });
  if (!r?.client?.id) throw new Error('invalid');
  fresh.app = { who, id: r.client.id, name: r.client.name || name, secret: r.secret || '' };
  mcp.read(true);
}
/** 从屏幕上的名单里拿掉一项：不等重读回来 */
export function drop(src, list, id) { if (src.value) src.put({ ...src.value, [list]: src.value[list].filter((x) => x.id !== id) }); }
export async function revokeKey(id) { await send('/api/agent-keys/revoke', { id }); drop(keys, 'keys', id); if (fresh.key?.id === id) fresh.key = null; keys.read(true); }
export async function revokeGrant(id) { await send('/api/connector/revoke', { id }); drop(mcp, 'grants', id); mcp.read(true); }
export async function deleteApp(id) { await send('/api/connector/clients/delete', { id }); drop(mcp, 'clients', id); if (fresh.app?.id === id) fresh.app = null; mcp.read(true); }
export const saveRules = (patch) => send('/api/connector/settings', patch);

/* —— 显示的字 —— */

const used = (at) => (at ? t('最近使用 {when}', { when: whenText(at) }) : t('从未使用'));
/** 管理员看得到成员的：写明是谁的 */
const whose = (x) => (mcp.value?.canManage && x.owner && x.owner !== 'admin' ? t('成员 · {id}', { id: ownerName(x.owner, me.kind === 'admin' ? sa.users : []) }) : '');
const line = (...a) => a.filter(Boolean).map(whole).join(' · ');
export const keyLine = (k) => line(used(k.seen), k.expiresAt ? t('{date} 到期', { date: whenText(k.expiresAt, { day: true }) }) : '');
/** 关了「允许完全访问」以后，已有的完全访问授权按 Bridge 操作算 */
const scope = (g) => (g.scope !== 'full' ? t('Bridge 操作') : mcp.value?.canManage && mcp.value.settings?.allowFull === false ? t('完全访问（当前仅限 Bridge 操作）') : t('完全访问'));
export const grantLine = (g) => line(scope(g), used(g.lastUsedAt), whose(g));
export const windowLine = (w) => t('{key} 免确认至 {time}', { key: w.key, time: fmtClock(w.until) });
const host = (u) => { try { const x = new URL(u); return x.host || x.protocol; } catch { return u; } };
export const appLine = (c) => line(c.redirectUris?.[0] ? t('返回至 {host}', { host: host(c.redirectUris[0]) }) : t('首次授权时固定返回地址'), c.hasSecret ? t('含密钥') : '', c.grants ? t('{n} 条授权', { n: c.grants }) : t('暂无授权'), whose(c));
