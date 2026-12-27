// 适配层 · 网络：公网线路（主线路、备用线路、局域网）、公网访问、出站网络。线路的写法与检查在 lib/publicLines.svelte.js，两套外壳共用一份状态。
// 某一条线路的页以它的地址为 arg。
import { api } from '../../lib/api.js';
import { uiConfirm } from '../../lib/dialogs.js';
import { busOn } from '../../lib/bus.js';
import { lineState, onLinesChange, onServerBaseChange, serverBook } from '../../lib/server.js';
import { me, ui } from '../../lib/state.svelte.js';
import { openExternalUrl } from '../../lib/pluginUi.svelte.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { fmtLineMs } from '../../lib/lines.js';
import { checkLine, loadLines, pl, sendLine, takeReply, watchLines } from '../../lib/publicLines.svelte.js';
import { allLines, checkClean, cleanLabel, findLine, lineMs, needsAttention, newerCheck, parseLineInput } from '../../lib/publicLinesView.js';
import { fmtAgo } from '../../lib/serverAdmin.svelte.js';
import { net, overview, ping, publicAccess, readLines } from '../state/server.svelte.js';
import { measure, msOf } from '../state/latency.svelte.js';
import { accessState, certText, halves, hostOf, isPrivate, lastMs, modeName, outText, programText, quarters, tunnelMode } from '../state/networkView.js';
import { copyOr, reasonOf } from '../state/reason.js';
import { poll, readAll } from '../state/source.svelte.js';
import { ready, refused } from './cell.js';

/* —— 此设备走着哪一条 —— */

let link = $state.raw(lineState());
const refresh = () => { link = lineState(); };
/** 请求此刻真正去的地址 */
const using = () => { void link; const b = serverBook(); try { return new URL(ui.connMode === 'lan' && b.lanBase ? b.lanBase : link.current || location.origin).origin; } catch { return ''; } };

const lanOrigins = () => { const h = overview.value, port = h?.phonePort; return (h?.host?.lan || []).map((ip) => `http://${ip}${port ? ':' + port : ''}`); };
const checkOf = (l) => newerCheck(l.check, pl.checks[l.origin]);

/**
 * 名单上的一条。ms 画圈和写数用同一个：先用此设备量到的，没量到用服务器自己量的（far）；断着的线路不写数，圈画在断之前的那个数上。
 * @typedef {{ id: string, name: string, host: string, line: any, lan: boolean, active: boolean, off: boolean, down: boolean, ms: number | null, far: boolean, at: number | null, gaps: Set<number>, blank: Set<number>, tags: string[], flags: string[] }} Route
 */
/** @returns {Route[]} 正在用的排第一，停用的排最后，其余照服务器给的次序 */
export function routes() {
  const d = pl.data, here = using(), all = allLines(d);
  // 先认自己的地址；对不上的（反向代理换过端口）听服务器说这次请求是从哪条进来的。走局域网时哪条公网线路都不算
  const now = all.some((l) => l.origin === here) ? here : isPrivate(here) && !d?.current ? '' : d?.current || '';
  const none = new Set();
  /** @type {Route[]} */
  const out = all.map((l) => {
    const active = l.origin === now, own = msOf(l.origin), ms = own ?? lineMs(l), q = quarters(l.history, d.monitor), { gaps, blank } = halves(q), down = l.enabled && (l.state === 'down' || (active && ui.offline));
    return { id: l.origin, name: l.label || l.host, host: l.host, line: l, lan: false, active, off: !l.enabled, down, ms: down || !l.enabled ? null : ms, far: own === null && ms !== null, at: !l.enabled ? null : ms ?? lastMs(l.history), gaps, blank,
      tags: [l.label ? l.host : '', l.primary ? t('主线路') : '', l.kind === 'temporary' ? t('临时地址') : '', active ? t('当前线路') : '', l.share ? tc('线路', '分享链接') : '', !down && l.enabled && own === null && ms !== null ? t('服务器实测') : ''].filter(Boolean),
      flags: [down ? tc('线路', '断开') : '', !l.enabled ? t('已停用') : '', needsAttention(l, checkOf(l)) ? tc('server', '待处理') : '', l.enabled && l.issued === false ? t('未生效') : ''].filter(Boolean) };
  });
  const near = lanOrigins(), home = new Set(near);
  // 此刻走的地址不在清单上：就在服务器上打开的，或经没有登记的地址进来的
  if (!now && here && !near.includes(here)) near.unshift(here);
  for (const o of near) {
    const active = !now && o === here, ms = msOf(o), lan = home.has(o) || isPrivate(o);
    out.push({ id: o, name: hostOf(o), host: hostOf(o), line: null, lan, active, off: false, down: active && ui.offline, ms: active && ui.offline ? null : ms, far: false, at: ms, gaps: none, blank: none,
      tags: [lan ? (/^(127\.|localhost)/.test(hostOf(o)) ? t('服务器本机') : t('局域网')) : t('未登记的地址'), active ? t('当前线路') : ''].filter(Boolean), flags: [] });
  }
  const rank = (r) => (r.active ? 0 : r.off ? 2 : 1);
  return out.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}
