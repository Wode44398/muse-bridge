// 重启后生效：待生效的更改合成一份，和所有入口共用的重启对话框（画面在 shell/RestartAsk.svelte）。
import { api } from '../lib/api.js';
import { me } from '../lib/state.svelte.js';
import { t, tr } from '../lib/i18n.js';
import { showToast } from '../lib/toast.svelte.js';
import { serverOnThisMachine } from '../lib/nativeDesktop.js';
import { plText } from '../lib/pluginPanels.svelte.js';
import { loadModules, mods } from './state/modules.svelte.js';
import { access, vault } from './state/server.svelte.js';

const parts = $state({ vault: [], access: [], plugins: [], modules: [] });
/** 待生效的更改，一项一个名字 */
export const pendingItems = () => Object.values(parts).flat();

/** 别的几页也读的那两份，共用一次读取；服务器没有这一项时值是 null */
const from = (src, pick) => async (force) => { if (!(await src.read(force))) throw new Error('unread'); return pick(src.value); };
const SOURCES = {
  vault: from(vault, (v) => (v?.pending ? [t('默认文件夹')] : [])),
  access: from(access, (v) => [v?.pendingRestart && t('多用户'), v?.box?.pendingRestart && t('成员沙箱')].filter(Boolean)),
  plugins: async () => ((await api.get('/api/plugins'))?.plugins || []).filter((p) => p.pendingRestart || p.override?.pending).map((p) => plText(p, 'name', p.name) || p.id),
  modules: async () => { if (!(await loadModules())) throw new Error('modules'); return mods.list.filter((m) => m.pending).map((m) => tr(m.label || m.id)); },
};
/** 管理员打开设置时取一次（那一次给 false：刚读过的不再读）；写了要重启的项、收到总线 server.restart 以后重取 */
export async function loadPending(force = true) {
  if (me.kind !== 'admin') { for (const k of Object.keys(parts)) parts[k] = []; return; }
  // 说过「等对话结束」的：可能已经重启完、或在别处取消了，不核对的话那几处一直写着等待
  if (dialog.waiting) api.get('/api/admin/service').then((r) => { dialog.waiting = !!r?.restart?.pending; dialog.live = r?.liveTurns || 0; }, () => {});
  await Promise.all(Object.entries(SOURCES).map(async ([k, get]) => {
    // 接口没有、进不了服务器管理：当作没有待生效的；断网、5xx 留着上次的
    try { parts[k] = await get(force); } catch (e) { if ([401, 403, 404].includes(e?.status)) parts[k] = []; }
  }));
}

/* —— 对话框 —— */

/**
 * way：执行手段，按次序取第一个可用的。service 服务器自己重启（有守护进程）；script 走 admin.ps1；client 由桌面客户端重启本机服务器；'' 都没有。
 * going：正在做哪一样。'count' 是点了「立即」、发之前再数一遍轮数，这时什么都没发，收起就是取消；其余的已经发出去了，
 * 和 open 无关：对话框收起以后照样在后台等，结果用提示条说。more：点「立即」时发现多了在跑的对话，要再确认一次
 */
export const dialog = $state({ open: false, at: '', load: 'loading', way: '', live: 0, more: false, tempUrl: false, waiting: false, pid: 0, uptime: 0, going: '', error: '' });

/** 叫重新启动的那几处按钮上写什么：安排在对话结束后的、正在重启的，几处一起换字 */
export const restartWord = () => (dialog.going === 'now' ? t('正在重启…') : dialog.waiting ? (dialog.live ? t('等待 {n} 轮对话结束…', { n: dialog.live }) : t('等待对话结束…')) : t('重新启动'));

const clientRuntime = () => { try { return serverOnThisMachine() && typeof window.BridgeDesktop?.runtime?.restart === 'function' ? window.BridgeDesktop.runtime : null; } catch { return null; } };

let turn = 0;   // 收起、再打开以后，上一次还在路上的读取不能改这一次的
/** @param {string} [at] 从哪一处叫出来的：确认就在那一处下面展开。不写的由外壳用弹层画 */
export function askRestart(at = '') {
  Object.assign(dialog, { open: true, at, more: false, error: '' });
  return dialog.going ? undefined : refreshDialog();
}
/** 外壳卸载时也要调：开关在模块里，留着它，下次打开设置会带着上次的轮数自己冒出来 */
export function closeDialog() { turn++; Object.assign(dialog, { open: false, load: 'loading', more: false, error: '', ...(dialog.going === 'count' ? { going: '' } : {}) }); }

