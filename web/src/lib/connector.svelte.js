// bridge 连接器的数据面（服务端 src/connector/routes.mjs）：设置 › Agent 接入 › 连接器（桌面 ConnectorSection 与手机
// DevicePages 共用这一份状态），以及全局批准卡片（components/connector/ConnectorAsk.svelte）要处理的待办。
//   状态：GET /api/connector；改设置 POST /api/connector/settings；吊销 POST /api/connector/revoke；调用记录 GET /api/connector/audit
//   待办：GET /api/connector/pending；处理 POST /api/connector/decide
//   手动登记的客户端：登记 POST /api/connector/clients；删除 POST /api/connector/clients/delete
// 服务端在总线发 { type:'connector.grants' }（设置 / 授权变了，有面板开着就重拉）与 { type:'connector.pending' }（待办变了）。
// 接口 404 = 服务器没有这个插件（或是老服务端）：一律安静地当成「没有」，不报错。
import { api } from './api.js';
import { busOn } from './bus.js';
import { t, tc, locale } from './i18n.js';
import { relTime } from './format.js';
import { fmtKeyDay } from './agentKeys.svelte.js';

export const connector = $state({
  loaded: false,
  loading: false,
  missing: false,       // 服务器没有连接器接口
  err: '',
  url: '',
  settings: {},         // 主机：{ enabled, allowFull, confirm, windowMin, defaultDevice }；成员：{ enabled, confirm, windowMin }
  choices: { confirm: ['bridge', 'client', 'none'], windowMin: [0, 10, 30, 120] },
  canManage: false,
  devices: [],          // 主机才有：[{ id, name, online, sameMachine }]
  grants: [],           // [{ id, owner, clientId, clientName, clientHost, redirectHost, scope, via, createdAt, lastUsedAt, device, windows }]
  clients: [],          // 手动登记的：[{ id, name, owner, redirectUris, hasSecret, createdAt, lastUsedAt, grants }]
  fresh: null,          // 刚登记的那个：{ id, name, secret? }（密钥只此一次）
  busy: '',             // 'set:<键>' | 'revoke:<id>' | 'client' | 'client-del:<id>'
});

export const audit = $state({
  open: false,
  loading: false,
  loaded: false,
  err: '',
  grant: '',            // 只看这一条授权的记录；空 = 全部
  calls: [],            // [{ at, owner, grant, client, tool, summary, result, ms, approved? }]，新的在前
});

export const pending = $state({
  list: [],             // 服务端给的待办（最早的在前），见 ConnectorAsk
  busy: '',             // 正在处理的那条 id
});

const is404 = (e) => e && e.status === 404;
export const errText = (e) => {
  const b = e && e.body;
  if (b && typeof b === 'object' && b.error) return String(b.error);
  if (typeof b === 'string' && b) return b;
  return String((e && e.message) || e || '');
};

export async function loadConnector() {
  if (connector.loading) return;
  connector.loading = true;
  try {
    const r = await api.get('/api/connector');
    connector.url = r?.url || '';
    connector.settings = r?.settings && typeof r.settings === 'object' ? r.settings : {};
    if (r?.choices) connector.choices = r.choices;
    connector.canManage = !!r?.canManage;
    connector.devices = Array.isArray(r?.devices) ? r.devices : [];
    connector.grants = Array.isArray(r?.grants) ? r.grants : [];
    connector.clients = Array.isArray(r?.clients) ? r.clients : [];
    connector.missing = false;
    connector.err = '';
    connector.loaded = true;
  } catch (e) {
    if (is404(e)) { connector.missing = true; connector.loaded = true; connector.err = ''; }
    else connector.err = errText(e);
  } finally { connector.loading = false; }
}

// 每个键最近一次改动的序号：保存期间控件不禁用（禁用会让整页控件一齐变暗再亮回来，切一下闪一下），
// 所以可能有几次保存同时在路上；先回来的那次不能把后改的键盖回旧值，失败回滚也只回滚自己还管着的键。
let setSeq = 0;
const keySeq = {};

