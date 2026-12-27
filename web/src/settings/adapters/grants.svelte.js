// 适配层 · 页面权限：插件页面经授权框拿到的权限，一个插件一节，逐项能撤。授权按「这个使用者 × 这个插件」记，成员和管理员各管各的。
// 声明过、还没允许的也列出来：看得到这个插件会问哪些。
import { api } from '../../lib/api.js';
import { busOn } from '../../lib/bus.js';
import { me } from '../../lib/state.svelte.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { createSource } from '../state/source.svelte.js';
import { whenText } from '../state/serverView.js';
import { ready, refused } from './cell.js';

const src = createSource(() => api.get('/api/plugins/grants').then(clean));
/** 只认这一种形状：旧服务器、半截回包时也不炸 */
function clean(r) {
  const arr = Array.isArray(r?.plugins) ? r.plugins : [];
  return arr.filter((p) => p && typeof p.plugin === 'string').map((p) => ({
    id: p.plugin, name: String(p.pluginName || p.plugin),
    declared: (Array.isArray(p.declared) ? p.declared : []).filter((d) => d && typeof d.id === 'string').map((d) => ({ id: d.id, label: String(d.label || d.id) })),
    granted: p.granted && typeof p.granted === 'object' ? p.granted : {},
  })).filter((p) => p.declared.length);
}
const list = () => src.value || [];
/** 0 没允许过；时间认不出的也算允许过，只是不写什么时候 */
const since = (p, id) => { const iso = p.granted[id]; return !iso ? 0 : Date.parse(iso) || 1; };
const stateText = (at) => (!at ? t('未允许') : at > 1 ? t('允许于 {time}', { time: whenText(at) }) : t('已允许'));
// 一项的名字：「插件|权限」。插件的编号里没有竖线
const split = (item) => { const i = String(item || '').indexOf('|'), p = list().find((x) => x.id === item.slice(0, i)); return { p, id: item.slice(i + 1) }; };
const count = () => list().reduce((n, p) => n + p.declared.filter((d) => since(p, d.id)).length, 0);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'grants',
  load: (force) => (me.kind === 'none' ? Promise.resolve(true) : src.read(force)),
  // 别处允许了、撤了，或插件装卸、开关：都要重读
  open: () => busOn((ev) => { if (ev?.type === 'plugins.grants' || ev?.type === 'plugins.changed') src.read(true); }),
  cell(key) {
    if (key === 'any') return me.kind === 'none' ? ready(false) : src.cell(() => list().length > 0);
    if (key === 'count') return src.cell(count, (n) => ({ text: n ? t('已允许 {n} 项', { n }) : '' }));
    if (key === 'plugins' || key.startsWith('of.')) return src.cell(() => list().length);
    return undefined;
  },
  sections: (key) => (key !== 'plugins' ? [] : list().map((p) => ({ id: `p-${p.id.replaceAll('.', '-')}`, title: p.name, rows: [
    { type: 'list', id: `grants.${p.id}`, label: p.name, items: /** @type {const} */ (`grants.of.${p.id}`), qa: 'skip' },
  ] }))),
  items(key) {
    const p = key.startsWith('of.') ? list().find((x) => x.id === key.slice(3)) : null;
    return (p?.declared || []).map((d) => { const at = since(p, d.id); return { id: `${p.id}|${d.id}`, title: tr(d.label), value: stateText(at), acts: at ? [{ id: 'revoke', label: tc('权限', '撤销'), act: 'grants.revoke', confirm: 'ask' }] : [] }; });
  },
  // 撤别的能马上再允许，撤文件会让页面里开着的文件读写不了
  ask(key, _next, at) {
    const { p, id } = split(at?.item);
    return key !== 'revoke' || id !== 'page.files' ? null : { title: t('撤销「{name}」的文件权限？', { name: p?.name || '' }), body: t('已提供给页面的文件将随之失效：页面中已打开的文件将无法读写，再次使用需重新授权。'), yes: tc('权限', '撤销'), danger: true };
  },
  async act(key, at) {
    if (key !== 'revoke') return;
    const { p, id } = split(at?.item);
    if (!p) return;
    const r = await api.post('/api/plugins/grants', { plugin: p.id, perm: id, allow: false });
    if (r?.error) throw refused(tr(r.error));
    await src.read(true);
  },
};
