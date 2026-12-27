// 适配层 · Antigravity 的设置（/api/agy/settings，每人一份）、常驻进程的状态、已隐藏的会话。
// 数存在 lib/agy/settings.svelte.js 的 agyPrefs 里，分页和旧外壳看的是同一份；请求在这里发，那边的写法会先改本地值。
import { api } from '../../../lib/api.js';
import { me, pluginOn } from '../../../lib/state.svelte.js';
import { t } from '../../../lib/i18n.js';
import { fmtUptime } from '../../../lib/settings/common.js';
import { openPreview } from '../../../lib/preview.svelte.js';
import { adoptAgySettings, agyFontSizeOptions, agyPrefs, agyThemeOptions, daemonStateText, settingsModeCatalog } from '../../../lib/agy/settings.svelte.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';
import { whenText } from '../../state/serverView.js';

const URL = '/api/agy/settings';
const R = createReads(['settings', 'status', 'projects', 'studio']);
/** Media Studio 的总闸：管理员在那边关了，这里开着也没有用。没有这个接口就当没关 */
let studioOff = $state(false);
const readSettings = () => R.read('settings', () => api.get(URL), (r) => { adoptAgySettings(r); agyPrefs.loaded = true; agyPrefs.snap = false; });
const status = (q = '') => api.get('/api/agy/status' + q);
const noteStatus = (st) => { agyPrefs.status = st; if (typeof st?.hiddenCount === 'number') agyPrefs.hiddenCount = st.hiddenCount; };
const readStatus = () => R.read('status', () => status(), noteStatus);
const readProjects = () => R.read('projects', () => api.get('/api/agy/projects'), (r) => { agyPrefs.projects = r?.projects || []; });
const readStudio = () => R.read('studio', () => api.get('/api/studio/settings'), (r) => { studioOff = r?.effective?.agyMedia === false; }, () => { studioOff = false; });
/** 进程没起来时模式的清单是内置的一份；起来以后问一次，账号多出来的模式才列得全。要几秒，不挡着页面 */
let probed = false;
function probe() { if (probed || agyPrefs.status?.catalog || !agyPrefs.status?.cliInstalled) return; probed = true; status('?ensure=1&probe=1').then(noteStatus, () => { probed = false; }); }

let removing = Promise.resolve();
const have = () => agyPrefs.loaded || agyPrefs.snap;
const S = () => agyPrefs.settings, L = () => ({ load: R.load('settings', have()) });
const mine = (value, more) => (R.got.settings === 'none' ? null : ready(have() ? value : undefined, { ...L(), ...more }));
const proc = (get, more) => { const st = agyPrefs.status; return R.got.status === 'none' ? null : { ...ready(st ? get(st) : undefined, { load: R.load('status', !!st) }), ...(st && more ? more(st) : {}) }; };
const live = () => agyPrefs.status?.activeTurns?.length || 0;

/** 已不在名单里的项目也要看得见现在是什么 */
const projects = () => [{ value: '', label: t('不指定') }, ...agyPrefs.projects.map((p) => ({ value: p.id, label: p.name, desc: p.path }))];
/** @type {Record<string, () => any>} */
const CELLS = {
  defaultMode: () => mine(S().defaultMode, { options: settingsModeCatalog().options.map((m) => ({ value: m.id, label: m.name })) }),
  defaultProjectId: () => mine(S().defaultProjectId || '', { options: projects(), ...(S().defaultProjectId && !agyPrefs.projects.some((p) => p.id === S().defaultProjectId) && R.got.projects === 'ready' ? { text: t('已移除的工作空间') } : {}) }),
  additionalDirectories: () => mine($state.snapshot(S().additionalDirectories || [])),
  systemPromptAppend: () => mine(S().systemPromptAppend || '', { changed: String(S().systemPromptAppend ?? '') !== String(agyPrefs.defaults.systemPromptAppend ?? '') }),
  theme: () => mine(S().theme || 'system', { options: agyThemeOptions() }),
  fontSize: () => mine(S().fontSize || 'md', { options: agyFontSizeOptions() }),
  debugMode: () => mine(S().debugMode === true),

  // 一个都没有就没有「会话」这一页
  hidden: () => ready(have() ? agyPrefs.hiddenCount || 0 : undefined, { ...L(), text: t('{n} 个', { n: agyPrefs.hiddenCount || 0 }) }),
  version: () => ready(agyPrefs.status?.cliVersion || ''),
  dirRoom: () => ready((S().additionalDirectories || []).length < 16),

  process: () => proc((st) => (st.running ? 'running' : st.state || 'idle'), (st) => ({ text: daemonStateText(st) + (st.pid && st.running ? ` · PID ${st.pid}` : ''), ...(st.stoppedAfterCrashes ? { tone: 'bad' } : {}) })),
  processNote: () => ready(!agyPrefs.status?.running && agyPrefs.status?.lastExitReason ? agyPrefs.status.lastExitReason : ''),
  up: () => { const st = agyPrefs.status; return st?.running && st.startedAt ? ready(st.startedAt, { text: fmtUptime(Math.floor((st.uptimeMs || 0) / 1000)) }) : null; },
  upSince: () => ready(agyPrefs.status?.startedAt ? t('启动于 {at}', { at: whenText(agyPrefs.status.startedAt) }) : ''),
  turns: () => proc((st) => st.activeTurns?.length || 0, (st) => ({ text: t('{n} 轮', { n: st.activeTurns?.length || 0 }) })),
  mounted: () => proc((st) => st.mountedSessions?.length || 0, (st) => ({ text: t('{n} 个', { n: st.mountedSessions?.length || 0 }) })),
  log: () => { const f = agyPrefs.status?.logInfo; return f?.path ? ready(f.exists ? '' : t('尚未生成')) : null; },
  logPath: () => ready(agyPrefs.status?.logInfo?.path || ''),
  logThere: () => ready(!!agyPrefs.status?.logInfo?.exists),
};

