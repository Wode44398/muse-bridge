// i18n-ignore-file（开发专用页的假数据，不翻译）
// 陈列页的假数据，从样稿搬来，不进产物。字段名是缩写，含义与平台接口（fleet/API.md）一一对应：内存用 MiB，处理器用核，存储用 GB（1024 进位）。
// st 状态，名字与平台 view.js 的 stateOf() 相同；op 处理中时在做什么（operation）；q 配额（memoryMiB / cpu / storageMiB，存储 0＝没设上限），use 此刻用量（usage）；
// seen 几小时前用过（lastUsedAt），off 停了几小时，log 配额改动（接口还没有，见 README「要补的数据」），bk 备份（backups），kept 旧数据（retained），attn 待处理（overview.attention 里属于它、最要紧的一条）
import { LADDER, stoneFor } from '../bridge.js';
const GB = 1024;
export const METRICS = [
  { id: 'mem', label: '内存' }, { id: 'cpu', label: '处理器' }, { id: 'sto', label: '存储' },
];
export const OPS = { backup: '正在备份', upgrade: '正在更新', restore: '正在恢复', edit: '正在应用配额' };
export const LATEST = '12.7.1', NOW = new Date(2026, 11, 21, 14, 2);
export const AS_OF = 2.37;                                          // 读取失败时，手上最后一份数据是几小时前的（11:40）

// ── 单位 ── 用量和配额写在一起时用同一个单位，由配额定（与平台 view.js 的 pair 同一规则）
const trim = (n) => (n >= 100 ? Math.round(n) : n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100);
export function pair(m, used, quota) {
  if (m === 'cpu') return { used: used === null ? null : Math.round(used * 10) / 10, quota: quota ? trim(quota) : null, unit: '核' };
  const by = m === 'sto' ? 1 : GB, ref = quota || used || 0, mb = m === 'mem' && ref < GB;
  return { used: used === null ? null : mb ? Math.round(used) : used / by >= 20 ? Math.round(used / by) : Math.round((used / by) * 10) / 10, quota: quota ? (mb ? Math.round(quota) : trim(quota / by)) : null, unit: mb ? 'MB' : 'GB' };
}
export const amount = (m, v) => { const p = pair(m, null, v); return { n: p.quota ?? 0, unit: p.unit }; };
export const stoneOf = (m, quotas) => stoneFor(Math.max(0, ...quotas), LADDER[m]);
// 配额的档：小的走小步，凑到整档
const RUNG = { mem: [[GB, 64], [4 * GB, 512], [Infinity, GB]], cpu: [[1, .25], [4, .5], [Infinity, 1]], sto: [[20, 2], [100, 10], [Infinity, 20]] };
export function rung(m, v, d) { const s = RUNG[m].find(([lim]) => (d > 0 ? v < lim : v <= lim))[1]; return +((d > 0 ? Math.floor(v / s + 1e-6) + 1 : Math.ceil(v / s - 1e-6) - 1) * s).toFixed(2); }
export const FLOOR = { mem: 256, cpu: .25, sto: 2 };
// 空闲休眠：0 是关闭，10 分钟到 24 小时，越往上步子越大
export const nap = (v, d) => { const L = [0, 10, 20, 30, 45, 60, 90, 120, 180, 240, 480, 720, 1440], i = L.findIndex((x) => x >= v); return L[Math.min(L.length - 1, Math.max(0, i + d))]; };
export const napText = (v) => (v >= 120 ? { n: v / 60, unit: '小时' } : { n: v, unit: '分钟' });

// ── 整机 ── budget 是平台能分给实例的内存（memoryBudgetMiB）；own 是系统自己占的
export const HOSTS = {
  big: { cores: 20, budget: 24 * GB, ram: 32 * GB, disk: 680, slots: 16, own: { mem: 2600, cpu: .7, sto: 40 }, up: '16 天 3 小时', backups: 21.4, def: { mem: 2 * GB, cpu: 1, sto: 40 }, max: { mem: 10 * GB, cpu: 8, sto: 400 } },
  small: { cores: 2, budget: 1280, ram: 1638, disk: 24, slots: 3, own: { mem: 410, cpu: .1, sto: 6 }, up: '2 天 5 小时', backups: 1.8, def: { mem: 320, cpu: .5, sto: 6 }, max: { mem: 1024, cpu: 2, sto: 20 } },
};
export const totalOf = (h) => ({ mem: h.budget, cpu: h.cores, sto: h.disk - h.own.sto });   // 与 overview.allocation 的 total 同一口径
// 在桥上占多宽：配额；没设上限的存储和已归档的按实际占用
export const weight = (i, m) => (i.st === 'archived' && !i.show ? (m === 'sto' ? i.use.sto : 0) : m === 'sto' && !i.q.sto ? i.use.sto : i.q[m]);