/** 改设置（只有主机）：先改本地让控件跟手，服务端拒了就回滚并把原因放进 connector.err。 */
export async function setConnectorSettings(patch) {
  const my = ++setSeq, keys = Object.keys(patch), prev = {};
  for (const k of keys) { prev[k] = connector.settings[k]; keySeq[k] = my; }
  connector.settings = { ...connector.settings, ...patch };
  connector.busy = 'set:' + keys.join(',');
  connector.err = '';
  const newer = () => Object.keys(keySeq).filter((k) => keySeq[k] !== my);
  try {
    const r = await api.post('/api/connector/settings', patch);
    if (r?.settings) {
      const next = { ...r.settings };
      for (const k of newer()) next[k] = connector.settings[k];
      connector.settings = next;
    }
    return true;
  } catch (e) {
    const back = {};
    for (const k of keys) if (keySeq[k] === my) back[k] = prev[k];
    connector.settings = { ...connector.settings, ...back };
    connector.err = errText(e);
    return false;
  } finally {
    for (const k of keys) if (keySeq[k] === my) delete keySeq[k];
    if (my === setSeq) connector.busy = '';
  }
}

export async function revokeConnectorGrant(id) {
  connector.busy = 'revoke:' + id; connector.err = '';
  try {
    await api.post('/api/connector/revoke', { id });
    connector.grants = connector.grants.filter((g) => g.id !== id);
    if (audit.grant === id) audit.grant = '';
    loadConnector();
    return true;
  } catch (e) { connector.err = errText(e); return false; }
  finally { connector.busy = ''; }
}

/** 手动登记一个客户端（给要求手填客户端编号的，如 Muse）。成功后 connector.fresh 里是编号（与密钥）。 */
export async function createConnectorClient({ name, redirectUri = '', secret = false }) {
  connector.busy = 'client'; connector.err = '';
  try {
    const r = await api.post('/api/connector/clients', { name: String(name || '').trim(), redirectUri: String(redirectUri || '').trim(), secret: !!secret });
    connector.fresh = { id: r.client.id, name: r.client.name, secret: r.secret || '' };
    loadConnector();
    return true;
  } catch (e) { connector.err = errText(e); return false; }
  finally { connector.busy = ''; }
}
export function dismissFreshClient() { connector.fresh = null; }

export async function deleteConnectorClient(id) {
  connector.busy = 'client-del:' + id; connector.err = '';
  try {
    await api.post('/api/connector/clients/delete', { id });
    connector.clients = connector.clients.filter((c) => c.id !== id);
    if (connector.fresh?.id === id) connector.fresh = null;
    loadConnector();
    return true;
  } catch (e) { connector.err = errText(e); return false; }
  finally { connector.busy = ''; }
}

// 调用记录：点了「查看调用记录」才拉（limit 100）；grant 不传 = 沿用当前筛选
let auditSeq = 0;
export async function loadAudit(grant = audit.grant) {
  audit.open = true;
  audit.grant = grant || '';
  audit.loading = true;
  const seq = ++auditSeq;
  try {
    const q = '/api/connector/audit?limit=100' + (audit.grant ? '&grant=' + encodeURIComponent(audit.grant) : '');
    const r = await api.get(q);
    if (seq !== auditSeq) return;
    audit.calls = Array.isArray(r?.calls) ? r.calls : [];
    audit.err = '';
    audit.loaded = true;
  } catch (e) {
    if (seq !== auditSeq) return;
    if (is404(e)) { audit.calls = []; audit.err = ''; audit.loaded = true; }
    else audit.err = errText(e);
  } finally { if (seq === auditSeq) audit.loading = false; }
}
export function closeAudit() { audit.open = false; audit.grant = ''; audit.calls = []; audit.loaded = false; audit.err = ''; }

