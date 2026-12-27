// 适配层 · 概况：三孔、待处理、进行中、在线、程序。根页也用它的「待处理」画小点，所以取数分两档：
// 平时只取判断待处理要的几样，概况在场时才连资源、对话、设备一起取，并开始轮询。
import { busOn } from '../../lib/bus.js';
import { serverOnThisMachine } from '../../lib/nativeDesktop.js';
import { me, ui } from '../../lib/state.svelte.js';
import { t, tc } from '../../lib/i18n.js';
import { pl } from '../../lib/publicLines.svelte.js';
import { liveGens, loadUsers, sa } from '../../lib/serverAdmin.svelte.js';
import { access, active, devices, fleet, here, info, net, overview, ping, readLines, service } from '../state/server.svelte.js';
import { poll, readAll, worst } from '../state/source.svelte.js';
import { serverUpdate } from '../state/server-update.svelte.js';
import { machineParts, placeText, quotaParts, splitKey, supervisedBy, todoOf, uptimeText } from '../state/serverView.js';
import { ready } from './cell.js';

const hosted = () => !!me.features?.fleet, controlled = () => me.features?.fleet?.controlled || [];
const own = (x) => !controlled().includes(x);
/** 这个身份进得了服务器管理：按登录信息判断，不等探针。读过一次再以它为准，进页时水面不会先有再退 */
const inside = () => me.kind === 'admin' && (hosted() || serverOnThisMachine() || !!me.features?.remoteAdmin) && service.value !== null;
// 公网线路另有一份带写操作的状态（lib/publicLines.svelte.js），不再读第二遍；这里只借它的结论
const lines = { get value() { return pl.data; }, get load() { return pl.err ? (pl.unsupported ? 'ready' : pl.data ? 'stale' : 'failed') : pl.data ? 'ready' : pl.loading ? 'loading' : 'idle'; } };
/** 判断待处理要用的几样。平台接管了的那几类不问 */
const watched = () => [overview, net, ...(own('members') ? [access] : []), ...(own('update') ? [serverUpdate] : []), ...(own('network') ? [lines] : [])];
const readTodo = (force) => Promise.all([readAll([overview, net, info, ...(own('members') ? [access] : []), ...(own('update') ? [serverUpdate] : [])], force), own('network') ? readLines() : true]).then((r) => r.every(Boolean));
/** 只有概况自己用的 */
const shownHere = () => [service, ping, active, ...(hosted() ? [fleet] : [devices])];
let onPage = 0;

export const todoList = () => todoOf({ overview: overview.value, lines: own('network') ? pl.data : null, checks: pl.checks, access: access.value, update: serverUpdate.value, net: net.value, controlled: controlled() });

