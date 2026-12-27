// 适配层 · dimensio 的配置、偏好注册表、记忆与连接器的现状（反代 /api/harness/api/*，每人一份）。
// 读任何一个都会把没在运行的 dimensio 拉起来：lazy，只有进它自己的页才取；根页、搜索用上次的快照。
// 数存在 lib/dimensioSettings.svelte.js 的 ds 里，dimensio 页和旧外壳看的是同一份；请求在这里发，那边的写法会先改本地值、吞掉错误。
import { api } from '../../../lib/api.js';
import { me } from '../../../lib/state.svelte.js';
import { t } from '../../../lib/i18n.js';
import { hasNativePickDirectory, nativePickDirectory } from '../../../lib/nativeDesktop.js';
import { openPreview } from '../../../lib/preview.svelte.js';
import { hub, hubSummaryText } from '../../../lib/modelHub.svelte.js';
import {
  ACCESS, MODES, accessLocked, adoptConfig, adoptExt, adoptMain, adoptMemory, adoptPrefs, adoptSessions, downWhy, dropMain, ds, hasCap, memLine, openInDimensio,
  prefChanged, prefGroupLabel, prefLabel, prefOptions, rulesOf, sessionTitle, versionLine,
} from '../../../lib/dimensioSettings.svelte.js';
import { readFrom } from '../../adapters/index.js';
import { ready } from '../../adapters/cell.js';
import { claims } from '../../core/resolve.js';
import { leave } from '../../guard.js';
import EXCLUDED from '../../manifest/excluded.js';
import { PAGES } from '../../manifest/index.js';
import { createReads } from '../../state/reads.svelte.js';
import { pickServerFolder } from '../../state/pick-folder.js';
import { whenText } from '../../state/serverView.js';

const H = '/api/harness/api';
const R = createReads(['main', 'prefs', 'memory', 'ext', 'sessions']);
/** 管理员关着它、或这台服务器上跑不了时不许问。几页共用这一份，按在场的页数记 */
let here = 0;

const readMain = () => R.read('main', async () => {
  try { return await Promise.all([api.get(H + '/config'), api.get(H + '/info')]); }
  catch (e) {
    ds.why = downWhy(e);
    if ([401, 403, 404].includes(e?.status)) dropMain();
    throw new Error(ds.why);   // 不带状态码：没有权限也要写明原因，不能当成「没有这一项」悄悄不出
  }
}, ([config, info]) => adoptMain(config, info));
const readPrefs = () => R.read('prefs', () => api.get(H + '/prefs'), (r) => adoptPrefs(r), () => adoptPrefs(null));
const readMemory = () => (hasCap('memory-overview') ? R.read('memory', () => api.get(H + '/memory/overview'), adoptMemory, () => { ds.mem = null; }) : Promise.resolve(true));
// 连接器、技能各取各的：一样读不到不带走另一样
const readExt = () => R.read('ext', () => Promise.all(['mcp', 'commands'].map((c) => (hasCap(c) ? api.get(`${H}/${c}`).catch(() => null) : null))), ([mcp, cmds]) => adoptExt(mcp, cmds));
const readSessions = () => (hasCap('diagnostics') ? R.read('sessions', () => api.get(H + '/sessions?offset=0&limit=8'), adoptSessions, () => { ds.sessions = []; }) : Promise.resolve(true));

const L = () => ({ load: R.load('main', !!ds.config), ...(R.got.main === 'failed' ? { error: ds.why } : {}) });
const Lp = () => (R.got.main === 'failed' ? L() : { load: R.load('prefs', !!ds.prefs) });
const conf = (get, more) => ready(ds.config ? get(ds.config) : undefined, { ...L(), ...more });
const info = (get, more) => ready(ds.info ? get(ds.info) : undefined, { ...L(), ...more });

/* —— 偏好注册表 —— */

const pref = (key) => ds.prefs?.items?.find((p) => p.key === key);
/** 同一个意思在 Claude Code 那边的叫法 @type {Record<string, () => string>} */
const SAID = { 'collab.inbound:hold': () => t('暂存待确认') };
const options = (p) => prefOptions(p).map((o) => ({ ...o, label: SAID[`${p.key}:${o.value}`]?.() ?? o.label }));
const TYPE = { bool: 'toggle', enum: 'choice', number: 'number', text: 'text' };
function prefCell(key) {
  const p = pref(key);
  if (!p) return ds.prefs || R.got.prefs === 'none' ? null : ready(undefined, Lp());
  return ready(p.value, { ...Lp(), changed: prefChanged(p), ...(p.type === 'enum' ? { options: options(p) } : {}) });
}

