// 适配层 · Media Studio 的设置注册表（src/config/studio-settings.mjs）、媒体服务、模型目录。
// 管理员改的是全服务器的默认，成员改的是自己那一份。数存在 modules/studio/settings.svelte.js，分页和旧外壳看的是同一份；请求在这里发，那边的写法会先改本地值。
import { me } from '../../../lib/state.svelte.js';
import { t, tr } from '../../../lib/i18n.js';
import { ags } from '../../../lib/agentSettings.svelte.js';
import { hub, loadHub } from '../../../lib/modelHub.svelte.js';
import {
  KINDS, STUDIO_SETTINGS, STUDIO_SETTING_BY_KEY, canEdit, cat, catalogGroups, changedOf, defaultMine, defaultOf, isGoogle, kindName, loadAll, loadCatalog, loadProviders, loadSettings, msg, ownDefaults,
  providerSummary, resolvePick, scopeOf, send, settingLabel, settingOptions, sp, ss, takeProvider, takeSettings, valueOf,
} from '../../../modules/studio/settings.svelte.js';
import { studioSettingVisible } from '../../../modules/studio/settingsRegistry.js';
import { ready } from '../../adapters/cell.js';
import { closeOver, pickInWorkspace } from './open.js';

const URL = '/api/studio/settings', KEYS = new Set(STUDIO_SETTINGS.map((s) => s.key));
const have = () => !!(ss.host || ss.mine);
/** 三样各记各的成败；有上次的快照时读取失败算旧数据 @param {boolean} got @param {string} err @param {boolean} done */
const state = (got, err, done) => ({ load: /** @type {const} */ (err ? (got ? 'stale' : 'failed') : got || done ? 'ready' : 'loading') });
const Ls = () => state(have(), ss.err, ss.loaded);
const Lp = () => state(sp.ok, sp.err, sp.loaded);
const Lc = () => state(Object.keys(cat.kinds).length > 0, cat.err, cat.loaded);

/* —— 创作默认 —— 每个种类一行，值写成「服务 + 模型」 */

const SEP = '\u0001';
const enc = (p) => (p ? p.provider + SEP + p.model : '');
const dec = (v) => { const [provider, model] = String(v).split(SEP); return { provider, model }; };
function defaultCell(kind) {
  if (!KINDS.includes(kind)) return undefined;
  const pick = ss.canEditHost || defaultMine(kind) ? defaultOf(kind) : null, groups = catalogGroups(kind);
  const auto = resolvePick(kind, cat.kinds?.[kind]?.defaults);
  // 成员没自己选的，跟着管理员的默认走；管理员没选的，用第一个可用的
  const first = ss.canEditHost ? (auto ? t('自动（{model}）', { model: auto.label }) : t('自动')) : t('跟随管理员默认设置');
  const options = [{ value: '', label: first }, ...groups.flatMap((g) => g.models.map((m) => ({ value: enc({ provider: g.provider.id, model: m.id }), label: m.label || m.id, desc: tr(g.provider.name) })))];
  // 下拉里没有第二行：几家都有的，把服务名写在型号后面
  if (groups.length > 1) for (const o of options) if (o.desc) { o.label += ` — ${o.desc}`; delete o.desc; }
  const known = cat.loaded || groups.length > 0;
  if (pick && known && !resolvePick(kind, pick)) options.push({ value: enc(pick), label: t('{model}（已停用）', { model: pick.model }) });
  const own = ss.canEditHost ? !!pick : defaultMine(kind);
  const c = Ls(), d = Lc(), load = c.load !== 'ready' ? c : d;
  return ready(have() && known ? enc(pick) : undefined, { ...load, options, changed: own, ...(known && !groups.length && !pick ? { text: t('暂无可用模型') } : {}) });
}
let last = Promise.resolve();
/** 四个种类存成一个对象：两次写要排队，不然后一次会拿着旧的把前一次盖掉 */
function saveDefault(kind, next) {
  const mine = last.then(() => {
    const all = ownDefaults();
    if (next) all[kind] = dec(next); else delete all[kind];
    return send(URL, { scope: scopeOf('defaults'), values: { defaults: $state.snapshot(all) } });
  }).then((r) => { takeSettings(r); return r || {}; });
  last = mine.catch(() => {});
  return mine;
}

/* —— 服务 —— */

