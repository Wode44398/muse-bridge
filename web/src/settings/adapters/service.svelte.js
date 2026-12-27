// 适配层 · 服务器进程：在不在跑、怎么重启与停止、开机自动启动、崩溃。重启的对话框在 ../restart.svelte.js，这里只说这一行该写什么。
import { api } from '../../lib/api.js';
import { busOn } from '../../lib/bus.js';
import { me, ui } from '../../lib/state.svelte.js';
import { lang, t, tr } from '../../lib/i18n.js';
import { dialog } from '../restart.svelte.js';
import { clientProcess, clientRuntime, crashes, info, overview, ping, service } from '../state/server.svelte.js';
import { poll, readAll, worst } from '../state/source.svelte.js';
import { autostartOf, crashItems, restartWay, runNote, uptimeText } from '../state/serverView.js';
import { autostart } from '../state/autostart.svelte.js';
import { localPrefs } from '../state/local-prefs.svelte.js';
import { ready, refused } from './cell.js';

const way = () => restartWay(service.value, ping.value, !!clientRuntime());
const blank = (load) => /** @type {any} */ ({ value: undefined, state: 'ok', load });
/** 停止：服务器本机上有 admin.ps1 的走脚本；由桌面客户端托管的交给客户端 */
const stopBy = () => (ping.value?.scriptAvailable && ping.value.remote === false ? 'script' : localPrefs.value?.managed && typeof clientProcess()?.action === 'function' ? 'client' : '');
const boot = () => autostartOf(overview.value?.service, ping.value, service.value);

/** 重启对话框的按钮上写着「等待 N 轮对话结束…」：别处安排的、取消的，在这一页也跟着换字 */
function syncDialog() {
  const r = service.value?.restart;
  if (!r || dialog.open || dialog.going) return;
  dialog.waiting = !!r.pending; dialog.live = r.pending ? r.live || service.value.liveTurns || 0 : service.value.liveTurns || 0;
}
const readRun = (force) => readAll([ping, service], force).then((ok) => { syncDialog(); return ok; });

async function action(name) {
  const r = await api.post('/api/admin/action', { action: name });
  if (r?.error || r?.ok === false) throw refused(tr(r.error || '') || t('操作失败'));
  return r;
}
/** 停止以后答话的那个进程就没了，请求多半断在半路：断了再问一次，问不到就是停成了 */
async function stopServer() {
  if (stopBy() === 'client') {
    const r = await clientProcess().action('server', 'stop');
    if (r?.ok === false) throw new Error(tr(r.error || '') || t('停止失败'));
    return;
  }
  try { await action('stop-server'); }
  catch (e) {
    if (e?.status || e?.rejected) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    if (await api.get('/api/admin/ping').then(() => true, () => false)) throw new Error(t('停止失败'));
  }
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'service',
  async load(force) {
    if (me.kind !== 'admin') return true;
    return (await Promise.all([readRun(force), readAll([overview, crashes, info], force)])).every(Boolean);
  },
  open() {
    // 进不了服务器管理的（值是 null）只剩保持唤醒两项，不再一遍遍问
    const stop = poll(() => service.value !== null && readRun(true), () => (service.value?.restart?.pending ? 5000 : 30_000));
    const off = busOn((ev) => { if (ev?.type === 'server.restart') readRun(true); }, { replay: false });
    return () => { stop(); off(); };
  },
  cell(key) {
    if (key === 'name') return overview.cell((v) => v.host?.name);
    if (key === 'state') return service.cell((v) => (v.restart?.going ? 'going' : 'up'), (x, v) => ({ text: ui.offline ? t('已断开') : [x === 'going' ? t('正在重启') : t('运行中'), v.restart?.pending ? '' : uptimeText(v.uptimeSec)].filter(Boolean).join(' · ') }));
    if (key === 'note') return service.value === undefined || ping.value === undefined ? blank(worst([service, ping])) : ready(runNote(service.value, way()));
    if (key === 'canRestart') return service.value === undefined || ping.value === undefined ? blank(worst([service, ping])) : ready(!!way(), { load: worst([service, ping]) });
    if (key === 'canStop') return ping.value === undefined ? blank(ping.load) : ready(!!stopBy());
    if (key === 'autostart') {
      if ([ping, service, overview].some((s) => s.value === undefined)) return blank(worst([ping, service, overview]));
      const b = boot();
      if (!b) return null;
      if (b.value === undefined) return blank('failed');
      // 随桌面客户端启动的，开关在「通用」里；只有眼前这台就是那台电脑时才指得过去
      const go = service.value?.supervisor === 'desktop' && clientProcess() && autostart.supported ? { page: 'device/general', row: 'general.autostart' } : null;
      return { value: b.value, state: 'ok', load: overview.load, ...(b.value === null ? { text: '' } : {}), ...(b.by ? { lock: { by: b.by, ...(go ? { go } : {}) } } : {}) };
    }
    if (key === 'autostartNote') return ready(boot()?.note || '');
    if (key === 'node') return service.cell((v) => String(v.node || '').replace(/^v/, ''));
    if (key === 'crashes') return crashes.value === null ? null : { value: crashes.value?.list.length, state: 'ok', load: crashes.load };
    return undefined;
  },
  items: (key) => (key === 'crashes' ? crashItems(crashes.value?.list) : []),
  send: (key, next) => (key === 'autostart' ? action(next ? 'install' : 'remove') : Promise.reject(new Error(key))),
  // 装好后服务器要重跑一遍 admin.ps1 才说得出新状态，几秒；先把这一格换上，免得开关跳回去
  apply(key, next) { const v = overview.value; if (key === 'autostart' && v) overview.put({ ...v, service: { ...v.service, autostart: { ...v.service?.autostart, server: next, tunnel: next } } }); },
  reread: () => overview.read(true),
  ask(key) {
    if (key !== 'stop') return null;
    const n = service.value?.liveTurns || 0;
    return { title: t('停止服务器？'), yes: t('停止'), danger: true, body: [n ? t('{n} 轮对话正在运行，将被中断。', { n }) : '', t('所有设备将断开连接。重新启动需在服务器本机上操作。')].filter(Boolean).join(lang() === 'zh' ? '' : ' ') };
  },
  async act(key) {
    if (key === 'stop') { await stopServer(); return { toast: t('已停止服务器') }; }
  },
};