/** 注册表的组 → 归哪一页的哪一节。清单没认领的键照它补到节尾，不认得的组自己成一节 @type {Record<string, [string, string]>} */
const HOME = {
  chat: ['chat', 'main'], context: ['chat', 'context'], dispatch: ['subagent', 'main'], collab: ['sessions', 'main'], sessions: ['sessions', 'tidy'], git: ['sessions', 'git'], notify: ['sessions', 'notify'],
  memory: ['memory', 'main'], workspace: ['tools', 'view'], debug: ['advanced', 'debug'],
};
let taken = null;
const known = (ref) => (taken ||= claims(PAGES)).has(ref) || ref in EXCLUDED;
/** @param {string} page @returns {import('../../manifest/types').Section[]} */
function rest(page) {
  /** @type {Map<string, import('../../manifest/types').Section>} */
  const out = new Map();
  for (const p of ds.prefs?.items || []) {
    if (known(`dimensio.${p.key}`)) continue;
    const [at, sec] = HOME[p.group] || ['advanced', `more-${p.group}`];
    if (at !== page) continue;
    const g = ds.prefs.groups?.find((x) => x.id === p.group);
    if (!out.has(sec)) out.set(sec, { id: sec, ...(g ? { title: prefGroupLabel(g) } : {}), rows: [] });
    out.get(sec)?.rows.push({ type: 'reg', from: 'dimensio', key: p.key });
  }
  return [...out.values()];
}

/* —— 单元格 —— */

/** 写进 /config 的三项，其余都是偏好 */
const CONFIG = ['permissionMode', 'access', 'workspace'];
const NOTIFY = ['notifyPermission', 'notifyQuestion', 'notifyTaskComplete'];
const muted = () => NOTIFY.map(pref).filter((p) => p && p.value === false);
const KINDS = ['allow', 'ask', 'deny'];
const failedMcp = () => (ds.mcp || []).filter((c) => c.status === 'failed').length;
/** @type {Record<string, () => any>} */
const CELLS = {
  ready: () => conf(() => true),
  permissionMode: () => conf((c) => c.permissionMode, { options: MODES() }),
  access: () => conf((c) => c.access, { options: ACCESS(), ...(accessLocked() ? { lock: { by: t('此服务器已锁定访问范围。') } } : {}) }),
  workspace: () => conf((c) => c.workspace || ''),
  hub: () => ready(hub.ok, { text: hubSummaryText() }),

  memory: () => info(() => hasCap('memory')),
  memoryLine: () => ready(memLine() || (R.got.memory === 'failed' ? t('读取失败') : '')),
  memoryWaiting: () => ready(ds.mem?.waiting ? t('{n} 条待处理', { n: ds.mem.waiting }) : ''),
  extras: () => ready([me.kind === 'admin' && ds.mcp ? t('{n} 个连接器', { n: ds.mcp.length }) : '', ds.skills !== null ? t('{n} 个技能', { n: ds.skills }) : ''].filter(Boolean).join(' · ')),
  extrasBad: () => ready(me.kind === 'admin' && failedMcp() ? t('{n} 个无法连接', { n: failedMcp() }) : ''),

  notifyOff: () => ready(ds.prefs ? muted().length : undefined, Lp()),
  notifyNames: () => ready(muted().map(prefLabel).join(t('、'))),
  // 对话没读到时不能当成没有：页顶写读取失败，这一节等读到了再定
  diagnostics: () => (!ds.info || !hasCap('diagnostics') ? info(() => false) : { ...ready(true), load: R.load('sessions', ds.sessions.length > 0), ...(ds.sessions.length ? {} : { value: ['ready', 'none'].includes(R.got.sessions) ? false : undefined }) }),
  build: () => info(() => versionLine().split(' · ').slice(1).join(' · ') || '—'),
};

/* —— 规则：三份一起写回去，两次写要排队，不然后一次会拿着旧的把前一次盖掉 —— */

let last = Promise.resolve();
/** @param {string} kind @param {(now: string[]) => string[]} change 拿轮到它时的那一份来改，不拿点下去时的 */
function saveRules(kind, change) {
  const mine = last.then(() => {
    const now = { allow: rulesOf('allow'), ask: rulesOf('ask'), deny: rulesOf('deny') };
    return api.post(H + '/config', { permissionRules: $state.snapshot({ ...now, [kind]: change(now[kind]) }) });
  }).then((r) => { R.outdate('main'); adoptConfig(r); return r || {}; });
  last = mine.catch(() => {});
  return mine;
}

