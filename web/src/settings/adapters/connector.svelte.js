// 适配层 · MCP 接入：Claude 等应用以远程 MCP 接进来。连接地址、授权、手动登记的应用、调用记录每个人看自己的，接入规则只有管理员能改。
// 服务器没有这个接口时（404）整组不出现。数据在 state/access.svelte.js。
import { busOn } from '../../lib/bus.js';
import { grantTitle } from '../../lib/connector.svelte.js';
import { me, pluginOn } from '../../lib/state.svelte.js';
import { loadUsers } from '../../lib/serverAdmin.svelte.js';
import { t } from '../../lib/i18n.js';
import { appLine, deleteApp, freshOf, logOf, mcp, readLogs, revokeGrant, saveRules } from '../state/access.svelte.js';
import { copyOr, reasonOf } from '../state/reason.js';
import { ready } from './cell.js';

const on = () => me.kind !== 'none' && pluginOn('connector');
const RULES = ['enabled', 'allowFull', 'confirm', 'windowMin', 'defaultDevice'];
const grant = (id) => mcp.value?.grants.find((g) => g.id === id);
const app = (id) => (mcp.value?.clients || []).find((c) => c.id === id);

const minutes = (v) => (v.choices?.windowMin || [0, 10, 30, 120]).map((n) => ({ value: n, label: n ? t('{n} 分钟', { n }) : t('不提供') }));
/** 存着的那台已经移除时写明，不让它看着像「不指定」 */
function computers(v) {
  const list = (v.devices || []).map((d) => ({ value: d.id, label: d.online ? d.name || d.id : t('{name}（离线）', { name: d.name || d.id }) })), now = v.settings.defaultDevice;
  return [{ value: '', label: t('不指定') }, ...list, ...(now && !list.some((o) => o.value === now) ? [{ value: now, label: t('已移除的设备') }] : [])];
}
const MORE = { windowMin: (v) => ({ options: minutes(v) }), defaultDevice: (v) => ({ options: computers(v) }) };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'connector',
  load: async (force) => (on() ? (await Promise.all([mcp.read(force), readLogs(force)])).every(Boolean) : true),
  open() {
    if (me.kind === 'admin' && me.features?.multiUser) loadUsers();   // 成员的授权要写得出名字
    return busOn((ev) => { if (ev?.type === 'connector.grants' && on()) { mcp.read(true); readLogs(true); } });
  },
  cell(key, at) {
    if (!on()) return null;
    if (RULES.includes(key)) return mcp.cell((v) => (v.canManage ? v.settings?.[key] ?? (key === 'defaultDevice' ? '' : null) : null), (_, v) => MORE[key]?.(v) || {});
    if (key === 'fresh') return ready(!!freshOf('app'));
    if (key === 'manage') return mcp.cell((v) => !!v.canManage);
    // 不能改的人只看得到开没开
    if (key === 'state') return me.kind === 'admin' ? null : mcp.cell((v) => !!v.settings?.enabled, (x) => ({ text: x ? t('已启用') : t('已停用'), tone: x ? 'ok' : 'off' }));
    if (key === 'url') return mcp.cell((v) => v.url || null, () => ({ text: '' }));
    if (key === 'urlText') return mcp.cell((v) => v.url || null);
    if (key === 'grants') return mcp.cell((v) => v.grants.length);
    if (key === 'apps') return mcp.cell((v) => (Array.isArray(v.clients) ? v.clients.length : null));
    if (key === 'log') return logOf(at?.arg)?.cell((v) => v.calls.length) || { value: undefined, state: 'ok', load: 'loading' };
    if (key === 'grantName') return mcp.cell(() => { const g = grant(at?.arg); return g ? grantTitle(g) : null; });
    if (key === 'grantExists') return mcp.cell(() => !!grant(at?.arg));
    return undefined;
  },
  items: () => (mcp.value?.clients || []).map((c) => ({ id: c.id, title: c.name || c.id, sub: appLine(c), acts: [
    { id: 'copy', label: t('复制编号'), act: 'connector.copyApp', done: t('已复制') }, { id: 'delete', label: t('删除'), act: 'connector.deleteApp', busy: t('正在删除…'), confirm: 'ask', danger: true },
  ] })),
  send: (key, next) => saveRules({ [key]: next }),
  apply(key, next, r) { if (mcp.value) mcp.put({ ...mcp.value, settings: { ...mcp.value.settings, [key]: r?.settings?.[key] ?? next } }); },
  reread: () => mcp.read(true),
  ask(key, _next, at) {
    if (key === 'revoke') { const g = grant(at?.item); return { title: t('吊销「{name}」？', { name: g ? grantTitle(g) : '' }), body: t('该应用将立即无法访问，需重新授权才能连接。'), yes: t('吊销'), danger: true }; }
    if (key === 'deleteApp') return { title: t('删除「{name}」？', { name: app(at?.item)?.name || '' }), body: t('该应用的授权将一并失效。'), yes: t('删除'), danger: true };
    return null;
  },
  async act(key, at) {
    if (key === 'copyUrl') return copyOr(mcp.value?.url || '');
    if (key === 'copyApp') return copyOr(at?.item || '');
    if (key === 'revoke' && at?.item) await revokeGrant(at.item);
    if (key === 'deleteApp' && at?.item) await deleteApp(at.item);
    if (key === 'allLog') return { go: { page: 'shared/access-log' } };
    if (key === 'refreshLog' && (await logOf(at?.arg)?.read(true)) === false) throw new Error(t('读取失败'));
  },
  explain: (e) => reasonOf(e),
};
