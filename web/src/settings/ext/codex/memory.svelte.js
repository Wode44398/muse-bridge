// 适配层 · Codex 的记忆（/api/codex/settings/memory）。本机各 Codex 账号共用一份，开关和清除管的都是整台主机。
// 读它会把本机账号的 Codex 进程启动起来，所以只有「记忆」一页用到。
import { api } from '../../../lib/api.js';
import { t, tr } from '../../../lib/i18n.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';

const URL = '/api/codex/settings/memory';
const R = createReads(['data', 'text']);
let data = $state.raw(/** @type {{ enabled: boolean, allowTools: boolean } | null} */ (null)), blocks = $state.raw(/** @type {string[] | null} */ (null));
/** 装的 Codex 版本不支持时接口回 409，带着原因：不是读取失败，重试也没有用 */
let why = $state('');
const read = () => R.read('data', () => api.get(URL).then((r) => { why = ''; return r; }, (e) => { if (e?.status !== 409) throw e; why = tr(e.body?.error || e.message); return null; }), (r) => { data = r; }, () => { data = null; });
/** 展开时才取正文：可能很长 */
export const loadText = () => { R.outdate('text'); return R.read('text', () => api.get(URL + '/view'), (r) => { blocks = r?.blocks || []; }); };
export const memoryText = () => ({ blocks, load: R.load('text', !!blocks) });

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'codexMemory', ext: 'codex',
  load: read,
  cell(key) {
    if (key === 'why') return ready(why, { text: t('不可用') });
    if (key === 'whyText') return ready(why);
    if (key !== 'enabled' && key !== 'allowTools') return undefined;
    return R.got.data === 'none' || why ? null : ready(data ? !!data[key] : undefined, { load: R.load('data', !!data) });
  },
  send: (key, next) => api.post(URL, { patch: { [key]: next } }),
  apply(key, next, r) { R.outdate('data'); data = typeof /** @type {any} */ (r)?.enabled === 'boolean' ? /** @type {any} */ (r) : { ...data, [key]: next }; },
  reread: () => { R.outdate('data'); return read(); },
  explain: (e) => tr(/** @type {any} */ (e)?.body?.error || /** @type {any} */ (e)?.message || ''),
  async act(key) {
    if (key !== 'reset') return undefined;
    await api.post(URL + '/reset', { confirmHost: true });
    if (blocks) blocks = [];
    return { toast: t('Codex 记忆已删除') };
  },
};
