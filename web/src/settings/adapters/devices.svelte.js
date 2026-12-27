// 适配层 · 我的设备：登记在这个账号下的电脑、端口转发。名册和转发各有一份全站共用的状态（lib/devices.svelte.js），这里不另存。
import { api } from '../../lib/api.js';
import { copyText } from '../../lib/clipboard.js';
import { addForward, devices, dropForward, forwards, forwardShareUrl, loadDevices, loadForwards, thisDeviceId } from '../../lib/devices.svelte.js';
import { openExternalUrl } from '../../lib/pluginUi.svelte.js';
import { me, pluginOn } from '../../lib/state.svelte.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { whenText } from '../state/serverView.js';
import { ready, refused } from './cell.js';

/** @typedef {import('../manifest/types').Cell} Cell */
const on = () => me.kind !== 'none' && pluginOn('devices');
/** @returns {Cell['load']} */
const devLoad = () => (!on() ? 'ready' : devices.err ? (devices.loaded ? 'stale' : 'failed') : devices.loaded ? 'ready' : 'loading');
/** @returns {Cell['load']} */
const fwdLoad = () => (!on() ? 'ready' : !forwards.loaded ? 'loading' : forwards.err ? (forwards.list.length ? 'stale' : 'failed') : 'ready');
const got = (load, value, more) => (load === 'loading' || load === 'failed' ? { value: undefined, state: /** @type {const} */ ('ok'), load } : ready(value, { load, ...more }));

const find = (id) => devices.list.find((d) => d.id === id);
export const mine = (d) => d.id === thisDeviceId();
/** 三档一律这么写，全站同一套 */
export const TIERS = { off: () => tc('开关', '关闭'), observe: () => t('仅查看'), control: () => t('可操作') };
export const tierText = (d) => TIERS[d?.client?.tier]?.() || '';
const ms = (iso) => Date.parse(iso || '') || 0;
/** 最后一次在线到什么时候。lastOnlineAt 记的是连上的那一刻，断开的时刻在 lastOfflineAt；服务器自己停掉时没来得及记断开，用最后一次请求 */
export const lastOn = (d) => { const up = ms(d.lastOnlineAt), down = ms(d.lastOfflineAt); return !up || down >= up ? down : Math.max(up, ms(d.lastSeenAt)); };
export const stateText = (d) => (d.revoked ? t('已吊销') : d.online ? t('在线') : lastOn(d) ? whenText(lastOn(d)) : t('从未连接'));
export const systemText = (d) => d.client?.os || { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[d.platform] || d.platform || '';
/** 能转发端口的：客户端够新、没被吊销 */
export const forwardable = () => devices.list.filter((d) => !d.revoked && (d.client?.caps || []).includes('http'));
export const createForward = (id, port, label) => addForward(id, port, label);

/** 某一台的一格：没有这一台是 undefined 的话会一直等，所以名册读到以后写 null */
const of = (at, pick) => { const d = find(at?.arg), load = devLoad(); const v = d ? pick(d) : null; return load === 'loading' || load === 'failed' ? got(load, undefined) : v === null || v === undefined || v === '' ? null : typeof v === 'object' ? ready(v.value, { load, ...v }) : ready(v, { load }); };

/** @type {Record<string, (at?: import('../manifest/types').At) => Cell | null>} */
const CELLS = {
  online: () => { const n = devices.list.filter((d) => d.online).length; return got(devLoad(), n, { text: n ? t('{n} 台在线', { n }) : '' }); },
  list: () => got(devLoad(), devices.list.length),
  forwards: () => got(fwdLoad(), forwards.list.length),
  canForward: () => got(devLoad(), forwardable().length > 0),
  exists: (at) => got(devLoad(), !!find(at?.arg)),
  name: (at) => of(at, (d) => d.name),
  state: (at) => of(at, (d) => ({ value: d.online ? 'on' : 'off', text: d.online || d.revoked ? stateText(d) : lastOn(d) ? t('离线 · {time}', { time: whenText(lastOn(d)) }) : t('从未连接') })),
  tier: (at) => of(at, (d) => { const x = tierText(d); return x ? { value: d.client.tier, text: x, lock: { by: mine(d) ? t('可在「{page}」中更改', { page: t('让 agent 操作此电脑') }) : t('仅可在该设备上更改'), ...(mine(d) ? { go: { page: 'device/control' } } : {}) } } : null; }),
  system: (at) => of(at, systemText),
  host: (at) => of(at, (d) => d.hostname),
  version: (at) => of(at, (d) => d.client?.version),
  kind: (at) => of(at, (d) => (d.kind === 'legacy' ? t('旧版客户端') : t('桌面客户端'))),
  same: (at) => of(at, (d) => (d.sameMachine ? { value: true, text: t('是') } : null)),
  id: (at) => of(at, (d) => d.id),
  isOn: (at) => of(at, (d) => ({ value: d.online })),
  revoked: (at) => of(at, (d) => ({ value: !!d.revoked })),
};

const action = async (id, body) => { const r = await api.post('/api/devices/action', { id, ...body }); if (r?.error) throw refused(tr(r.error)); return r; };

let going = /** @type {Promise<void> | null} */ (null);
/** 转发名单：根页和进页同一刻都要，只问一次；增删以后的重读（loadForwards 本身）不走这里，免得拿到改之前的 */
const readForwards = () => (going ||= loadForwards().finally(() => { going = null; }));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'devices',
  async load(force) {
    if (!on()) return true;
    await Promise.all([!force && devices.loaded && !devices.err ? 0 : loadDevices(!!force), force ? loadForwards() : readForwards()]);
    return !devices.err && !forwards.err;
  },
  // 在线与否由总线即时推；进页时重读一次名册，别处改的名字、吊销才看得到
  open() { if (on()) loadDevices(true); },
  cell: (key, at) => CELLS[key]?.(at),
  async send(key, v, at) {
    if (key !== 'name') return {};
    const name = String(v || '').trim();
    if (!name) throw refused(t('名称不能为空'));
    return action(at?.arg, { action: 'rename', name });
  },
  apply(key, v, r, at) { const d = find(at?.arg); if (key === 'name' && d) d.name = r?.device?.name || String(v || '').trim(); },
  reread: () => loadDevices(true).then(() => !devices.err),
  async act(key, at) {
    const id = at?.arg, f = forwards.list.find((x) => x.token === at?.item);
    if (key === 'stop' || key === 'revoke' || key === 'delete') {
      await action(id, { action: key });
      if (key === 'delete') { devices.list = devices.list.filter((d) => d.id !== id); loadForwards(); }
      await loadDevices(true);
      return { toast: key === 'stop' ? t('已断开，客户端将自动重新连接') : key === 'revoke' ? t('已吊销，该电脑需重新登录才能连接') : t('已删除') };
    }
    if (!f) return;
    if (key === 'openForward') openExternalUrl(forwardShareUrl(f));
    if (key === 'copyForward' && !(await copyText(forwardShareUrl(f)))) throw refused(t('复制失败'));
    if (key === 'dropForward') await dropForward(f.token);
  },
};
