// 适配层 · 数据与备份：平台分给这个实例的配额、此刻用量、备份。都只读，改在成员门户那边。
// 平台没送来过时各组是 null，写「尚未核实」；送来过但超过几分钟没更新的照写，页名下注明是几点的。
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { fleetPortal, returnToPortal } from '../../lib/fleetPortal.js';
import { fleet } from '../state/server.svelte.js';
import { poll } from '../state/source.svelte.js';
import { pair, quotaParts, whenText } from '../state/serverView.js';
import { ready } from './cell.js';

const unsure = () => ({ value: 'unknown', state: /** @type {const} */ ('ok'), load: fleet.load, text: t('尚未核实') });
/** 一组数据里的一格。整组没有是没核实；有这一组、没有这一格也是 */
const of = (group, pick) => {
  if (fleet.value === undefined) return /** @type {any} */ ({ value: undefined, state: 'ok', load: fleet.load });
  const g = fleet.value?.[group], text = g ? pick(g, fleet.value) : null;
  return text === null || text === undefined ? unsure() : { value: text || '-', state: /** @type {const} */ ('ok'), load: fleet.load, text: String(text) };
};
const part = (id) => (_, f) => { const p = quotaParts(f).find((x) => x.id === id); return p ? p.text || null : null; };
const minutes = (n) => (n % 60 ? t('{n} 分钟', { n }) : t('{n} 小时', { n: n / 60 }));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'fleet',
  load: (force) => (me.features?.fleet ? fleet.read(force) : Promise.resolve(true)),
  open: () => poll(() => fleet.read(true), () => 60_000),
  cell(key) {
    if (key === 'asof') { const f = fleet.value; return ready('', { text: f?.stale ? (f.syncedAt ? t('{time} 的数据，尚未核实', { time: whenText(f.syncedAt) }) : t('尚未收到平台数据')) : '' }); }
    if (key === 'mem') return of('quota', part('mem'));
    if (key === 'cpu') return of('quota', part('cpu'));
    if (key === 'sto') return of('quota', (q, f) => (q.storageMiB ? part('sto')(q, f) : f.usage?.storageBytes == null ? t('不限') : `${part('sto')(q, f) || ''} · ${t('不限')}`));
    if (key === 'pids') return of('quota', (q) => (q.pids == null ? null : q.pids ? String(q.pids) : t('不限')));
    if (key === 'idle') return of('quota', (q) => (q.idleMinutes == null ? null : q.idleMinutes ? minutes(q.idleMinutes) : t('关闭')));
    // 0 是没设到期时间；没给这一格的不能说成长期有效
    if (key === 'expires') return of('quota', (q) => (q.expiresAt == null ? null : q.expiresAt ? whenText(q.expiresAt, { day: true }) : t('长期有效')));
    // 0 是没有开通平台的模型服务，不是不限
    if (key === 'daily') return of('quota', (q, f) => (q.poolDaily == null ? null : !q.poolDaily ? t('未开通') : f.usage?.poolUsed == null || f.stale ? t('{n} 次', { n: q.poolDaily }) : t('{used} / {n} 次', { used: f.usage.poolUsed, n: q.poolDaily })));
    if (key === 'backupAt') return of('backup', (b) => (b.last ? whenText(b.last.at) : t('暂无备份')));
    if (key === 'backupSize') return of('backup', (b) => { if (!b.last) return null; if (b.last.bytes == null) return null; const p = pair(b.last.bytes, 0); return `${p.used} ${p.unit}`; });
    if (key === 'backupCount') return of('backup', (b) => (b.count == null ? null : b.max ? t('{n} / {max} 份', { n: b.count, max: b.max }) : t('{n} 份', { n: b.count })));
    if (key === 'hasBackup') return fleet.value === undefined ? { value: undefined, state: 'ok', load: fleet.load } : ready(!!fleet.value?.backup?.last);
    if (key === 'portal') return ready(!!fleetPortal());
    return undefined;
  },
  async act(key) { if (key === 'back') returnToPortal(); },
};