// 设置面板开着期间调用：先拉一次，返回的函数在面板关掉时调
let watchers = 0;
export function watchConnector() {
  watchers += 1;
  loadConnector();
  return () => { watchers = Math.max(0, watchers - 1); if (!watchers) closeAudit(); };
}

// —— 待办（批准卡片）——
// 服务器与这台设备的时钟差：服务端只回没过期的（serverNow < expiresAt），而且都已创建（createdAt ≤ serverNow），
// 每次拉取把差值夹进这两条约束里。手机时钟快一两分钟时，不夹的话工具请求（约 2 分钟）一到就被当成过期藏掉。
let clockOff = 0;
export const serverNow = () => Date.now() + clockOff;
function fitClock(list) {
  const n = Date.now();
  for (const it of list) {
    if (it.createdAt) clockOff = Math.max(clockOff, it.createdAt - n);
    if (it.expiresAt) clockOff = Math.min(clockOff, it.expiresAt - n - 500);
  }
}

let pendLoading = false, pendAgain = false, pendOff = false;
export async function loadPending() {
  if (pendOff) return;
  if (pendLoading) { pendAgain = true; return; }
  pendLoading = true;
  try {
    const r = await api.get('/api/connector/pending');
    const list = Array.isArray(r?.pending) ? r.pending.filter((x) => x && x.id && (x.kind === 'login' || x.kind === 'tool')) : [];
    fitClock(list);
    pending.list = list;
  } catch (e) {
    // 服务器没有这个接口：当成没有待办，之后也不再问
    if (is404(e)) { pending.list = []; pendOff = true; }
  } finally {
    pendLoading = false;
    if (pendAgain) { pendAgain = false; loadPending(); }
  }
}

/** 本地先摘掉一条（处理完、过期了）。 */
export function dropPending(id) { pending.list = pending.list.filter((x) => x.id !== id); }

/**
 * 处理一条。返回 { ok } 或 { ok:false, error, gone }：gone = 这条已不在服务端（过期、处理过、数字错太多次作废），已从本地摘掉。
 * opts：login 带 code（6 位数字）、full；tool 带 window。
 */
export async function decidePending(id, allow, opts = {}) {
  pending.busy = id;
  try {
    await api.post('/api/connector/decide', { id, allow: !!allow, ...opts });
    dropPending(id);
    loadPending();
    return { ok: true };
  } catch (e) {
    const error = errText(e);
    let gone = e?.status === 404 || e?.status === 409;
    if (!gone) {
      await loadPending();
      gone = !pending.list.some((x) => x.id === id);
    }
    if (gone) { dropPending(id); loadPending(); }
    return { ok: false, error, gone };
  } finally { pending.busy = ''; }
}

// 批准卡片挂着期间调用（登录了、插件开着）：拉一次；总线 connector.pending / 重连、页面回到前台时重拉；
// 有待办时每 20 秒兜底拉一次（只在页面可见时）。返回的函数在卡片卸载 / 退出登录时调。
let pendWatchers = 0;
let stopPend = null;
export function watchPending() {
  pendWatchers += 1;
  if (pendWatchers === 1) {
    pendOff = false;
    const offBus = busOn((ev) => { if (ev && (ev.type === 'connector.pending' || ev.type === 'hello')) loadPending(); });
    const onVis = () => { if (document.visibilityState === 'visible') loadPending(); };
    document.addEventListener('visibilitychange', onVis);
    const timer = setInterval(() => { if (pending.list.length && document.visibilityState === 'visible') loadPending(); }, 20000);
    stopPend = () => { offBus(); document.removeEventListener('visibilitychange', onVis); clearInterval(timer); };
    loadPending();
  }
  return () => {
    pendWatchers = Math.max(0, pendWatchers - 1);
    if (pendWatchers) return;
    stopPend?.(); stopPend = null;
    pending.list = []; pending.busy = '';
  };
}

