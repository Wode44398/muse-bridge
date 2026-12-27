// 适配层 · 主机上那个 agy 的 MCP 服务器与插件（agy mcp …、agy plugin …），只给主机管理员。
// 读一次就要跑一次 agy 的命令，所以各自只有自己那一页用到；写操作的回包就是最新的清单。
import { api } from '../../../lib/api.js';
import { t } from '../../../lib/i18n.js';
import { agyPrefs } from '../../../lib/agy/settings.svelte.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';

/** @param {string} id @param {'mcp' | 'plugins'} box @param {(x: any, id: string) => import('../../manifest/types').Item} row @param {(name: string) => string} gone */
function cliList(id, box, row, gone) {
  const URL = `/api/agy/${box}`, R = createReads(['list']);
  const put = (r) => { if (!Array.isArray(r?.items)) return false; Object.assign(agyPrefs[box], { items: r.items, parseError: !!r.parseError, rawOutput: String(r.rawOutput || '') }); return true; };
  const read = () => R.read('list', () => api.get(URL), put);
  const have = () => R.got.list === 'ready' || agyPrefs[box].items.length > 0;
  const take = (r) => { R.outdate('list'); if (!put(r)) read(); };
  /** @type {import('../../manifest/types').Adapter} */
  const a = {
    id, ext: 'agy',
    load: read,
    cell(key, at) {
      if (key === 'list') return ready(agyPrefs[box].items.length, { load: R.load('list', have()) });
      // agy 换了输出格式、认不出来时照原样给人看
      if (key === 'raw') return ready(agyPrefs[box].parseError ? agyPrefs[box].rawOutput : '');
      if (key === 'on') { const x = agyPrefs[box].items.find((i) => i.name === at?.item); return ready(x ? !!x.enabled : undefined, { load: R.load('list', have()) }); }
      return undefined;
    },
    items: (key) => (key === 'list' && !agyPrefs[box].parseError ? agyPrefs[box].items.map((x) => row(x, id)) : []),
    send: (_key, next, at) => api.post(URL + '/toggle', { name: at?.item, enabled: next }),
    apply(_key, next, r, at) { agyPrefs[box].items = agyPrefs[box].items.map((x) => (x.name === at?.item ? { ...x, enabled: next } : x)); take(r); },
    reread: () => { R.outdate('list'); return read(); },
    async act(key, at) {
      const name = String(at?.item || '');
      if (key === 'refresh') { R.outdate('list'); if (!(await read())) throw new Error(t('读取失败')); return undefined; }
      if (key === 'remove') { take(await api.post(URL + (box === 'mcp' ? '/remove' : '/uninstall'), { name })); return { toast: gone(name) }; }
      return undefined;
    },
  };
  return Object.assign(a, { take });
}

export const mcp = cliList('agyMcp', 'mcp', (x, id) => ({ id: x.name, title: x.name, sub: [x.type, x.target].filter(Boolean).join(' · '), tags: x.envKeys?.length ? [x.envKeys.join(', ')] : [], toggle: `${id}.on`,
  acts: [{ id: 'remove', label: t('删除'), act: `${id}.remove`, busy: t('正在删除…'), danger: true, confirm: { title: t('删除 MCP 服务器「{name}」？', { name: x.name }), body: t('将从本机 Antigravity 的 MCP 配置中移除该服务器，新会话将不再加载它。'), yes: t('删除') } }] }), (name) => t('已删除「{name}」', { name }));

export const plugins = cliList('agyPlugins', 'plugins', (x, id) => ({ id: x.name, title: x.name, sub: x.path || '', tags: [x.version ? 'v' + x.version : '', x.source || ''].filter(Boolean), toggle: `${id}.on`,
  acts: [{ id: 'remove', label: t('卸载'), act: `${id}.remove`, busy: t('正在卸载…'), danger: true, confirm: { title: t('卸载插件「{name}」？', { name: x.name }), body: t('卸载后 Antigravity CLI 将移除该插件文件及配置。'), yes: t('卸载') } }] }), (name) => t('已卸载「{name}」', { name }));
