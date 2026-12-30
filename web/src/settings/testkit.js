// i18n-ignore-file
// 清单单测共用的东西：三份注册表怎么描述、九种身份、把清单按身份摊平。只给 *.test.js 引，不进正式页面。
import { readFileSync, readdirSync } from 'node:fs';
import { CLAUDE_SETTINGS, CLAUDE_SETTING_BY_KEY, claudeSettingVisible } from '../../../src/config/claude-settings.mjs';
import { STUDIO_KINDS, STUDIO_KIND_LABEL, STUDIO_SETTINGS, STUDIO_SETTING_BY_KEY, studioSettingDefaults, studioSettingVisible } from '../../../src/config/studio-settings.mjs';
import { GROUPS, PAGES } from './manifest/index.js';
import OLD from './manifest/old.js';
import { condKind, holds } from './core/when.js';
import { formatLoc } from './core/loc.js';
import { pageState } from './core/target.js';
import { resolveGroup, resolvePage } from './core/resolve.js';

export const HERE = new URL('./', import.meta.url);
export const REPO = new URL('../../../', HERE);

/* —— 三份注册表 —— */

// dimensio 的偏好：逐个文件收，不引 prefs.ts（它一加载就去读用户的 prefs.json）
const PREFS_DIR = new URL('harness/server/prefs/', REPO);
export const DIMENSIO_PREFS = [];
for (const f of readdirSync(PREFS_DIR).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
  for (const v of Object.values(await import(new URL(f, PREFS_DIR)))) if (Array.isArray(v)) DIMENSIO_PREFS.push(...v);
}
const PREF_BY_KEY = Object.fromEntries(DIMENSIO_PREFS.map((p) => [p.key, p]));

/** 全部键，写成「注册表.键」；Studio 的 defaults 按种类拆开 */
export const ALL_REFS = [
  ...CLAUDE_SETTINGS.map((s) => `claude.${s.key}`),
  ...STUDIO_SETTINGS.flatMap((s) => (s.type === 'defaults' ? STUDIO_KINDS.map((k) => `studio.${s.key}.${k}`) : [`studio.${s.key}`])),
  ...DIMENSIO_PREFS.map((p) => `dimensio.${p.key}`),
];
export const REGISTRY_SIZE = { claude: CLAUDE_SETTINGS.length, studio: STUDIO_SETTINGS.length, dimensio: DIMENSIO_PREFS.length };
export const MUST_ASK = [...CLAUDE_SETTINGS.filter((s) => s.confirm).map((s) => `claude.${s.key}`), ...STUDIO_SETTINGS.filter((s) => s.confirm).map((s) => `studio.${s.key}`)];

const opts = (values, labels) => values.map((value, i) => ({ value, label: labels?.[i] ?? String(value) }));
const OWNER = { host: 'server', device: 'device' };

/** 正式的适配层各写各的 describe()；这里照同一套换算规则给单测用一份 */
export function describe(ref) {
  const [from, key] = split(ref);
  if (from === 'claude') {
    const s = CLAUDE_SETTING_BY_KEY[key];
    if (!s) return undefined;
    const base = { label: s.label, owner: OWNER[s.scope] || 'account', def: s.default, ...(s.confirm ? { confirm: true } : {}) };
    if (s.type === 'bool') return { type: 'toggle', ...base };
    if (s.options) return { type: 'choice', ...base, options: opts(s.options === 'dynamic' ? [s.default] : s.options, s.optionLabels) };
    return s.type === 'frac' ? { type: 'number', ...base, min: 0, max: 100, unit: '%' } : { type: s.type === 'string' ? 'text' : 'number', ...base };
  }
  if (from === 'studio') {
    const [k, part] = key.split('.');
    const s = STUDIO_SETTING_BY_KEY[k];
    if (!s || (s.type === 'defaults') !== !!part || (part && !STUDIO_KINDS.includes(part))) return undefined;
    const base = { label: part ? STUDIO_KIND_LABEL[part] : s.label, owner: s.scope === 'host' ? 'server' : 'account', def: part ? null : s.default };
    if (part) return { type: 'choice', ...base, options: [] };
    return s.type === 'bool' ? { type: 'toggle', ...base } : s.type === 'enum' ? { type: 'choice', ...base, options: opts(s.options, s.optionLabels) } : s.type === 'int' ? { type: 'number', ...base, min: s.min, max: s.max } : { type: 'text', ...base };
  }
  const p = PREF_BY_KEY[key];
  if (!p) return undefined;
  const type = { bool: 'toggle', enum: 'choice', number: 'number', text: 'text' }[p.type];
  return { type, label: p.label, owner: 'account', def: p.default, ...(p.options ? { options: p.options } : {}), ...(p.min !== undefined ? { min: p.min, max: p.max } : {}) };
}
const split = (ref) => { const i = ref.indexOf('.'); return [ref.slice(0, i), ref.slice(i + 1)]; };

