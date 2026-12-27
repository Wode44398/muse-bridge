// 适配层 · 某个成员的 token 用量（GET /api/usage/members）：用服务器账号的、自己账号的、来源没记录的各一格。
// 自己账号的服务端只给总数，没有账号名、分页与模型。第一次可能要把他的全部记录扫一遍，所以不和名单一起读。
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { compact } from '../../lib/usage/format.js';
import { createSource } from '../state/source.svelte.js';
import { ready } from './cell.js';

const source = createSource(() => api.get('/api/usage/members'), { fresh: 60_000 });
const say = ({ d1, d7, d30, all }) => (all ? t('近 24 小时 {a}，近 7 日 {b}，近 30 日 {c}', { a: compact(d1), b: compact(d7), c: compact(d30) }) : '');
/** 逐小时的 [小时, token] → 和服务端给「自己账号」的那几个数同一种口径（往前数 24 小时、7 天、30 天） */
export function spans(rows, now = Date.now()) {
  const out = { d1: 0, d7: 0, d30: 0, all: 0 }, hour = Math.floor(now / 3600_000);
  for (const [h, n] of rows || []) { out.all += n; for (const [k, d] of [['d1', 1], ['d7', 7], ['d30', 30]]) if (h > hour - d * 24) out[k] += n; }
  return out;
}
const one = (at, get) => source.cell((v) => { const m = v.members?.find((x) => x.id === at?.arg); return m && !m.error ? get(m) : null; }, (x) => ({ value: x.all, text: x.all ? compact(x.all) : t('无'), sub: say(x) }));
const OF = { server: (m) => spans(m.shared), own: (m) => m.own, unknown: (m) => { const x = spans(m.unknown); return x.all ? x : null; } };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'memberUsage',
  load: (force) => (me.kind === 'admin' && me.features?.multiUser ? source.read(force) : Promise.resolve(true)),
  cell(key, at) {
    if (Object.hasOwn(OF, key)) return one(at, OF[key]);
    if (key.endsWith('Sub') && Object.hasOwn(OF, key.slice(0, -3))) return ready(one(at, OF[key.slice(0, -3)])?.sub || '');
    return undefined;
  },
};