/** 画得出圈的：有延迟的那几条 */
export const rings = () => routes().filter((r) => r.at !== null).map((r) => ({ id: r.id, host: r.name, ms: /** @type {number} */ (r.at), lan: r.lan, down: r.down, gaps: r.gaps, blank: r.blank }));
const routeOf = (at) => routes().find((r) => r.id === at?.arg);

/* —— 读得怎么样 —— */

const linesLoad = () => (pl.err ? (pl.unsupported ? 'ready' : pl.data ? 'stale' : 'failed') : pl.data ? (ui.offline ? 'stale' : 'ready') : 'loading');
/** @returns {any} */
const blank = (load) => ({ value: undefined, state: 'ok', load });
const known = () => !!pl.data || pl.unsupported;
const own = () => !(me.features?.fleet?.controlled || []).includes('network');

let watched = 0;
const origins = () => [...new Set([using(), ...allLines(pl.data).filter((l) => l.enabled).map((l) => l.origin), ...lanOrigins()])].filter(Boolean);
async function load(force) {
  if (me.kind !== 'admin' || !own()) return true;
  const got = await Promise.all([readLines(), readAll([publicAccess, overview, net, ping], force)]);
  if (watched) measure(origins());
  return got.every(Boolean);
}

/* —— 改 —— */

const CUT = () => t('当前正通过此线路连接。停用或删除后，设备将改用其他线路；入口不会随之关闭，反向代理关闭后，通过此地址打开的页面将断开。');
const nameOf = (l) => l?.label || l?.host || '';
const askOff = (l, text) => ({ title: t('停用线路「{name}」？', { name: nameOf(l) }), body: text, yes: t('停用'), danger: true });
const askGone = (l, text) => ({ title: t('删除线路「{name}」？', { name: nameOf(l) }), body: text, yes: t('删除'), danger: true });
/** 停用、删除：问过「正连着它」的带上 confirm。没料到的（从这边看不出走的是它）服务器回 409 和原因，照原话再问一次才放行 */
async function cut(l, path, body, ask) {
  const sure = !!routeOf({ arg: l.origin })?.active;
  try { return await sendLine(l.origin, path, sure ? { ...body, confirm: true } : body); }
  catch (e) {
    if (e?.body?.code !== 'self-cut') throw e;
    const q = ask(l, tr(e.body.error));
    if (!(await uiConfirm(q.title, { detail: q.body, okLabel: q.yes, danger: true, type: 'warning' }))) throw refused(t('已取消'));
    return sendLine(l.origin, path, { ...body, confirm: true });
  }
}

async function script(name) {
  const r = await api.post('/api/admin/action', { action: name });
  if (r?.error || r?.ok === false) throw refused(tr(r.error || '') || t('操作失败'));
  // 脚本起停要几秒，状态才跟得上
  for (const ms of [1200, 3800]) setTimeout(() => overview.read(true), ms);
}
/** 公网访问：失败时服务器回的也是完整状态，照样收下 */
export async function postAccess(body, restart = false) {
  try { publicAccess.put(await api.post(`/api/admin/public-access${restart ? '/restart' : ''}`, body)); }
  catch (e) {
    const b = e?.body;
    if (b && typeof b === 'object' && b.mode) publicAccess.put(b);
    throw b?.error ? refused(tr(b.error)) : e;
  }
  loadLines({ afterWrite: true });   // 主线路跟着变
}

