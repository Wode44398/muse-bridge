// 服务器几页的换算与判断：接口字段 → 画面上的数、字、待处理。不取数、不带状态，单测在 serverView.test.js。
import { t, tr } from '../../lib/i18n.js';
import { allLines, needsAttention, newerCheck } from '../../lib/publicLinesView.js';

const MB = 2 ** 20, GB = 2 ** 30;
const trim = (n) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);

/* —— 时刻与时长 —— */

/** 运行了多久：只写最大的两档 */
export function uptimeText(sec) {
  if (!(sec >= 0)) return '';
  const m = Math.floor(sec / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? (h % 24 ? t('{d} 天 {h} 小时', { d, h: h % 24 }) : t('{n} 天', { n: d })) : h ? (m % 60 ? t('{h} 小时 {m} 分钟', { h, m: m % 60 }) : t('{n} 小时', { n: h })) : m ? t('{n} 分钟', { n: m }) : t('不到 1 分钟');
}
/** 一轮进行了多久：2:16、1:02:09 */
export function clockText(sec) {
  const s = Math.max(0, Math.floor(sec)), p = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}
/** 时刻：今天 05:30、昨天 20:26、12-18 09:10，跨年写全。day：只写到哪一天 @param {number} ms @param {{ day?: boolean, now?: number }} [o] */
export function whenText(ms, { day = false, now = Date.now() } = {}) {
  if (!ms) return '';
  const d = new Date(ms), n = new Date(now), p = (x) => String(x).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`, date = `${d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + '-'}${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const ago = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400_000);
  if (day) return date;
  return ago === 0 ? t('今天 {time}', { time }) : ago === 1 ? t('昨天 {time}', { time }) : `${date} ${time}`;
}

const DAY = 86400_000, WEEK = () => [t('周日'), t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六')];
/** 额度几时重置：一天以内写钟点，一周以内写星期几，再远写日期 @param {number} ms @param {number} [now] */
export function resetNote(ms, now = Date.now()) {
  const left = ms - now, d = new Date(ms), p = (/** @type {number} */ n) => String(n).padStart(2, '0'), time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (!(left > 0)) return '';
  if (left < 3600_000) return t('{n} 分钟后重置', { n: Math.max(1, Math.round(left / 60_000)) });
  return left < DAY ? t('{time} 重置', { time }) : left < 7 * DAY ? t('{day} {time} 重置', { day: WEEK()[d.getDay()], time }) : t('{time} 重置', { time: whenText(ms, { day: true, now }) });
}

/* —— 三孔：内存、处理器、存储 —— */

/** 用了多少、一共多少写成同一个单位，由后者定。不清楚的回 null @param {number | null} used @param {number | null} cap 字节 */
export function pair(used, cap) {
  const ref = cap || used || 0, mb = ref < GB, by = mb ? MB : GB, show = (n) => (mb ? Math.round(n / by) : trim(n / by));
  return { used: used == null ? null : show(used), cap: cap ? show(cap) : null, unit: mb ? 'MB' : 'GB' };
}
const foot = (p) => (p.cap == null ? (p.used == null ? '' : `${p.used} ${p.unit}`) : `${p.used == null ? '' : p.used + ' / '}${p.cap} ${p.unit}`);
const share = (used, cap) => (used == null || !cap ? null : Math.min(1, Math.max(0, used / cap)));
const bytes = (used, cap) => ({ u: share(used, cap), cap, text: foot(pair(used, cap)) });
/** 核数：0.05 起步，占用写到一位小数 */
function cores(used, cap) {
  const n = used == null ? null : trim(used);
  return { u: share(used, cap), cap, text: cap ? `${n == null ? '' : n + ' / '}${t('{n} 核', { n: trim(cap) })}` : n == null ? '' : t('{n} 核', { n }) };
}
/**
 * 整机的三孔。读不到的那一样 u 是 null（月亮撤掉），不写 0；连一共多少都没有的整孔不给
 * @param {any} s GET /api/admin/service
 */
export function machineParts(s) {
  if (!s) return [];
  const cpu = typeof s.cpuPercent === 'number' ? (s.cpuPercent / 100) * s.cpus : null;
  return [
    s.memTotal ? { id: 'mem', ...bytes(s.memFree == null ? null : s.memTotal - s.memFree, s.memTotal) } : null,
    s.cpus ? { id: 'cpu', ...cores(cpu, s.cpus) } : null,
    s.disk?.total ? { id: 'sto', ...bytes(s.disk.total - s.disk.free, s.disk.total) } : null,
  ].filter(Boolean);
}
/** 平台托管的实例：三孔换成平台分给的配额。没设上限的 cap 是 0（画成没有石缝的细弧） @param {any} f GET /api/fleet/status */
export function quotaParts(f) {
  const q = f?.quota, u = f?.usage;
  if (!q) return [];
  const stale = f.stale, use = (v) => (stale || v == null ? null : v);
  return [
    q.memoryMiB ? { id: 'mem', ...bytes(use(u?.memoryBytes), q.memoryMiB * MB) } : null,
    q.cpu ? { id: 'cpu', ...cores(use(u?.cpuPercent) == null ? null : u.cpuPercent / 100, q.cpu) } : null,
    q.storageMiB == null ? null : { id: 'sto', ...bytes(use(u?.storageBytes), q.storageMiB * MB) },
  ].filter(Boolean);
}

/* —— 谁在跑 —— */

const HOUSES = { codex: 'codex', agy: 'agy', dimensio: 'dimensio' };
/** 生成台账的键 → 哪一家、谁的：'codex:u:river-ab12' → codex、river-ab12；管理员自己的 owner 是 'admin' @param {string} key */
export function splitKey(key) {
  const s = String(key || ''), i = s.indexOf(':'), head = s.slice(0, i), house = Object.hasOwn(HOUSES, head) ? head : 'claude';
  return { agent: house, owner: (house === 'claude' ? s : s.slice(i + 1)).replace(/^u:/, '') || 'admin' };
}

/* —— 装在哪、怎么重启 —— */

const OS = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
/** 部署方式：Windows · 此电脑、Linux、Docker。here：就在眼前这台上 @param {any} s @param {boolean} here */
export function placeText(s, here) {
  if (!s) return '';
  const os = s.supervisor === 'docker' || s.deploy?.profile === 'docker' ? 'Docker' : OS[s.platform] || s.platform || '';
  return [os, here ? t('此电脑') : ''].filter(Boolean).join(' · ');
}
/** 由谁托管。中文名前后不留空格、英文工具名两侧留空格，所以分开写（同 lib/serverAdmin.svelte.js，那一份在组件里用，单测引不了） */
export const supervisedBy = (s) => (s === 'desktop' ? t('由桌面客户端托管') : s === 'windows' ? t('由 Windows 启动器托管') : t('由 {name} 托管', { name: s === 'docker' ? 'Docker' : s }));
/** 用哪种手段重启，次序同 restart.svelte.js：服务器自己（有守护进程）→ admin.ps1 → 桌面客户端 → 没有 @returns {'service' | 'script' | 'client' | ''} */
export const restartWay = (s, ping, client) => (s?.supervisor ? 'service' : ping?.scriptAvailable ? 'script' : client ? 'client' : '');
/** 「服务器」那一行的第二行：等着重启的写还要等多久（剩几轮写在旁边的按钮上），没有手段的写怎么办，其余写由谁托管 */
export function runNote(s, way) {
  const r = s?.restart;
  if (r?.pending) return r.reason === 'update' ? t('重启时将更新服务器，最长等待 30 分钟') : t('最长等待 30 分钟');
  if (!way) return t('请在服务器本机上重新启动');
  return s?.supervisor ? supervisedBy(s.supervisor) : '';
}
/**
 * 开机自动启动：{ value, note, by }。by 有值就是由别处管、在这里改不了；value 是 undefined 表示没读到。都没有的回 null，这一行不出
 * @param {any} admin overview.service（admin.ps1 status） @param {any} ping @param {any} s
 */
export function autostartOf(admin, ping, s) {
  if (ping?.scriptAvailable && !admin?.unavailable) {
    if (!admin || admin.error || !admin.autostart) return { value: undefined, failed: !!admin?.error };
    const a = admin.autostart, on = !!(a.server && a.tunnel);
    return { value: on, note: !on && (a.server || a.tunnel) ? (a.server ? t('隧道未包含在内') : t('服务器未包含在内')) : '', by: ping.remote ? t('需在服务器本机上更改') : '' };
  }
  if (!s?.supervisor) return null;
  return { value: null, by: s.supervisor === 'desktop' ? t('随桌面客户端启动') : t('由系统服务管理') };
}
/** 完整日志在哪：只写这种部署方式的那一条，不清楚的不写 */
export function logPlace(s) {
  if (s?.supervisor === 'docker') return 'docker compose logs';
  if (s?.supervisor === 'systemd') return 'journalctl -u bridge';
  if (s?.supervisor === 'pm2') return 'pm2 logs';
  return '';
}

/* —— 安卓安装包从哪来 —— */

/** 次序同服务器发包时的：本机 → 镜像 → 公开发布页 @param {any} a service.apk */
export function apkText(a) {
  if (!a) return null;
  if (a.local) return { v: a.local.code, from: a.local.source === 'cache' ? t('发布页缓存') : t('本机构建'), why: '' };
  if (a.mirror?.usable) return { v: a.mirror.latest?.code, from: t('OSS 镜像'), why: '' };
  if (a.release?.usable) return { v: a.release.latest?.name || a.release.code, from: t('公开发布页'), why: '' };
  const why = !a.mirror?.configured ? '' : a.mirror.latest ? t('镜像中的安装包版本高于服务器，暂不分发') : t('获取镜像清单失败');
  return { v: '', from: '', why: why || tr(a.release?.error || a.release?.prefetchError || '') };
}

/* —— 待处理 —— */

const CERT_DAYS = 14;   // 和服务器检查线路时提醒的天数一致（public-lines/check.mjs）
/** 哪几条线路断了、证书快到期、配置要改 */
function lineTodo(state, checks) {
  const out = [];
  for (const l of allLines(state)) {
    const name = l.host || String(l.origin || '').replace(/^https?:\/\//, ''), c = newerCheck(l.check, checks?.[l.origin]), left = l.cert?.daysLeft, id = 'line:' + l.origin;
    if (l.enabled !== false && l.state === 'down') out.push({ id, tone: 'err', text: t('{name} 无法访问', { name }) });
    else if (l.enabled !== false && typeof left === 'number' && left < CERT_DAYS) out.push({ id, tone: left < 0 ? 'err' : 'warn', text: left < 0 ? t('{name} 证书已到期', { name }) : left ? t('{name} 证书 {n} 天后到期', { name, n: left }) : t('{name} 证书今天到期', { name }) });
    // 证书快到期的提醒上面按天数写过了
    else if (needsAttention(l, c && { ...c, warnings: (c.warnings || []).filter((w) => w.code !== 'cert-expiring') })) out.push({ id, tone: 'warn', text: t('{name} 的配置需要检查', { name }) });
  }
  return out;
}
/** 手动指定或关掉代理时 verified 恒为假，不能算不通 @param {any} n GET /api/net */
export const netDown = (n) => !!n && n.mode === 'auto' && !!n.checkedAt && !n.verified;

/**
 * 概况上的「待处理」，不含待重启的那一条（它的动作当场做，单独画）。读不到的那几样不列，也不当成没事：读得怎么样由页顶说。
 * @param {{ overview?: any, lines?: any, checks?: any, access?: any, update?: any, net?: any, controlled?: string[] }} o
 * @returns {{ id: string, text: string, tone: 'warn' | 'err', go?: import('../manifest/types').Loc }[]}
 */
export function todoOf({ overview, lines, checks, access, update, net, controlled = [] }) {
  const out = [], own = (x) => !controlled.includes(x);
  const admin = overview?.service, pub = overview?.publicAccess;
  if (admin?.error) out.push({ id: 'status', tone: 'warn', text: t('无法读取服务器进程的状态') });
  const bad = own('network') ? lineTodo(lines, checks) : [];
  for (const x of bad) out.push({ ...x, go: { page: 'server/network' } });
  // 同一条公网线路断了，上面已经写着地址，这里不再说一遍
  if (pub && pub.available !== false && pub.status === 'error' && !bad.some((x) => x.tone === 'err')) out.push({ id: 'public', tone: 'err', text: t('公网访问异常'), ...(own('network') && !pub.managedBy?.locked ? { go: { page: 'server/network' } } : {}) });
  if (netDown(net)) out.push({ id: 'net', tone: 'err', text: t('服务器无法访问外部网络'), ...(own('network') ? { go: { page: 'server/network' } } : {}) });
  const trust = access?.trustPending?.length || 0;
  if (trust && own('members')) out.push({ id: 'trust', tone: 'warn', text: t('{n} 个账号的完全信任待确认', { n: trust }), go: { page: 'server/members' } });
  if (update?.newer && own('update')) out.push({ id: 'update', tone: 'warn', text: t('服务器可更新至 {v}', { v: update.latest }), go: { page: 'server/dist' } });
  const agy = overview?.agy;
  if (agy && !agy.running && agy.stoppedAfterCrashes) out.push({ id: 'agy', tone: 'err', text: t('Antigravity 多次异常退出，已停止'), go: { page: 'server/activity' } });
  const rank = { err: 0, warn: 1 };
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

/* —— 崩溃 —— */

/** 一行里最多写得下三行字，手机上没有别的办法看到被裁掉的：各截一段，三样都留得住 */
const cut = (x, n) => { const s = String(x || '').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
/** @param {any[]} list feedback.diagnose 的 crashes @returns {import('../manifest/types').Item[]} */
export const crashItems = (list) => (list || []).map((c, i) => ({
  id: String(Date.parse(c.at) || i), title: whenText(Date.parse(c.at)) || t('时间未知'),
  tone: 'bad', sub: [cut(tr(c.event || '') || c.trigger || t('异常退出'), 48), cut(c.message, 64), cut(c.stack?.[0], 48)].filter(Boolean).join(' · '),
}));