/** 管理员的服务由模型中心统一管；成员、没有总览的旧服务器、Studio 的服务读不出来时在这里自己管 */
let asked = $state(false);   // 问过总览了。旧服务器没有这个接口（404），hub 里既不算读到也不留报错，只看它会一直等下去
const viaHub = () => (me.kind !== 'admin' ? false : hub.ok ? !!hub.v2 && !hub.studioErr : hub.err || asked ? false : undefined);
const summary = () => { const s = providerSummary(); return s.p ? t('{p} 个服务 · {m} 个模型', { p: s.p, m: s.m }) : ''; };
const google = () => [...sp.providers, ...sp.shared].some((p) => p.enabled !== false && isGoogle(p.dialect)) || KINDS.some((k) => catalogGroups(k).some((g) => isGoogle(g.provider.dialect)));
/** @type {Record<string, () => any>} */
const CELLS = {
  services: () => ready(sp.ok ? sp.providers.length : sp.loaded && !sp.err ? 0 : undefined, Lp()),
  summary: () => ready(sp.ok ? sp.providers.length : undefined, { ...Lp(), text: summary() }),
  viaHub: () => ready(viaHub(), { load: viaHub() === undefined ? 'loading' : 'ready' }),
  shared: () => ready(sp.shared.length),
  vertex: () => ready(sp.ok ? !!sp.vertexImport : undefined, Lp()),
  // 只有 Google 的图像模型认安全过滤：没有这类服务就没有这一页
  google: () => ready(sp.ok || cat.loaded ? google() : undefined, Lp()),
};
const service = (at) => sp.providers.find((p) => p.id === at?.item);

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'studio', ext: 'studio',
  async load(force) {
    if (me.kind === 'none') return true;
    // 成员也读：他有归自己模型中心管的服务时，点开要去那边
    await Promise.all([loadAll(), loadHub(!!force).finally(() => { asked = true; })]);
    return !(ss.err || sp.err || cat.err);
  },
  open: () => closeOver,
  cell(key, at) {
    if (Object.hasOwn(CELLS, key)) return CELLS[key]();
    if (key === 'service') return ready(service(at) ? service(at)?.enabled !== false : undefined, Lp());
    if (key.startsWith('defaults.')) return defaultCell(key.slice(9));
    if (!KEYS.has(key) || key === 'defaults') return undefined;
    const s = STUDIO_SETTING_BY_KEY[key];
    return ready(have() ? valueOf(key) : undefined, { ...Ls(), changed: changedOf(key), ...(s.type === 'enum' ? { options: settingOptions(key) } : {}) });
  },
  describe(key) {
    if (key.startsWith('defaults.')) return KINDS.includes(key.slice(9)) ? { type: 'choice', label: kindName(key.slice(9)), owner: ss.canEditHost ? 'server' : 'account', def: '' } : undefined;
    const s = STUDIO_SETTING_BY_KEY[key];
    if (!s || key === 'defaults') return undefined;
    return { type: s.type === 'bool' ? 'toggle' : s.type === 'enum' ? 'choice' : s.type === 'int' ? 'number' : 'text', label: settingLabel(key), owner: s.scope === 'host' ? 'server' : 'account', def: s.default,
      ...(s.type === 'int' ? { min: s.min, max: s.max } : {}) };
  },
  // 还没读到时先放行，由值说明是在等还是读取失败
  visible(key) {
    if (!have()) return true;
    const k = key.split('.')[0], here = (ags.agents?.agents || []).filter((a) => a.runnable).map((a) => a.id);
    if (!KEYS.has(k)) return true;
    return canEdit(k) && studioSettingVisible(k, ss.canEditHost && ss.host ? ss.host.values : ss.effective, here.length ? here : null, ss.canEditHost ? 'host' : 'mine');
  },
  send(key, next, at) {
    if (key === 'service') return send('/api/studio/providers/update', { id: at?.item, patch: { enabled: !!next } });
    if (key.startsWith('defaults.')) return saveDefault(key.slice(9), next);
    return send(URL, { scope: scopeOf(key), values: { [key]: next } });
  },
  apply(key, next, reply, at) {
    const r = /** @type {any} */ (reply);
    if (key === 'service') { takeProvider(r?.provider || { ...service(at), enabled: !!next }); loadCatalog(true); return; }
    if (!key.startsWith('defaults.')) takeSettings(r);   // 四个默认模型排队时已经收下
  },
  reread: async (key) => { if (key === 'service') { await loadProviders(true); return !sp.err; } await loadSettings(); return !ss.err; },
  // 首尾的斜杠由服务器去掉，差这一点也是写成了
  same: (key, now, next) => (key === 'saveDir' ? bare(now) === bare(next) : now === next),
  reset: (key) => (key.startsWith('defaults.') ? saveDefault(key.slice(9), '') : send(URL, { scope: scopeOf(key), values: { [key]: null } })),
  explain: (e) => msg(e),
  pick: (_key, value) => pickInWorkspace(value, t('保存位置')),
};
const bare = (s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