/** @type {import('../../manifest/types').Adapter} */
const self = {
  id: 'dimensio', ext: 'dimensio', lazy: true,
  async load() {
    if (!here || !(await readMain())) return false;
    const got = await Promise.all([readPrefs(), readMemory(), readExt(), readSessions()]);
    return got[0];
  },
  open(cx) {
    $effect(() => {
      if (cx.agent('dimensio') !== true || !['', 'login'].includes(/** @type {any} */ (cx.read('agents.need.dimensio')))) return undefined;
      here++;
      readFrom(self).catch(() => {});
      return () => { here--; };
    });
  },
  cell(key) {
    if (Object.hasOwn(CELLS, key)) return CELLS[key]();
    if (key.startsWith('rules.')) return KINDS.includes(key.slice(6)) ? conf(() => $state.snapshot(rulesOf(key.slice(6)))) : undefined;
    return prefCell(key);
  },
  describe(key) {
    const p = pref(key);
    if (!p) return ds.prefs || R.got.prefs === 'none' ? null : { load: Lp().load === 'failed' ? 'failed' : 'idle' };
    return { type: TYPE[p.type], label: prefLabel(p), owner: 'account', def: p.default, ...(p.type === 'enum' ? { options: options(p) } : {}),
      ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.type === 'text' && (p.maxLen || 4000) > 200 ? { lines: 4 } : {}) };
  },
  items(key) {
    if (key.startsWith('rules.')) return rulesOf(key.slice(6)).map((r) => ({ id: r, title: r, acts: [{ id: 'remove', label: t('删除'), act: `dimensio.remove.${key.slice(6)}`, busy: t('正在删除…'),
      confirm: { title: t('删除规则「{rule}」？', { rule: r }), body: t('所有会话将从下一次调用起不再应用此规则。'), yes: t('删除') } }] }));
    if (key === 'diagnostics') return ds.sessions.map((s) => ({ id: s.id, title: sessionTitle(s), sub: whenText(Date.parse(s.updatedAt) || 0), acts: [{ id: 'export', label: t('导出'), act: 'dimensio.export', busy: t('生成中…') }] }));
    return [];
  },
  sections: rest,
  send(key, next) {
    if (key.startsWith('rules.')) {
      // 只有「添加」走这里。前一次删除还没写完时，整份写回会把删掉的那条又带回来，所以只取多出来的几条
      const kind = key.slice(6), had = rulesOf(kind), more = /** @type {string[]} */ (next).filter((x) => !had.includes(x));
      return saveRules(kind, (now) => [...new Set([...now, ...more])]);
    }
    if (CONFIG.includes(key)) return api.post(H + '/config', { [key]: next });
    return api.post(H + '/prefs', { values: { [key]: next } });
  },
  apply(key, next, reply) {
    const r = /** @type {any} */ (reply);
    if (key.startsWith('rules.')) return;   // 排队时已经收下
    if (CONFIG.includes(key)) { R.outdate('main'); adoptConfig(r?.permissionMode ? r : { ...ds.config, [key]: next }); return; }
    R.outdate('prefs');
    if (r?.items) { adoptPrefs(r, true); return; }
    const p = pref(key);
    if (p) { p.value = next === null ? p.default : next; ds.rev++; }
  },
  reset: (key) => api.post(H + '/prefs', { values: { [key]: null } }),
  async reread(key) {
    const main = CONFIG.includes(key) || key.startsWith('rules.');
    R.outdate(main ? 'main' : 'prefs');
    return main ? readMain() : readPrefs();
  },
  // 路径由它规整过（斜杠、末尾的分隔符），差这一点也是写成了
  same: (key, now, next) => (key === 'workspace' ? norm(now) === norm(next) : JSON.stringify(now) === JSON.stringify(next)),
  pick: (_key, value) => (hasNativePickDirectory() ? nativePickDirectory(value) : pickServerFolder({ title: t('选择工作空间'), from: value })).then((p) => p || null),
  async act(key, at) {
    if (key === 'openMemory') { if (await leave('close')) openInDimensio('memory'); return undefined; }
    if (key === 'restoreNotify') {
      const r = await api.post(H + '/prefs', { values: Object.fromEntries(muted().map((p) => [p.key, null])) });
      R.outdate('prefs'); if (/** @type {any} */ (r)?.items) adoptPrefs(r, true); else await readPrefs();
      return undefined;
    }
    if (key.startsWith('remove.')) { await saveRules(key.slice(7), (now) => now.filter((x) => x !== at?.item)); return undefined; }
    if (key === 'export') {
      const id = String(at?.item), made = /** @type {any} */ (await api.post(`${H}/sessions/${encodeURIComponent(id)}/diagnostics`, {}));
      openPreview({ origin: 'harness', id, path: made.path, name: made.name, kind: made.kind });
      return { toast: t('诊断包已生成：{name}', { name: made.name }) };
    }
    return undefined;
  },
};
const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export default self;