/** 一条线路上的各格 @type {Record<string, (r: Route, l: any) => any>} */
const LINE = {
  label: (r, l) => (l ? { value: l.label || '', state: 'ok', load: linesLoad(), ...(readonly(l) ? { lock: { by: tr(pl.data.managed.lines.text) } } : {}) } : null),
  enabled: (r, l) => (l && !l.primary ? { value: l.enabled, state: 'ok', load: linesLoad(), ...(readonly(l) ? { lock: { by: tr(pl.data.managed.lines.text) } } : {}) } : null),
  // 地址和路径写在第二行：手机上和两个动作排在一行，标签会被挤没
  address: (r) => ready(r.id, { text: '' }),
  addressText: (r) => ready(r.id),
  // 停用了，但反向代理没查过或没通过：从外面照样进得来。服务器停用时也回这一句，只那一次看得到，这里一直写着
  exposed: (r, l) => ready(l && !l.enabled && !checkOf(l)?.ok ? t('此线路的反向代理未通过检查或尚未检查，停用或删除线路后仍可从外部访问。请停用该反向代理或修正其配置。') : ''),
  state: (r, l) => {
    // 局域网那几条服务器不记通断：此设备刚连通过就是正常
    const near = !l && (r.active || msOf(r.id) !== null);
    const by = l?.state === 'down' && l.probe ? tr(l.probe.detail || l.probe.error || '') : '';
    return ready(r.down ? 'down' : r.off ? 'off' : l?.state || 'up', { load: l ? linesLoad() : 'ready', text: r.off ? t('已停用') : r.down ? tc('线路', '断开') : !l ? (near ? tc('线路', '正常') : tc('线路', '未知')) : l.state === 'up' ? tc('线路', '正常') : tc('线路', '未知'), tone: r.off ? 'off' : r.down ? 'bad' : (l ? l.state === 'up' : near) ? 'ok' : undefined, note: by });
  },
  why: (r, l) => ready(LINE.state(r, l).note || ''),
  here: (r) => { const ms = msOf(r.id); return r.off ? null : ready(ms ?? 'none', { text: ms === null ? t('尚未测得') : fmtLineMs(ms) }); },
  server: (r, l) => {
    if (!l || !l.enabled) return null;
    const p = l.probe;
    return ready(p?.ok ? p.ms : 'none', { load: linesLoad(), text: !p ? t('尚未检查') : p.ok ? `${fmtLineMs(p.ms)} · ${fmtAgo(p.at)}` : `${tr(p.error) || t('无法访问')} · ${fmtAgo(p.at)}` });
  },
  cert: (r, l) => {
    if (!l || !r.id.startsWith('https:')) return null;
    const n = l.cert?.daysLeft;
    return ready(n ?? 'none', { load: linesLoad(), text: n == null ? t('尚未检查') : n < 0 ? t('已到期') : t('剩余 {n} 天', { n }), tone: n == null ? undefined : { err: 'bad', warn: 'warn' }[certText(l.cert).tone] });
  },
  devices: (r, l) => (l?.enabled ? ready(l.devices || 0, { load: linesLoad(), text: t('{n} 台', { n: l.devices || 0 }) }) : null),
  share: (r, l) => (l?.enabled ? ready(!!l.share, { load: linesLoad(), text: l.share ? t('使用中') : t('未使用'), ...(pl.data.managed.share ? { lock: { by: tr(pl.data.managed.share.text) } } : {}) }) : null),
  canShare: (r, l) => ready(!!l?.enabled && !l.share && !pl.data.managed.share),
  public: (r, l) => ready(!!l),
  tracked: (r, l) => ready(!!l?.enabled),
  removable: (r, l) => ready(!!l && !l.primary && !readonly(l)),
  check: (r, l) => {
    if (!l) return null;
    const c = checkOf(l), doing = pl.stage[r.id];
    return ready(c?.code || 'none', { load: linesLoad(), text: doing ? (doing === 'client' ? t('正在由当前设备检查…') : t('正在检查…')) : !c ? t('尚未检查') : checkClean(c) ? t('通过 · {ago}', { ago: fmtAgo(c.at) }) : c.ok ? t('{n} 项需注意 · {ago}', { n: c.warnings.length, ago: fmtAgo(c.at) }) : t('未通过 · {ago}', { ago: fmtAgo(c.at) }),
      tone: doing || !c || checkClean(c) ? undefined : c.ok ? 'warn' : 'bad' });
  },
  checked: (r, l) => ready(!!l && !!checkOf(l)),
  // 平台或无令牌的调试实例接管时，接口一律拒绝：不摆按钮
  checkable: (r, l) => ready(!!l && pl.data.available && pl.data.managed.by !== 'fleet'),
};
const readonly = (l) => !!pl.data?.managed?.lines && !l.primary;