const BK = [{ id: 'b1', at: '12-20 23:10', ago: 14.87, gb: 1.24, ver: '12.6.0' }, { id: 'b2', at: '12-17 10:05', ago: 99.95, gb: 1.21, ver: '12.6.0' }, { id: 'b3', at: '12-11 09:40', ago: 244.4, gb: 1.08, ver: '12.5.3' }];
const T = (o) => ({ login: o.id, ver: '12.6.0', idle: 30, off: 0, pool: null, pids: 256, enforce: false, log: {}, attn: null, exp: '', kept: [], op: '', ...o, bk: o.st === 'invited' ? [] : BK.map((b) => ({ ...b, gb: +(b.gb * Math.max(.1, o.use.sto / 83)).toFixed(2) })) });
const BASE = () => [
  T({ id: 'river', name: '溪流', st: 'running', q: { mem: 6 * GB, cpu: 4, sto: 120 }, use: { mem: 4.3 * GB, cpu: 1.5, sto: 83 }, tabs: ['claude', 'codex', 'studio'], seen: 0, log: { mem: [[16.35, 4 * GB]] }, seed: 390, pool: [46, 200] }),
  T({ id: 'forest', name: '青山', st: 'running', q: { mem: 4 * GB, cpu: 3, sto: 80 }, use: { mem: 3.72 * GB, cpu: 2.1, sto: 31 }, tabs: ['claude', 'codex', 'agy'], seen: .05, exp: '2027-03-31', attn: { sev: 'warning', short: '内存 93%', act: '提高配额', fix: 'raise' } }),
  T({ id: 'stone', name: '石桥', st: 'running', q: { mem: 3 * GB, cpu: 2, sto: 60 }, use: { mem: 1.1 * GB, cpu: .4, sto: 22 }, tabs: ['claude', 'dimensio'], seen: .43, exp: '2027-06-30', ver: LATEST, nap: true }),
  T({ id: 'north', name: '北岸', st: 'asleep', q: { mem: 2 * GB, cpu: 2, sto: 60 }, use: { mem: 0, cpu: 0, sto: 17 }, tabs: ['claude'], seen: 2, ver: LATEST, off: 1.5, nap: true }),
  T({ id: 'egret', name: '白鹭', st: 'error', q: { mem: 2 * GB, cpu: 1, sto: 40 }, use: { mem: 0, cpu: 0, sto: 12 }, tabs: ['claude', 'codex'], seen: 17.6, exp: '2027-01-15', off: 16.8, attn: { sev: 'critical', short: '启动失败', act: '重新启动', fix: 'start' } }),
  T({ id: 'ridge', name: '远山', st: 'expired', q: { mem: GB, cpu: 1, sto: 40 }, use: { mem: 0, cpu: 0, sto: 28 }, tabs: ['claude'], seen: 70, exp: '2026-12-18', off: 68, attn: { sev: 'info', short: '已到期', act: '续期一年', fix: 'renew' } }),
  T({ id: 'dusk', name: '晚风', st: 'suspended', q: { mem: GB, cpu: 1, sto: 30 }, use: { mem: 0, cpu: 0, sto: 9 }, tabs: ['claude', 'studio'], seen: 290, exp: '2027-02-28', off: 290 }),
  T({ id: 'parasol', name: '梧桐', st: 'invited', q: { mem: GB, cpu: 1, sto: 30 }, use: { mem: 0, cpu: 0, sto: 0 }, tabs: ['claude'], seen: null, ver: LATEST, off: 9999 }),
  T({ id: 'ferry', name: '渡口', st: 'archived', q: { mem: GB, cpu: 1, sto: 20 }, use: { mem: 0, cpu: 0, sto: 6 }, tabs: ['claude'], seen: 1180, exp: '2026-11-01', off: 1180 }),
];
// 名单拉长用的一批：登录名 显示名 状态 内存 MiB 核 存储 GB（0＝没设上限） 已用内存占几成 几小时前用过 分页首字母
const MORE = `spruce 云杉 run 1024 1 20 .52 .1 cx|shoal 沙洲 sleep 512 .5 20 0 5 c|wheat 麦田 sleep 1024 1 20 0 9 cs|harbor 海湾 run 1536 1 40 .61 .2 cxa|platform 月台 sleep 512 .5 10 0 26 c|bamboo 竹林 run 1024 1 20 .34 .6 cd|spring 清泉 stop 512 .5 20 0 31 c|starfield 星野 run 2048 1 20 .47 .3 cxs|snow 雪原 busy 512 .5 10 0 44 c|causeway 长堤 start 1024 1 0 0 7 cx|beacon 灯塔 run 512 .5 20 .71 .9 c|ginkgo 银杏 sleep 512 .5 10 0 58 c|reed 芦苇 pending 512 .5 10 0 - c|valley 山谷 sleep 1024 1 20 0 12 cs|evergreen Evergreen_Studio sleep 1536 1 40 0 3.5 cxs|slate 石板 sleep 512 .5 10 0 21 c|night 夜航 run 1024 1 20 .41 .4 cx|maple 枫桥 sleep 1024 1 20 0 15 c|rain 听雨 sleep 512 .5 10 0 77 c|sail 远帆 sleep 1536 1 40 0 6.5 cxa|hill 春山 pending 512 .5 10 0 - c|cabin 木屋 paused 1024 1 20 0 410 c|moss 青苔 run 768 .5 20 .38 .7 c|birch 白桦 sleep 1024 1 20 0 19 cd|lake 蓝湖 sleep 512 .5 10 0 28 c|lotus 荷塘 sleep 1024 1 20 0 6 cs|goose 归雁 wait 2048 1 40 0 2.5 cx|mist 晨雾 stop 512 .5 10 0 120 c|glow 落霞 sleep 1024 1 20 0 33 c|ford 浅滩 run 512 .5 10 .66 .2 c|falls 飞泉 sleep 1024 1 0 0 14 cx|well 古井 archived 1024 1 20 0 900 c|plateau 高原 sleep 1536 1 40 0 8 cxs|oasis 绿洲 sleep 512 .5 10 0 50 c|regatta 帆影 sleep 1024 1 20 0 10 c|path 石径 sleep 768 .5 20 0 39 c|dawnwood 水杉 sleep 1024 1 20 0 11 cd|firefly 流萤 pending 512 .5 10 0 - c|brook 花溪 sleep 1024 1 20 0 24 c|mere 平湖 paused 512 .5 10 0 520 c|polaris 北辰 run 2048 1 40 .5 .05 cxa|breeze 南风 sleep 512 .5 10 0 66 c|willow 柳岸 sleep 1024 1 20 0 17 cs|crag 寒山 lost 512 .5 10 0 90 c|sunny 暖阳 sleep 768 .5 20 0 13 c|islet 江渚 sleep 1024 1 20 0 47 c|autumn 秋水 sleep 1024 1 20 0 10 cx|grove 林间 sleep 512 .5 10 0 70 c|wave 沧浪 archived 512 .5 10 0 1300 c|cloudsea 云海 sleep 1024 1 20 0 4 cxs|dew 朝露 pending 512 .5 10 0 - c`;
const ST = { run: 'running', sleep: 'asleep', stop: 'stopped', pending: 'invited', paused: 'suspended', archived: 'archived', start: 'starting', busy: 'busy', wait: 'waiting', lost: 'unknown' };
const TAB = { c: 'claude', x: 'codex', a: 'agy', d: 'dimensio', s: 'studio' };
const ATTN = { starfield: { sev: 'warning', short: '存储 104%', act: '提高配额', fix: 'room' }, moss: { sev: 'warning', short: '3 天后到期', act: '续期一年', fix: 'renew' }, ford: { sev: 'warning', short: '反复重启', act: '查看', fix: 'open' }, goose: { sev: 'warning', short: '等待名额', act: '查看', fix: 'open' } };
const more = () => MORE.split('|').map((l, k) => {
  const [id, name, st, mem, cpu, sto, r, seen, t] = l.split(' '), run = st === 'run', s = +sto || 46, live = seen === '-' ? null : +seen;
  return T({ id, name: name.replace('_', ' '), st: ST[st], op: st === 'busy' ? 'backup' : '', q: { mem: +mem, cpu: +cpu, sto: +sto }, use: { mem: +mem * +r, cpu: run ? +(+cpu * (.12 + (k % 5) * .13)).toFixed(2) : 0, sto: st === 'pending' ? 0 : id === 'starfield' ? 20.8 : +(s * (.08 + (k * 7 % 11) * .03)).toFixed(1) },
    tabs: [...t].map((c) => TAB[c]), seen: live, off: run ? 0 : live === null ? 9999 : live - .5, nap: !!(k % 3), exp: id === 'moss' ? '2026-12-24' : k % 4 ? '' : '2027-0' + (3 + (k % 6)) + '-15', ver: k % 3 ? LATEST : '12.6.0', attn: ATTN[id] ? { ...ATTN[id] } : null });
});
const SMALL = () => [
  T({ id: 'pebble', name: '卵石', st: 'running', q: { mem: 512, cpu: 1, sto: 8 }, use: { mem: 318, cpu: .42, sto: 3.1 }, tabs: ['claude', 'codex'], seen: .1, ver: LATEST, idle: 10, max: 1 }),
  T({ id: 'spring2', login: 'spring', name: '山泉', st: 'running', q: { mem: 320, cpu: .5, sto: 6 }, use: { mem: 112, cpu: .06, sto: 1.4 }, tabs: ['claude'], seen: .7, ver: LATEST, idle: 10 }),
  T({ id: 'heron', name: '苍鹭', st: 'asleep', q: { mem: 320, cpu: .5, sto: 0 }, use: { mem: 0, cpu: 0, sto: 2.2 }, tabs: ['claude'], seen: 6, off: 5.8, ver: LATEST, idle: 10 }),
];
// 十二种状态各一孔（对照用，产品里没有这一屏）
const ALL = [['running', '运行中', .72], ['starting', '正在启动'], ['busy', '处理中'], ['error', '异常'], ['waiting', '等待名额'], ['asleep', '已休眠'], ['stopped', '已停止'], ['invited', '待激活'], ['suspended', '已暂停'], ['expired', '已到期'], ['archived', '已归档'], ['unknown', '状态未知']];
const STATES = () => ALL.map(([st, name, u], k) => T({ id: st, name, st, op: st === 'busy' ? 'backup' : '', q: { mem: 2 * GB, cpu: 1.5, sto: 40 }, use: { mem: u ? u * 2 * GB : 0, cpu: u ? .6 : 0, sto: 8 + k }, tabs: ['claude', 'codex'], seen: k, off: st === 'running' ? 0 : k + 1, ver: LATEST, show: true }));
export const instances = (n = 9) => (n === 'small' ? SMALL() : n === 'states' ? STATES() : n === 0 ? [] : [...BASE(), ...(n > 9 ? more().slice(0, n - 9) : [])]);

