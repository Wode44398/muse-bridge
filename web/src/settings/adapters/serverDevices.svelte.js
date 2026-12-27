// 适配层 · 全部成员设备：每个账号登记的电脑、一台设备上能做的事、设备记录。某台设备的页以设备编号为 arg。
import { api } from '../../lib/api.js';
import { fmtAgo, loadUsers, sa } from '../../lib/serverAdmin.svelte.js';
import { me } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { behind, canSee, deviceItems, osName, ownerName, presence, tierName } from '../state/deviceView.js';
import { devices } from '../state/server.svelte.js';
import { reasonOf } from '../state/reason.js';
import { createSource, poll, readAll, worst } from '../state/source.svelte.js';
import { whenText } from '../state/serverView.js';
import { ready, refused } from './cell.js';

const all = () => devices.value?.devices || [], release = () => devices.value?.release || null;
const of = (at) => all().find((d) => d.id === at?.arg);
export const deviceName = (id) => all().find((d) => d.id === id)?.name || id || '';
export const owner = (key) => ownerName(key, sa.users);

let showRevoked = $state(false);
/** 当场查来的：系统信息、一张截屏。是成员电脑上的画面，离开设备页就扔掉，不留到下次打开 */
let probed = $state.raw(/** @type {Record<string, { sys?: any, shot?: any }>} */ ({}));
let here = 0;
export const probeOf = (id) => probed[id] || {};
export const closeShot = (id) => { probed = { ...probed, [id]: { ...probed[id], shot: undefined } }; };

/* —— 记录 —— */

export const audit = createSource(() => api.get('/api/devices/audit?limit=200'));
export const pairs = createSource(() => api.get('/api/pair/connect/audit'));
/** 一台设备一份 @type {Map<string, ReturnType<typeof createSource>>} */
const byDevice = new Map();
export function auditOf(id) {
  let s = byDevice.get(id);
  if (!s) byDevice.set(id, (s = createSource(() => api.get('/api/devices/audit?device=' + encodeURIComponent(id) + '&limit=40'))));
  return s;
}

/** 画着记录的那几处要哪几份：刷新、断线恢复时跟着设备一起重读 @type {Set<ReturnType<typeof createSource>>} */
const reading = new Set();
const logsOf = (id) => (id ? [auditOf(id)] : [audit, pairs]);
/** 面板在场时登记，回收尾函数 @param {string} [id] */
export function readLog(id) { const list = logsOf(id); for (const s of list) { reading.add(s); s.read(); } return () => list.forEach((s) => reading.delete(s)); }

const action = (id, name, more = {}) => api.post('/api/devices/action', { id, action: name, ...more });
const when = (v) => { const ms = typeof v === 'number' ? v : Date.parse(v || ''); return ms ? whenText(ms) : ''; };

