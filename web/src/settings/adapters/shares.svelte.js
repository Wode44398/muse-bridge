// 适配层 · 分享链接：文件的直链与分享空间。每个人能列出、撤销自己的；进得了服务器管理的管理员能看全部。
import { api } from '../../lib/api.js';
import { loadUsers } from '../../lib/serverAdmin.svelte.js';
import { me } from '../../lib/state.svelte.js';
import { reasonOf } from '../state/reason.js';
import { createSource } from '../state/source.svelte.js';
import { ready } from './cell.js';

const read = (all) => createSource(async () => {
  const r = await api.get('/api/share/list' + (all ? '?all=1' : ''));
  if (!Array.isArray(r?.links)) throw new Error('invalid');   // 代理页、登录页也是 200，不能当成没有链接
  return r;
});
const mine = read(false), everyone = read(true);
let wanted = 0;
/** @param {boolean} all @returns {any[]} */
export const shareLinks = (all) => (all ? everyone : mine).value?.links || [];

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'shares',
  async load(force) {
    if (me.kind === 'none') return true;
    return (await Promise.all([mine.read(force), me.kind === 'admin' && wanted ? everyone.read(force) : true])).every(Boolean);
  },
  open(cx) {
    if (!cx.who?.includes('admin')) return undefined;
    wanted++;
    everyone.read();
    if (me.features?.multiUser) loadUsers();
    return () => { wanted--; };
  },
  cell(key) {
    const src = key === 'all' ? everyone : key === 'mine' || key === 'count' ? mine : null;
    if (!src) return undefined;
    if (me.kind === 'none') return ready(0);
    return src.cell((v) => v.links.length, (n) => ({ text: String(n) }));
  },
  ask: () => null,
  async act(key, at) {
    if (key !== 'revoke' || !at?.item) return;
    await api.post('/api/share/revoke', { token: at.item });
    for (const s of [mine, everyone]) if (s.value) s.put({ ...s.value, links: s.value.links.filter((x) => x.token !== at.item) });
  },
  explain: (e) => reasonOf(e),
};
