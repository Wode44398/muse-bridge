// 适配层 · 与 Codex 桌面端同步（/api/codex/settings/desktop）。挑哪些导入在面板 codex/Import 里
import { api } from '../../../lib/api.js';
import { t, tr } from '../../../lib/i18n.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';
import { whenText } from '../../state/serverView.js';

const URL = '/api/codex/settings/desktop';
const R = createReads(['data']);
let data = $state.raw(/** @type {{ enabled: boolean, last?: number, error?: string } | null} */ (null));
const read = () => R.read('data', () => api.get(URL), (r) => { data = r; }, () => { data = null; });
/** 扫描和导入的回包里也带着同一份状态 @param {any} r */
export const noteDesktop = (r) => { if (typeof r?.enabled === 'boolean') { R.outdate('data'); data = r; } };

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'codexDesktop', ext: 'codex',
  load: read,
  cell(key) {
    if (R.got.data === 'none') return key === 'auto' ? null : ready('');
    if (key === 'auto') return ready(data ? !!data.enabled : undefined, { load: R.load('data', !!data) });
    if (key === 'last') return ready(data?.error ? tr(data.error) : data?.enabled && data.last ? t('上次同步：{time}', { time: whenText(data.last) }) : '');
    return undefined;
  },
  send: (_key, next) => api.post(URL, { enabled: next }),
  apply(_key, next, r) { R.outdate('data'); data = typeof /** @type {any} */ (r)?.enabled === 'boolean' ? /** @type {any} */ (r) : { ...data, enabled: !!next }; },
  reread: () => { R.outdate('data'); return read(); },
  explain: (e) => tr(/** @type {any} */ (e)?.body?.error || /** @type {any} */ (e)?.message || '') || t('无法读取桌面端数据'),
};