export const ago = (h) => {
  if (h === null) return '未使用'; const m = Math.round(h * 60); if (m < 2) return '刚刚'; if (m < 60) return m + ' 分钟前'; if (h < 14) return Math.round(h) + ' 小时前';
  const d = new Date(NOW - h * 36e5), p = (n) => String(n).padStart(2, '0'); return h < 38 ? `昨天 ${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
// ── 历史 ── 一次生成 30 天：7 天以内每 5 分钟一格，再往前每小时一格（与接口保留的精度一致）；24 小时档取每 5 分钟，7 天档按小时合并，30 天档按 4 小时合并。
// 停着的格子是 0，平台自己没在运行的格子是 null（所有实例同一段）。每格有平均和峰值
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); }, hash = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const noise = (x, k) => { const i = Math.floor(x), t = x - i; return (hash(i + k * 57.3) * (1 - smooth(t)) + hash(i + 1 + k * 57.3) * smooth(t)) * 2 - 1; };
export const RANGES = [{ id: '24h', label: '24 小时', h: 24 }, { id: '7d', label: '7 天', h: 168 }, { id: '30d', label: '30 天', h: 720 }];
export const OUTAGE = [8.45, 10.9];                                  // 3:08 到 5:34 平台没在运行
const M3 = ['mem', 'cpu', 'sto'], TIMES = [...Array.from({ length: 552 }, (_, n) => 720 - n), ...Array.from({ length: 2017 }, (_, n) => (2016 - n) / 12)], store = new Map();
export const quotaAt = (i, m, h) => { let v = i.q[m]; for (const [t, old] of i.log[m] ?? []) if (h > t) v = old; return v; };
export function history(i) {
  let H = store.get(i); if (!H) { H = make(i); store.set(i, H); }
  for (const m of M3) for (const k of ['d', 'w', 'm']) { const a = H[m][k]; a.v[a.v.length - 1] = i.use[m]; a.p[a.p.length - 1] = Math.max(i.use[m], i.use[m] ? a.p.at(-2) ?? 0 : 0); }
  return H;
}
function make(i) {
  let k = 7 + (i.seed ?? 0); for (const c of i.id) k = (k * 31 + c.charCodeAt(0)) % 997;
  const raw = { mem: { v: [], p: [] }, cpu: { v: [], p: [] }, sto: { v: [], p: [] } }; let mem = .3, last = 721;
  const live = i.st === 'running', level = i.use.mem / i.q.mem || .5, hum = 0.55 + 0.5 * level;
  for (const h of TIMES) {
    const clock = ((14.033 - h) % 24 + 24) % 24, day = Math.floor((h + 9.967) / 24), wd = (((1 - day) % 7) + 7) % 7, rest = day === 0 ? 1 : wd === 0 ? .8 : wd === 6 ? .42 : 1, dt = last - h; last = h;
    const none = h >= OUTAGE[0] && h < OUTAGE[1], nap = i.nap && (clock > 1.2 + hash(k + day) && clock < 8.1 + hash(k + day + 9)), bk = i.bk.some((b) => Math.abs(b.ago - h) < .05), off = (!live && h < i.off) || nap || bk;
    let a = .05; for (const [c, w, s] of [[10.3, 1.1, .7], [11.9, .7, .5], [15.4, 1.4, .8], [17.6, .8, .45], [21.2, 1.5, .95], [23.4, .6, .4]]) { const j = c + (hash(k + day * 7 + c) - .5) * 2.2, z = (clock - j) / (w * (.7 + hash(k + c * 3 + day) * .7)); a += s * rest * (.35 + .75 * hash(k * 3 + c + day * 11)) * Math.exp(-z * z); }
    const cpu = Math.max(.02, Math.min(.97, a * (.8 + .5 * noise(h * 5, k)) * hum + .03 * noise(h * 14, k + 3)));
    const want = Math.min(.95, .17 + .06 * level + .95 * Math.min(1, a) * hum), up = 1 - Math.pow(want > mem ? .8 : .945, dt * 12); mem = off || none ? .16 : mem + (want - mem) * up;
    const was = i.log.mem?.[0], Q = was && h < was[0] ? was[1] + (i.q.mem - was[1]) * smooth((was[0] - h) / 1.6) : quotaAt(i, 'mem', h), m = Math.max(.05, Math.min(.965, mem + .012 * noise(h * 6, k + 5)));
    const put = (o, v, p) => { o.v.push(none ? null : v); o.p.push(none ? null : p); };
    put(raw.mem, off ? 0 : m * Q, off ? 0 : Math.min(.985, m * (1.03 + .07 * Math.abs(noise(h * 9, k + 8)))) * Q);
    put(raw.cpu, off ? 0 : cpu * i.q.cpu, off ? 0 : Math.min(1, cpu * (1.25 + .8 * Math.abs(noise(h * 7, k + 4))) + .04) * i.q.cpu);
    const st = i.use.sto * (1 - .0021 * Math.min(h, 168) - .0007 * Math.max(0, h - 168) - .035 * smooth((h - 60) / 3) + .008 * noise(h / 5, k + 2) * Math.min(1, h / 6)); put(raw.sto, Math.max(0, st), Math.max(0, st));
  }
  const N = TIMES.length; if (live) for (const m of ['mem', 'cpu']) { const o = raw[m], d = i.use[m] - o.v[N - 1]; for (let n = N - 22; n < N; n++) if (o.v[n]) { const e = d * smooth((n - N + 23) / 22); o.v[n] = Math.max(.01, o.v[n] + e); o.p[n] = Math.max(o.v[n], o.p[n] + e); } }
  // 按 step 小时合并：平均只算在运行的那些格子，峰值取最高
  const roll = (o, span, step) => {
    const n = span / step, B = Array.from({ length: n + 1 }, () => ({ s: 0, on: 0, any: 0, p: 0 }));
    for (let j = 0; j < N; j++) { const c = Math.ceil((span - TIMES[j]) / step - 1e-6), b = B[c]; if (!b || o.v[j] === null) continue; b.any++; if (o.v[j] > 0) { b.on++; b.s += o.v[j]; } b.p = Math.max(b.p, o.p[j]); }
    return { v: B.map((b) => (b.any ? (b.on ? b.s / b.on : 0) : null)), p: B.map((b) => (b.any ? b.p : null)), step };
  };
  return Object.fromEntries(M3.map((m) => [m, { d: { v: raw[m].v.slice(-289), p: raw[m].p.slice(-289), step: 1 / 12 }, w: roll(raw[m], 168, 1), m: roll(raw[m], 720, 4) }]));
}
export const AUDIT = [['14:02', '管理员', '邀请成员', '梧桐'], ['13:47', '系统', '启动失败', '白鹭'], ['昨天', '管理员', '创建备份', '溪流'], ['昨天', '管理员', '修改配额', '溪流'], ['12-18', '系统', '账号到期', '远山']];
// 没有对应实例的提醒（attention 里 instance 为 null 的）：写在页头状态行，点开是「整机」
export const HOST_NOTES = [{ id: 'disk', sev: 'warning', short: '磁盘剩余 9%' }, { id: 'upd', sev: 'info', short: '实例可更新' }];