/** 进行中的对话。since：从什么时候开始的，画面自己往下数 */
export function runs() {
  const src = active.value ? active : overview, now = src.at;
  return liveGens(src.value?.gens).map((g) => {
    const { agent, owner } = splitKey(g.key), since = now - (g.elapsedMs || 0), mine = owner === 'admin';
    return { id: `${g.key}|${g.sessionId || g.startedAt || 0}`, agent, since, title: g.hidden ? t('内容未授权查看') : (g.userText || '').replace(/\s+/g, ' ').trim() || t('未命名的对话'), owner, who: mine ? t('管理员') : sa.users.find((u) => (u.id || u.name) === owner)?.name || owner };
  }).sort((a, b) => b.since - a.since);
}
const NAMES = () => ({ mem: t('内存'), cpu: t('处理器'), sto: t('存储') });
export function parts() {
  const names = NAMES();
  return (hosted() ? quotaParts(fleet.value) : machineParts(service.value)).map((p) => ({ ...p, name: names[p.id] }));
}
/** 三孔的数读得怎么样 */
export const partsLoad = () => (hosted() ? fleet : service).load;
const online = () => (devices.value?.devices || []).filter((d) => !d.revoked);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'server',
  async load(force) {
    if (me.kind !== 'admin') return true;
    return (await Promise.all([readTodo(force), onPage ? readAll(shownHere(), force) : true])).every(Boolean);
  },
  open() {
    // 关着远程管理又从远程连着：概况要的都读不到，不必一遍遍问
    if (!inside()) return undefined;
    onPage++;
    readAll(shownHere());
    if (!hosted() && me.features?.multiUser) loadUsers();
    // 处理器占用是两次读取之间的平均，头一次没有：紧接着再问一次。有的容器一直算不出来，问几次就算了
    let quick = 4;
    const stops = [poll(() => { quick--; readAll([service, active], true); }, () => (quick > 0 && service.value?.cpuPercent === null ? 900 : 10_000)),
      poll(() => { readTodo(true); readAll(hosted() ? [fleet] : [devices], true); }, () => 60_000),
      busOn((ev) => { if (ev?.type === 'server.restart') readAll([service], true); }, { replay: false })];
    return () => { onPage--; for (const f of stops) f(); };
  },
  cell(key) {
    // 有没有水：读得到才画得出图
    if (key === 'wet') return ready(inside());
    if (key === 'todo') {
      const load = worst(watched());
      // 有一样没读到：读到的照样列，数不当准（只画点，不写「没有」）
      return { value: load === 'loading' || load === 'idle' ? undefined : todoList().length, state: 'ok', load };
    }
    // 网络页名旁的点：同一份待处理里归网络管的那几条
    if (key === 'netTodo') return ready(todoList().filter((x) => x.go?.page === 'server/network').length);
    if (key === 'run') return ready(ui.offline ? 'off' : 'up', { text: ui.offline ? t('已断开') : info.value || service.value ? t('运行中') : '' });
    if (key === 'uptime') return ready('', { text: ui.offline ? '' : uptimeText(service.value?.uptimeSec ?? info.value?.server?.uptimeSec) });
    if (key === 'version') return info.cell((v) => v.server?.version || v.app?.name || '', (x) => ({ text: x }));
    if (key === 'parts') return { value: parts().length || undefined, state: 'ok', load: partsLoad() };
    if (key === 'runs') return { value: (active.value ?? overview.value) ? runs().length : undefined, state: 'ok', load: active.load };
    if (key === 'members') return overview.cell((v) => v.userCount || 0, (n) => ({ text: n ? t('{n} 人', { n }) : t('无') }));
    if (key === 'devices') return devices.cell((v) => (v.enabled === false ? null : online().length), (n) => ({ text: n ? `${online().filter((d) => d.online).length} / ${n}` : t('无') }));
    if (key === 'routines') return overview.cell((v) => (v.routinesRunning || []).length, (n) => ({ text: n ? tc('server', '{n} 项', { n }) : t('无') }));
    if (key === 'updateReady') return ready(own('update') && !!serverUpdate.value?.newer);
    return undefined;
  },
};

/** 诊断信息：排障时才看的几样，没有的不列 @returns {{ id: string, label: string, value: string }[]} */
export function diagnostics() {
  const s = service.value, o = overview.value, a = o?.service, port = o?.phonePort, tun = a?.tunnel;
  const mb = (n) => `${Math.round(n / 2 ** 20)} MB`;
  return /** @type {any} */ ([
    ['host', t('主机名'), o?.host?.name],
    ['lan', t('局域网地址'), (o?.host?.lan || []).map((ip) => `${ip}${port ? ':' + port : ''}`).join('、')],
    ['deploy', t('部署形态'), s?.deploy && s.deploy.label],
    ['by', t('进程管理'), s && (s.supervisor ? supervisedBy(s.supervisor) : t('无守护进程'))],
    ['pid', t('进程编号'), s?.pid],
    ['rss', t('进程内存'), s?.rss && mb(s.rss)],
    // Windows 没有「负载」这个数，Node 恒回 0
    ['load', t('负载（1 分钟）'), s && s.platform !== 'win32' && s.loadavg?.length ? s.loadavg[0].toFixed(2) : ''],
    ['slots', t('会话槽'), (active.value?.gens || o?.gens)?.length],
    ['dimensio', t('dimensio 实例'), s?.harnessInstances],
    ['tunnel', t('隧道进程'), !a || a.unavailable || a.error ? '' : tun?.running ? [tun.pid, uptimeText(tun.uptimeSec)].filter(Boolean).join(' · ') : t('已停止')],
    ['error', t('进程状态读取失败'), a?.error],
  ]).filter(([, , v]) => v !== undefined && v !== null && v !== '' && v !== false).map(([id, label, value]) => ({ id, label, value: String(value) }));
}
export const place = () => placeText(service.value, here());