/** @type {Record<string, (d: any) => any>} */
const DEV = {
  name: (d) => ({ value: d.name || '', state: 'ok', load: devices.load, ...(d.revoked ? { lock: { by: t('设备已吊销') } } : {}) }),
  state: (d) => { const p = presence(d); return ready(p.on, { load: devices.load, text: d.revoked ? t('已吊销') : d.online ? t('在线') : d.lastOfflineAt || d.lastOnlineAt ? t('离线 · {time}', { time: p.text }) : t('从未连接'), tone: d.revoked ? 'bad' : d.online ? 'ok' : 'off' }); },
  since: (d) => ready(d.online ? [d.since ? t('{ago}接入', { ago: fmtAgo(typeof d.since === 'number' ? d.since : Date.parse(d.since)) }) : '', d.inflight ? t('{n} 个操作进行中', { n: d.inflight }) : ''].filter(Boolean).join(' · ') : d.revoked ? '' : t('桌面客户端未运行，或其操作权限已设为「关闭」')),
  owner: (d) => ready(owner(d.owner)),
  os: (d) => (osName(d) ? ready([osName(d), d.client?.user].filter(Boolean).join(' · ')) : null),
  host: (d) => (d.hostname ? ready(d.hostname) : null),
  version: (d) => ready(d.client?.version || 'none', { text: d.client?.version || t('未上报') }),
  versionNote: (d) => ready(!d.revoked && behind(d, release()) ? t('可更新至 {v}', { v: release().version }) + (d.client?.update ? '' : ' · ' + t('客户端版本过低，不支持远程更新')) : ''),
  tier: (d) => (!d.revoked && tierName(d.client?.tier) ? ready(d.client.tier, { text: tierName(d.client.tier), lock: { by: t('仅可在该设备上更改') } }) : null),
  created: (d) => (when(d.createdAt) ? ready(when(d.createdAt)) : null),
  seen: (d) => ready(when(d.lastSeenAt) || t('从未')),
  op: (d) => (d.lastOp ? ready(`${d.lastOp} · ${when(d.lastOpAt)}`) : null),
  capCount: (d) => (d.client?.caps?.length ? ready(d.client.caps.length, { text: t('{n} 项', { n: d.client.caps.length }) }) : null),
  caps: (d) => (d.client?.caps?.length ? ready(d.client.caps.join(' · ')) : null),
  live: (d) => ready(!d.revoked),
  online: (d) => ready(!d.revoked && !!d.online),
  revoked: (d) => ready(!!d.revoked),
  canSee: (d) => ready(!d.revoked && canSee(d)),
  canUpdate: (d) => ready(!d.revoked && !!d.online && !!d.client?.update && behind(d, release())),
  hasSys: (d) => ready(!!probeOf(d.id).sys),
  hasShot: (d) => ready(!!probeOf(d.id).shot),
};
const active = () => all().filter((d) => !d.revoked);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'serverDevices', local: (key) => key === 'showRevoked',
  load: (force) => (me.kind === 'admin' ? readAll([devices, ...reading], force) : Promise.resolve(true)),
  open() {
    if (me.features?.multiUser) loadUsers();
    here++;
    // 设备上下线只推给设备的主人，看所有人的只能轮询
    const stop = poll(() => devices.read(true), () => 5000);
    return () => { stop(); if (!--here) probed = {}; };
  },
  cell(key, at) {
    if (key.startsWith('d.')) {
      const d = of(at), f = DEV[key.slice(2)];
      if (!f) return undefined;
      return d ? f(d) : devices.value === undefined ? { value: undefined, state: 'ok', load: devices.load } : null;
    }
    if (key === 'log') { const list = logsOf(at?.arg); return { value: list[0].value === undefined ? undefined : (list[0].value?.entries || []).length, state: 'ok', load: worst(list) }; }
    if (key === 'list') return devices.cell(() => all().length);
    if (key === 'summary') return devices.cell(() => all().length, () => { const n = active().filter((d) => d.online).length; return { text: t('{n} 台在线', { n }) }; });
    if (key === 'gone') return devices.cell(() => all().length - active().length, (n) => ({ text: n ? t('{n} 台已吊销', { n }) : '' }));
    if (key === 'off') return devices.cell((v) => v.enabled === false);
    if (key === 'offText') return ready('off', { text: t('已关闭'), tone: 'warn' });
    if (key === 'anyRevoked') return devices.cell(() => all().some((d) => d.revoked));
    if (key === 'showRevoked') return ready(showRevoked);
    if (key === 'release') return devices.cell((v) => v.release?.version || 'none', (_, v) => ({ text: v.release ? v.release.version : t('未发布') }));
    if (key === 'name') { const d = of(at); return d ? ready(d.name || d.hostname) : ready(''); }
    if (key === 'exists') return devices.value === undefined ? { value: undefined, state: 'ok', load: devices.load } : ready(!!of(at));
    return undefined;
  },
  items: (key) => (key === 'list' ? deviceItems(all(), { users: sa.users, release: release(), revoked: showRevoked }) : []),
  async send(key, next, at) {
    if (key === 'showRevoked') { showRevoked = !!next; return {}; }
    if (key === 'd.name') { const name = String(next || '').trim(); if (!name) throw refused(t('名称不能为空')); return action(at?.arg, 'rename', { name }); }
    throw new Error(key);
  },
  apply(key, next, _reply, at) { const v = devices.value; if (key === 'd.name' && v) devices.put({ ...v, devices: v.devices.map((d) => (d.id === at?.arg ? { ...d, name: String(next).trim() } : d)) }); },
  reread: () => devices.read(true),
  same: (key, now, next) => (key === 'd.name' ? now === String(next || '').trim() : now === next),
  ask(key, _next, at) {
    const d = of(at), name = d?.name || '';
    // 装着服务器的那台会等所有对话结束再装；它用着临时地址时客户端直接拒绝（地址一变远程就连不回来）
    if (key === 'update') return { title: t('远程更新「{name}」？', { name }), body: t('客户端将下载 v{version} 并静默安装，完成后自动重新上线，控制通道将断开约 1–2 分钟。如果该电脑托管服务器，将在所有对话完成后再安装；使用临时地址时不支持远程更新。', { version: release()?.version }), yes: t('开始更新') };
    if (key === 'revoke') return { title: t('吊销「{name}」？', { name }), body: t('其设备令牌将立即失效，设备通道随即断开。如需重新连接，只能在该电脑的桌面客户端上重新登录。'), yes: t('吊销'), danger: true };
    if (key === 'delete') return { title: t('删除「{name}」的记录？', { name }), body: t('仅从设备列表中删除此条已吊销的记录及其端口转发，审计日志将保留。'), yes: t('删除'), danger: true };
    if (key === 'rotate') return { title: t('轮换主机密钥？'), body: t('生成新的 remotePcSecret，旧密钥立即失效。设备使用各自的设备令牌，不受影响；同机工具 rc.mjs 下次调用时自动读取新密钥，Codex 与 dimensio 需重启后生效。'), yes: t('轮换') };
    return null;
  },
  explain: (e) => reasonOf(e),
  async act(key, at) {
    const id = at?.arg || '', name = of(at)?.name || '';
    if (key === 'kick') { await action(id, 'kick'); setTimeout(() => devices.read(true), 1200); return { toast: t('已断开，客户端将自动重新连接') }; }
    if (key === 'revoke') { await action(id, 'revoke'); await devices.read(true); return { toast: t('已吊销 {name}', { name }) }; }
    if (key === 'delete') { await action(id, 'delete'); await devices.read(true); return { toast: t('已删除') }; }
    if (key === 'rotate') { await api.post('/api/devices/rotate-host-secret', {}); return { toast: t('已轮换') }; }
    if (key === 'sysinfo' || key === 'screenshot' || key === 'update') {
      let r;
      try { r = (await api.post('/api/devices/probe', { id, what: key })).result || {}; } finally { auditOf(id).read(true); }
      if (key !== 'update' && !here) return;   // 等的时候已经离开了
      if (key === 'sysinfo') probed = { ...probed, [id]: { ...probed[id], sys: r } };
      if (key === 'screenshot') probed = { ...probed, [id]: { ...probed[id], shot: r } };
      if (key !== 'update') return;
      if (r.status === 'refused') throw refused(tr(r.reason || '') || t('设备拒绝了更新'));
      return { toast: r.status === 'latest' ? t('已是最新（v{v}）', { v: r.current })
        : r.status !== 'downloading' ? tr(r.reason || r.status || '')
        : r.idle ? t('已发送更新：v{from} 升级至 v{to}。下载后将等待所有对话完成再安装，服务器随后自动恢复。', { from: r.current, to: r.latest }) : t('已发送更新：v{from} 升级至 v{to}。下载完成后客户端将自动重启。', { from: r.current, to: r.latest }) };
    }
  },
};