/** 注册表自己的可见条件：按身份算，主项一律当开着 */
const visibleTo = (cx) => (ref) => {
  const [from, key] = split(ref);
  const isAdmin = !!cx.who?.includes('admin');
  if (from === 'claude') return claudeSettingVisible(key, { admin: isAdmin, shell: !!cx.who?.includes('trusted'), unsupported: [], val: () => true });
  if (from === 'studio') return studioSettingVisible(key.split('.')[0], { ...studioSettingDefaults(), autoSave: true, claudeMedia: true, agentVideo: true }, null, isAdmin ? 'host' : 'mine');
  return isAdmin || !PREF_BY_KEY[key]?.adminOnly;
};

/* —— 身份 —— */

const ALL = ['claude', 'codex', 'agy', 'dimensio', 'studio'];
const HOST_PROBES = ['serverAdmin', 'policy', 'claudePool', 'extensions', 'hub', 'collab', 'vault', 'serverUpdate', 'lines'];
const DESKTOP = ['desktop.shortcuts', 'desktop.autostart', 'desktop.updates', 'desktop.localPc', 'desktop.localPcOptions', 'desktop.webBridge', 'desktop.deviceRefresh',
  'desktop.serverProcess', 'desktop.serverSetup', 'desktop.connection', 'desktop.notify'];
const ANDROID = ['android.notices', 'android.pickTone', 'android.notifySettings', 'android.battery', 'android.overlay', 'android.phoneControl', 'android.phonePolicy', 'android.nativeWall', 'android.perf', 'vibrate'];
const WEB = ['browser.notify'];

/** 造一个 Cx。read 缺省回「还不知道」 */
export function makeCx({ who = ['admin', 'trusted'], on = 'web', touch = on === 'android', agents = ALL, probes = [], caps, off = [], read = () => undefined, failed = () => false, ...more } = {}) {
  const has = caps || { desktop: DESKTOP, android: ANDROID, web: WEB }[on];
  return { who, on, touch, wide: on !== 'android', multiUser: true, single: false, hosted: false, controlled: [], serverHere: false, ...more,
    plugin: (id) => !off.includes(id), agent: (id) => agents.includes(id), cap: (id) => has.includes(id), probe: (id) => probes.includes(id), read, failed };
}

export const WHO = {
  '未登录的网页': makeCx({ who: ['guest'], agents: ['claude'] }),
  '成员的手机': makeCx({ who: ['member'], on: 'android', agents: ['claude', 'agy', 'studio'], probes: ['extensions', 'hub', 'collab'] }),
  '完全信任成员的网页': makeCx({ who: ['member', 'trusted'], probes: ['extensions', 'hub', 'collab'] }),
  '管理员的手机': makeCx({ on: 'android', probes: HOST_PROBES }),
  '管理员的桌面客户端，服务器在本机': makeCx({ on: 'desktop', probes: HOST_PROBES, serverHere: true }),
  '管理员的桌面客户端，连远端': makeCx({ on: 'desktop', probes: HOST_PROBES }),
  '管理员的网页，服务器关着远程管理': makeCx({ probes: HOST_PROBES.filter((p) => !['serverAdmin', 'vault', 'lines'].includes(p)) }),
  '平台托管实例的管理员': makeCx({ probes: HOST_PROBES, hosted: true, controlled: ['network', 'update', 'members', 'listen', 'feedback'] }),
  '只开一个分页的管理员': makeCx({ agents: ['claude'], probes: HOST_PROBES, single: true }),
};

export const envOf = (cx, pages = PAGES, more = {}) => {
  const byId = new Map(pages.map((p) => [p.id, p]));
  return { cx, old: OLD, page: (id) => byId.get(id), describe, visible: visibleTo(cx), ...more };
};

/* —— 摊平：快照里的一行一行 —— */