export async function refreshDialog() {
  const my = ++turn;
  dialog.load = 'loading';
  const ask = (p) => api.get(p).then((v) => ({ v }), (e) => ({ e }));
  const [svc, ping, pub] = await Promise.all([ask('/api/admin/service'), ask('/api/admin/ping'), ask('/api/admin/public-access')]);
  if (my !== turn) return;
  const s = svc.v;
  dialog.live = s?.liveTurns || 0;
  dialog.pid = s?.pid || 0; dialog.uptime = s?.uptimeSec || 0;
  dialog.waiting = !!s?.restart?.pending;
  dialog.tempUrl = pub.v?.mode === 'quick';
  dialog.way = s?.supervisor ? 'service' : ping.v?.scriptAvailable ? 'script' : clientRuntime() ? 'client' : '';
  // 接口都没答上来、又没有客户端兜底：是没读到，不是「不能重启」
  const lost = (r) => r.e && ![401, 403, 404].includes(r.e.status);
  dialog.load = !dialog.way && (lost(svc) || lost(ping)) ? 'failed' : 'ready';
}

/** 「立即」会打断正在跑的对话，对话框可能开了很久：发之前再数一遍，多了就改文案让人重新确认。回真：照点的那一下做 @param {() => boolean} dropped 数的时候对话框收起了 */
async function stillSo(dropped) {
  let s;
  try { s = await api.get('/api/admin/service'); }
  // 由服务器自己重启的，数不到就不发；脚本和客户端那两种本来就用在服务器答不上话的时候
  catch (e) { if (dropped()) return false; if (dialog.way === 'service') throw e; return true; }
  if (dropped()) return false;   // 这时对话框可能又打开了：上一次数到的不能写进去
  const was = dialog.live;
  dialog.live = s?.liveTurns || 0; dialog.pid = s?.pid || dialog.pid; dialog.uptime = s?.uptimeSec || dialog.uptime;
  dialog.more = dialog.live > was;
  return !dialog.more;
}

/** @param {'idle' | 'now' | 'cancel'} mode idle 和 cancel 只有 service 这一档有 */
export async function doRestart(mode) {
  if (dialog.going) return;
  Object.assign(dialog, { going: mode === 'now' ? 'count' : mode, more: false, error: '' });
  const my = turn;
  let off = false;   // 数的时候收起了：这一下不算，状态也已经归下一次打开的管
  const done = (text) => { showToast(text); closeDialog(); };
  try {
    if (mode === 'now') {
      const go = await stillSo(() => (off = my !== turn));
      if (off || !go) return;
      dialog.going = 'now';
    }
    if (dialog.way === 'service') {
      const r = await api.post('/api/admin/service/restart', { mode });
      if (r?.error) throw new Error(r.error);
      if (mode === 'cancel') { showToast(t('已取消等待重启')); dialog.waiting = false; return; }
      if (r?.restart?.pending) { dialog.waiting = true; done(t('将在 {n} 轮对话完成后重启', { n: r.live || dialog.live })); return; }
      // 在跑的只有 dimensio 的轮：服务器要先现问一遍才定是等还是马上重启，先回 checking。当成正在重启去等，会等满两分钟再报错
      if (r?.checking) { done(t('将在无运行中的对话时重启')); return; }
    } else if (dialog.way === 'script') {
      const r = await api.post('/api/admin/action', { action: 'restart-server' });
      if (r?.error || r?.ok === false) throw new Error(r.error || t('重启失败'));
    } else if (dialog.way === 'client') await clientRuntime().restart();
    else return;
    await waitBack();
    done(t('已重启服务器'));
    loadPending();
  } catch (e) {
    const why = tr(e?.body?.error || e?.message || '') || t('重启失败');
    if (dialog.open) dialog.error = why; else showToast(why, 'err');
  } finally {
    if (!off) dialog.going = '';
    if (!off && dialog.open && dialog.load !== 'ready') refreshDialog();   // 等的时候收起又打开过：那次没去读
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 等它回来：每 2 秒看一次，最多 2 分钟。退出前最多要排空 20 秒，这期间答话的还是旧进程，所以认进程号；
 * 容器里重启前后的进程号常常一样，再看运行时长：旧进程的只增不减，也不会比等了多久还短。读不到进程号的只好按时间猜 */
async function waitBack() {
  const t0 = Date.now(), old = dialog.pid, up = dialog.uptime;
  await sleep(2500);
  for (;;) {
    try {
      const waited = (Date.now() - t0) / 1000;   // 发请求之前取：路上耽搁的不能算进去
      const now = await api.get(old ? '/api/admin/service' : '/api/admin/ping');
      // 服务器报的是四舍五入的整秒，留半秒
      if (old ? now?.pid !== old || now?.uptimeSec < Math.max(up, waited - 0.5) : Date.now() - t0 > 3000) return;
    } catch {}
    if (Date.now() - t0 > 120_000) throw new Error(t('服务器未恢复，请检查日志'));
    await sleep(2000);
  }
}