busOn((ev) => {
  if (!ev || ev.type !== 'connector.grants' || !watchers) return;
  loadConnector();
  if (audit.open) loadAudit();
});

// —— 两套设置外壳共用的显示文字 ——
const fmt = (ms, o) => { try { return new Intl.DateTimeFormat(locale(), o).format(new Date(ms)); } catch { return new Date(ms).toISOString().slice(0, 16).replace('T', ' '); } };
export const fmtClock = (ms) => fmt(ms, { hour: '2-digit', minute: '2-digit', hour12: false });
/** 调用记录的时间：今天只写时刻，别的日子带上日期 */
export function fmtWhen(ms) {
  if (!ms) return '';
  const d = new Date(ms), n = new Date();
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return today ? fmtClock(ms) : fmt(ms, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

export const grantTitle = (g) => g.clientHost || g.clientName || g.clientId || '—';
/** 授权档：关了「允许完全访问」时，主机看到的完全访问授权注明现在按 bridge 操作算 */
export function scopeLabel(g) {
  if (g.scope !== 'full') return t('Bridge 操作');
  if (connector.canManage && connector.settings.allowFull === false) return t('完全访问（当前仅限 Bridge 操作）');
  return t('完全访问');
}
/** 主机看别人的授权时注明是哪个账号的 */
export const ownerLabel = (g) => (connector.canManage && g.owner && g.owner !== 'admin' ? t('成员 · {id}', { id: String(g.owner).replace(/^u:/, '') }) : '');
/** 授权行的副标题：档位 · 最近使用 · （主机看别人的）账号 */
export const grantMeta = (g) => [
  scopeLabel(g),
  g.lastUsedAt ? t('最近使用 {when}', { when: relTime(g.lastUsedAt) }) : t('从未使用'),
  ownerLabel(g),
].filter(Boolean).join(' · ');
/** 手动登记客户端的副标题：跳回地址（还没固定的写明）· 密钥 · 授权数 */
export function clientMeta(c) {
  const host = (() => { const u = c.redirectUris?.[0]; if (!u) return ''; try { const x = new URL(u); return x.host || x.protocol; } catch { return u; } })();
  return [
    host ? t('返回至 {host}', { host }) : t('首次授权时固定返回地址'),
    c.hasSecret ? t('含密钥') : '',
    c.grants ? t('{n} 条授权', { n: c.grants }) : t('暂无授权'),
    ownerLabel(c),
  ].filter(Boolean).join(' · ');
}
export const windowLabel = (w) => t('{key} 免确认至 {time}', { key: w.key, time: fmtClock(w.until) });

export const RESULT_LABEL = () => ({ ok: t('完成'), error: t('失败'), denied: t('已拒绝'), expired: t('超时'), cancelled: t('已取消') });
export const confirmChoices = () => [
  { value: 'bridge', label: t('在 Bridge 中批准') },
  { value: 'client', label: t('仅在客户端确认') },
  { value: 'none', label: tc('connector', '完全放行') },
];
export const windowChoices = () => (connector.choices.windowMin || [0, 10, 30, 120]).map((n) => ({ value: n, label: n ? t('{n} 分钟', { n }) : t('不提供') }));
/** 默认设备的选项：不指定 + 主机的设备；设置里存着的那台已不在列表里时补一项，免得控件显示成别的 */
export function deviceChoices() {
  const out = [{ value: '', label: t('不指定') }];
  for (const d of connector.devices) {
    const bits = [d.online ? t('在线') : t('离线')];
    if (d.sameMachine) bits.push(t('与服务器同机'));
    out.push({ value: d.id, label: `${d.name || d.id} · ${bits.join(' · ')}`, name: d.name || d.id, online: !!d.online });
  }
  const cur = connector.settings.defaultDevice;
  if (cur && !out.some((o) => o.value === cur)) out.push({ value: cur, label: t('已移除的设备') });
  return out;
}