const tunnel = () => overview.value?.service?.tunnel;
/** 名单上找不到的地址才在公网访问这一节另写一行：旧服务器没有线路清单，本机脚本的隧道也可能没登记 */
const unlisted = () => (known() ? [publicAccess.value?.url, tunnel()?.url].map((u) => parseLineInput(u || '')).find((o) => o && !findLine(pl.data, o)) || '' : '');
const quick = () => publicAccess.value?.mode === 'quick';
/** 公网访问和本机脚本管的那条隧道 @type {Record<string, () => any>} */
const ACCESS = {
  access: () => publicAccess.cell((v) => v.status || 'stopped', (_, v) => accessState(v)),
  accessNote: () => publicAccess.cell((v) => tr(v.hint || '') || (v.managedBy ? t('此服务器的外网访问由{label}管理，此处不开启隧道，也不显示或管理其状态。', { label: tr(v.managedBy.label) }) : '')),
  /** 能不能在这里改：调试实例不行，隧道归别的程序管着也不行 */
  accessOpen: () => publicAccess.cell((v) => v.available !== false && !v.managedBy?.locked),
  canRestart: () => publicAccess.cell((v) => v.available !== false && !v.managedBy?.locked && v.mode !== 'off'),
  manual: () => publicAccess.cell((v) => v.mode === 'manual'),
  url: () => (unlisted() ? ready(unlisted(), { text: '' }) : null),
  urlText: () => ready(unlisted()),
  probe: () => publicAccess.cell((v) => (v.mode === 'off' ? null : v.lastProbe?.at ? (v.lastProbe.ok ? 'ok' : 'bad') : 'none'), (x, v) => (x === 'none' ? { text: t('尚未检查') }
    : x === 'ok' ? { text: `${fmtLineMs(v.lastProbe.ms)} · ${fmtAgo(v.lastProbe.at)}`, tone: 'ok' } : { text: `${tr(v.lastProbe.error) || t('无法访问')} · ${fmtAgo(v.lastProbe.at)}`, tone: 'bad' })),
  program: () => publicAccess.cell((v) => (tunnelMode(v.mode) ? programText(v) : null), (_, v) => (v.cloudflared?.downloading ? { progress: (v.cloudflared.progress || 0) / 100 } : {})),
  hasLog: () => publicAccess.cell((v) => !!v.log?.length),
  scripted: () => (ping.value === undefined || overview.value === undefined ? blank('loading') : ready(!!ping.value?.scriptAvailable && !overview.value?.service?.unavailable && !!tunnel())),
  tunnel: () => overview.cell((v) => (v.service?.tunnel ? !!v.service.tunnel.running : null), (on, v) => ({ text: v.service.error ? tc('线路', '未知') : on ? t('运行中') : t('已停止'), tone: v.service.error ? 'warn' : on ? 'ok' : 'off' })),
  tunnelAt: () => ready(overview.value?.service?.error ? t('无法获取进程状态：admin.ps1 执行失败。稍后将自动重试。') : hostOf(tunnel()?.url)),
  tunnelUp: () => ready(!!tunnel()?.running && !overview.value?.service?.error),
  tunnelDown: () => ready(!!tunnel() && !tunnel().running && !overview.value?.service?.error),
  canStop: () => ready(!!tunnel()?.running && !overview.value?.service?.error && ping.value?.remote === false),
  out: () => net.cell((v) => v.mode || 'auto', (_, v) => { const { text, tone } = outText(v); return { text, ...(tone ? { tone } : {}) }; }),
  outNote: () => net.cell((v) => [outText(v).sub, v.checkedAt ? t('{ago}检测', { ago: fmtAgo(v.checkedAt) }) : ''].filter(Boolean).join(' · ')),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'network',
  load,
  open() {
    watched++;
    refresh();
    measure(origins());
    // 状态变了服务器会推，耗时不推；启动中、下载中看得勤一点
    const stops = [watchLines(), onLinesChange(refresh), onServerBaseChange(refresh),
      busOn((ev) => { if (ev?.type === 'public-access') publicAccess.read(true); }, { replay: false }),
      poll(() => publicAccess.read(true), () => (publicAccess.value?.status === 'starting' || publicAccess.value?.cloudflared?.downloading ? 4000 : 20_000)),
      poll(() => { readLines(); readAll([overview, net], true); measure(origins()); }, () => 45_000)];
    return () => { watched--; for (const f of stops) f(); };
  },
  cell(key, at) {
    if (key.startsWith('line.')) {
      const r = routeOf(at), f = LINE[key.slice(5)];
      if (!f) return undefined;
      if (r) return f(r, r.line);
      return known() && overview.value !== undefined ? null : blank(linesLoad() === 'failed' ? 'failed' : 'loading');
    }
    if (ACCESS[key]) return ACCESS[key]();
    // 有数才有图。还没读到时先当有：多半是有的，水面不会先没有再涨上来
    if (key === 'wet') return ready(!known() && linesLoad() !== 'failed' ? true : rings().length > 0);
    if (key === 'routes') return { value: known() ? routes().length : undefined, state: 'ok', load: linesLoad() };
    if (key === 'canAdd') return known() ? ready(!!pl.data?.canAdd) : blank(linesLoad());
    if (key === 'lineName') { const r = routeOf(at); return r ? ready(r.name) : ready(hostOf(at?.arg)); }
    // 局域网那几条要等整机的信息；读到之前只答得出「有」，答不出「没有」
    if (key === 'lineExists') return routeOf(at) ? ready(true) : known() && overview.value !== undefined ? ready(false) : blank(linesLoad() === 'failed' ? 'failed' : 'loading');
    return undefined;
  },
  async send(key, next, at) {
    const l = findLine(pl.data, at?.arg);
    if (!l) throw refused(t('未找到该线路。'));
    if (key === 'line.label') return sendLine(l.origin, '/update', { label: cleanLabel(next) });
    if (key === 'line.enabled') return next ? sendLine(l.origin, '/update', { enabled: true }) : cut(l, '/update', { enabled: false }, askOff);
    throw new Error(key);
  },
  apply: (_key, _next, reply) => takeReply(reply),
  reread: () => loadLines({ afterWrite: true }),
  same: (key, now, next) => (key === 'line.label' ? now === cleanLabel(next) : now === next),
  explain: (e) => { const x = /** @type {any} */ (e); return x?.body?.check ? t('检查未通过，线路未启用') : reasonOf(e); },
  ask(key, next, at) {
    const l = findLine(pl.data, at?.arg), active = !!routeOf(at)?.active;
    if (key === 'line.enabled') return next ? null : askOff(l, active ? CUT() : l?.share ? t('停用后，新的分享链接改用主线路。反向代理需自行关闭。') : t('停用后，设备不再使用此线路。反向代理需自行关闭。'));
    if (key === 'line.remove') return askGone(l, active ? CUT() : l?.share ? t('删除后，设备将不再使用此线路，新的分享链接改用主地址。反向代理需自行关闭，已发出的分享链接仍指向原地址。') : t('删除后，设备将不再使用此线路。反向代理需自行关闭，已发出的分享链接仍指向原地址。'));
    // 只有临时地址重启会换掉，别的两种地址不变
    if (key === 'restart') return quick() ? { title: t('重新启动临时地址？'), body: t('重启后将生成新地址，约需 20 秒。新地址将自动推送至在线的手机 App，之后旧地址停用；网页与已分享的链接需手动更新。'), yes: t('重新启动') } : null;
    if (key === 'tunnelRestart') return { title: t('重新启动隧道？'), body: t('经此隧道的连接将短暂断开。临时地址重启后会更换，固定域名不受影响。'), yes: t('重新启动') };
    if (key === 'tunnelStop') return { title: t('停止隧道？'), body: t('将无法从外网访问，同一局域网内的设备仍可连接。'), yes: t('停止'), danger: true };
    return null;
  },
  async act(key, at) {
    const l = findLine(pl.data, at?.arg);
    if (key === 'line.copy') return copyOr(at?.arg || '');
    if (key === 'copyUrl') return copyOr(unlisted());
    if (key === 'openUrl') { if (unlisted()) openExternalUrl(unlisted()); return; }
    if (key === 'line.open') { if (at?.arg) openExternalUrl(at.arg); return; }
    if (key === 'line.check' && at?.arg) { await checkLine(at.arg); return; }
    if (key === 'line.share' && l) { takeReply(await sendLine(l.origin, '/share')); return { toast: t('已更改分享链接地址') }; }
    if (key === 'line.remove' && l) { takeReply(await cut(l, '/remove', {}, askGone)); return { toast: t('已删除') }; }
    if (key === 'restart') { await postAccess({}, true); return { toast: publicAccess.value?.mode === 'manual' ? '' : quick() ? t('已切换到新地址') : t('已重启隧道') }; }
    if (key === 'tunnelStart') return script('start-tunnel');
    if (key === 'tunnelRestart') return script('restart-tunnel');
    if (key === 'tunnelStop') return script('stop-tunnel');
    if (key === 'recheck') { net.put(await api.post('/api/net/recheck', {})); }
  },
};
export { modeName };