/** 媒体生成：总闸关着时只读，写明归谁管；能改的人给去处 */
function toolCell(key) {
  if (key === 'phoneFiles' && (!pluginOn('phone-files') || agyPrefs.phonePluginOn === false)) return null;
  const on = S().bridgeTools?.[key] !== false;
  if (key === 'media' && studioOff) return mine(false, { lock: { by: t('由 Media Studio 关闭'), ...(me.kind === 'admin' ? { go: { page: 'agents/studio/tools', row: 'studio.agyMedia' } } : {}) } });
  return mine(on);
}

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'agy', ext: 'agy',
  async load() {
    if (me.kind === 'none') return true;
    const got = await Promise.all([readSettings(), readStatus(), readProjects(), readStudio().then(() => true)]);
    probe();
    return got.every(Boolean);
  },
  open() {
    const id = setInterval(() => { if (document.visibilityState === 'visible') readStatus(); }, 15_000);   // 运行中的轮次、进程状态一直在变
    return () => clearInterval(id);
  },
  cell: (key) => (Object.hasOwn(CELLS, key) ? CELLS[key]() : key.startsWith('tool.') ? toolCell(key.slice(5)) : undefined),
  items: (key) => (key === 'additionalDirectories' ? (S().additionalDirectories || []).map((dir) => ({ id: dir, title: dir.split(/[\\/]/).filter(Boolean).pop() || dir, sub: dir, icon: 'folder',
    acts: [{ id: 'remove', label: t('移除'), act: 'agy.removeDir', busy: t('正在移除…') }] })) : []),
  send: (key, next) => api.post(URL, key.startsWith('tool.') ? { bridgeTools: { [key.slice(5)]: !!next } } : { [key]: next }),
  apply(key, next, reply) {
    R.outdate('settings');
    if (/** @type {any} */ (reply)?.settings) { adoptAgySettings(reply); return; }
    adoptAgySettings({ settings: key.startsWith('tool.') ? { bridgeTools: { ...S().bridgeTools, [key.slice(5)]: !!next } } : { [key]: next } });
  },
  reread: () => { R.outdate('settings'); return readSettings(); },
  // 换行、行尾空白由服务器规整过，差这一点也是写成了
  same: (key, now, next) => (key === 'systemPromptAppend' ? String(now ?? '').trimEnd() === String(next ?? '').trimEnd() : JSON.stringify(now) === JSON.stringify(next)),
  reset: (key) => api.post(URL, { [key]: agyPrefs.defaults[key] }),
  describe: (key) => ({ type: 'text', label: '', def: agyPrefs.defaults[key] }),
  ask(key) {
    if (key !== 'restart' || !live()) return null;
    return { title: t('重启 Antigravity 常驻进程？'), body: t('{n} 个对话正在生成回复。重启将中断这些回复，并重新加载空闲会话。', { n: live() }), yes: t('重启'), danger: true };
  },
  async act(key, at) {
    if (key === 'refresh') { R.outdate('status'); if (!(await readStatus())) throw new Error(t('读取失败')); return undefined; }
    if (key === 'restart') { await api.post('/api/agy/restart', {}); R.outdate('status'); await readStatus(); return undefined; }
    if (key === 'openLog') { const p = agyPrefs.status?.logInfo?.path; if (p) openPreview({ origin: 'agy', path: p, name: p.split(/[\\/]/).pop() || 'acp.log', kind: 'text' }); return undefined; }
    if (key === 'restoreHidden') {
      const n = agyPrefs.hiddenCount;
      await api.post('/api/agy/sessions/restore-all', {});
      agyPrefs.hiddenCount = 0;
      import('../../../lib/agy/store.svelte.js').then((m) => m.refreshAgySessions()).catch(() => {});   // 分页开着时侧栏跟着出来
      return { toast: t('已恢复 {n} 个会话', { n }) };
    }
    if (key === 'removeDir') {
      // 整份名单一起提交：连着移除两个，后一个等前一个回来再算，不然会把刚移除的又写回去
      const mine = removing.then(async () => { const r = await api.post(URL, { additionalDirectories: (S().additionalDirectories || []).filter((d) => d !== at?.item) }); R.outdate('settings'); adoptAgySettings(r); });
      removing = mine.catch(() => {});
      await mine; return undefined;
    }
    return undefined;
  },
};