/** 条件写成一句话。取值、取反都要写出来，不然改反了快照看不出 */
export const condText = (when) => when.map((c) => {
  const kind = condKind(c);
  if (kind === 'any') return `（${c.any.map(condText).join(' 或 ')}）`;
  if (kind === 'not') return `非（${condText(c.not)}）`;
  if (kind === 'is') return c.is + ('eq' in c ? ` = ${JSON.stringify(c.eq)}` : 'in' in c ? ` 属于 ${JSON.stringify(c.in)}` : '');
  return `${kind}:${[c[kind]].flat().join('/')}`;
}).join(' 且 ');
/** 「 ? 条件」：要看数据才定；「 | 条件」：这个身份已经满足 */
const tail = (x) => (x.when ? `${x.pending ? ' ? ' : ' | '}${condText(x.when)}` : x.pending ? ' ? 看目标页' : '');
const goText = (go) => ('page' in go ? formatLoc(go) : 'sheet' in go ? `弹层 ${go.sheet}` : go.act || go.url);
const marks = (x) => [x.danger && '危险', x.confirm && (x.confirm.on ? `改成 ${x.confirm.on.join('/')} 时确认` : '要确认'), x.invert && '取反', x.whole && '整份提交'].filter(Boolean).map((m) => `，${m}`).join('');

function rowLines(r) {
  const ref = r.bind || r.act || r.items || r.panel || '';
  // 注册表给的选项归注册表管，不抄进来
  const options = r.options && !('def' in r) ? `，选项 ${r.options.map((o) => o.value + tail(o)).join('、')}` : '';
  return [`${r.id}：${r.type}${ref && ref !== r.id ? ' ' + ref : ''}${r.go ? ' → ' + goText(r.go) : ''}${r.add ? '，添加 → ' + goText(r.add) : ''}${options}${marks(r)}${tail(r)}`,
    ...(r.acts || []).map((a) => `${r.id} › ${a.id}：${a.act}${marks(a)}${tail(a)}`),
    ...(r.find || []).map((f) => `${r.id} › ${f.row}${tail(f)}`)];
}

/**
 * 一份清单在某个身份下看得见什么：{ 页: '旧版' | [标签、节、行、小动作、浮起的动作…] }。用的就是外壳那一套展开，不另写一遍。
 * 要看数据才定的照样列出，所以不用编数据。
 */
export function outline(cx, pages) {
  const env = envOf(cx, [...PAGES.filter((p) => !pages.some((x) => x.id === p.id)), ...pages]);
  const out = {};
  for (const page of pages) {
    if (pageState(env, page) === false) continue;
    // 没搬的页，求条件时把 is 先当成立；快照里照实写成要看数据
    const key = page.id + (page.when?.length ? tail({ when: page.when, pending: holds(page.when, cx) === undefined }) : '');
    // 带参数的页要有个对象才展开得了，用什么都行：名字和在不在都还没读到
    const { tabs, sections, dock } = resolvePage(env, { page: page.id, ...(page.arg ? { arg: 'x' } : {}) }, { pending: true });
    const lines = [
      ...tabs.map((x) => `标签 ${x.id}${tail(x)}`),
      ...sections.flatMap((s) => [`[${s.id}]${s.tab ? ` 在标签 ${s.tab}` : ''}${s.save === 'form' ? '，整表保存' : ''}${tail(s)}`,
        ...(s.acts || []).map((a) => `[${s.id}] › ${a.id}：${a.act}${marks(a)}${tail(a)}`), ...s.rows.flatMap(rowLines)]),
      ...dock.flatMap(rowLines).map((x) => `浮起 ${x}`),
    ];
    out[key] = !page.legacy ? lines : lines.length ? ['旧版', ...lines] : '旧版';
  }
  return out;
}
/** 根页上各组顶上、末尾的行 */
export function outlineGroups(cx, groups = GROUPS) {
  const out = {};
  for (const g of groups) {
    const { state, head, foot } = resolveGroup(envOf(cx), g, { pending: true });
    if (state !== false) out[g.id + (g.when?.length ? tail({ when: g.when, pending: state === undefined }) : '')] = [...head.flatMap(rowLines).map((x) => `顶上 ${x}`), ...foot.flatMap(rowLines).map((x) => `末尾 ${x}`)];
  }
  return out;
}

/** 清单源码，报错时用来找行号 */
export const SOURCES = ['manifest/', 'manifest/kw/'].flatMap((d) => readdirSync(new URL(d, HERE)).filter((f) => f.endsWith('.js'))
  .map((f) => ({ file: `web/src/settings/${d}${f}`, src: readFileSync(new URL(d + f, HERE), 'utf8') })));
