// 插件从哪来、怎么登记进内核：
//   1. 内置目录（catalog.mjs）——默认套装，随程序发布；
//   2. agent 扩展（Vertex / Codex / dimensio，modules/registry.mjs 管装卸）——以「agent」类插件出现在同一张表里，
//      开关仍在 Agent 页 / 功能扩展的 Agent 区（locked：插件表里不重复给开关）；
//   3. 第三方插件——装在数据根 plugins/<id>/（设置页上传 zip / agent 接口安装），或登记的本机开发目录（plugins.json 的 local）。
//   4. 插件市场盖住内置功能的版本——装在 plugins/.overrides/<id>/（只有验过签的官方市场能装，见 market.mjs）。
//      登记时换掉内置插件的 load（来源仍是 builtin，开关 / 配置 / 分组不变）；市场版起不来就自动退回内置实现。
//
// 第三方插件目录：
//   bridge-plugin.json   { id, name, version, description, entry?（默认 index.mjs）, category?, requires?, restart?,
//                          config?（配置 schema）, author?, homepage?, web?: { page: 'web/index.html' },
//                          ui?: { panel, settings, who, apps }（面板槽位与主页应用，见 normUi）, engines?: { bridge: '>=6.70', pluginApi: 2 } }
//   index.mjs            export function apply(ctx, config) { … }   （或 export default { apply }）
//                        清单没写 entry、目录里也没有 index.mjs = 纯页面插件：不跑服务端代码，但至少要声明一个页面（ui.apps / panel / settings）
//   web/、README.md      可选
// 代码里引 bridge 核心模块写 '@bridge/core/<src 下的相对路径>'（与 agent 扩展同一个解析钩子）。

import { existsSync, readFileSync, readdirSync, mkdirSync, renameSync as fsRenameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATA_ROOT } from '../runtime/paths.mjs';
import { BUILTIN_PLUGINS } from './catalog.mjs';
import { MODULE_CATALOG, getModule, moduleStatus } from '../modules/registry.mjs';
import { installCoreResolver } from '../modules/core-resolve.mjs';
import { enginesProblem, hasUpperBound, PLUGIN_API_VERSION } from './engines.mjs';
import { normApps } from './app-spec.mjs';

export const MANIFEST = 'bridge-plugin.json';
export const INSTALLED_PLUGINS_DIR = path.resolve(process.env.BRIDGE_PLUGINS_DIR || path.join(DATA_ROOT, 'plugins'));
export const OVERRIDES_DIR = path.join(INSTALLED_PLUGINS_DIR, '.overrides');
const STAGING = path.join(INSTALLED_PLUGINS_DIR, '.staging');
const TRASH = path.join(INSTALLED_PLUGINS_DIR, '.trash');
const ID_RE = /^[a-z][a-z0-9-]{0,47}$/;

export class PluginError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const readJsonFile = (f) => {
  const raw = readFileSync(f, 'utf8');
  return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
};

// 读一个插件目录的清单并做基本校验；坏了抛 PluginError（安装时报给用户，启动时记成该插件的错误）。
export function readPluginDir(dir) {
  const file = path.join(dir, MANIFEST);
  if (!existsSync(file)) throw new PluginError(400, `缺 ${MANIFEST}（插件目录根上要有清单文件）`);
  let m;
  try { m = readJsonFile(file); } catch (e) { throw new PluginError(400, `${MANIFEST} 不是合法 JSON：${e.message}`); }
  if (!m || typeof m !== 'object') throw new PluginError(400, `${MANIFEST} 应为对象`);
  if (!ID_RE.test(m.id || '')) throw new PluginError(400, 'id 无效（需以小写字母开头，仅含小写字母、数字和连字符，最多 48 个字符）');
  const explicit = m.entry != null && m.entry !== '';
  const entry = String(m.entry || 'index.mjs');
  let entryPath = path.resolve(dir, entry);
  if (!entryPath.startsWith(path.resolve(dir) + path.sep)) throw new PluginError(400, 'entry 越出插件目录');
  if (!existsSync(entryPath)) {
    // 清单明确写了 entry 却没这个文件：多半是写错了名字，照旧报错
    if (explicit) throw new PluginError(400, '缺少入口文件 ' + entry);
    // 纯页面插件（只有网页、没有服务端代码）：没写 entry 也没有 index.mjs，但总得有个页面，否则装上什么也没有
    const ui = normUi(m);
    if (!ui.apps.length && !ui.panel && !ui.settings) {
      throw new PluginError(400, '此插件既无入口文件也无页面。缺少入口文件 index.mjs；仅含页面的插件需在清单的 ui 中声明 apps / panel / settings。');
    }
    entryPath = null;
  }
  // engines：要的 bridge 版本 / 插件接口版本这台满足不了就拒装、拒加载（engines.mjs）
  const why = enginesProblem(m);
  if (why) throw new PluginError(409, why);
  return { manifest: m, entryPath };
}

// 入口模块的加载函数。纯页面插件（entryPath 为 null）用空 apply（同 catalog.mjs 的 gateOnly）：开关、页面、应用照常走内核。
const pageOnly = async () => ({ apply() {} });
function loaderOf(entryPath) {
  if (!entryPath) return pageOnly;
  const url = pathToFileURL(entryPath).href;
  // rev 递增 = 重新加载：查询串让 Node 当成新模块；入口里的相对 import 由 core-resolve 的钩子带上同一个 rev。
  return (rev) => import(url + (rev ? '?bpv=' + rev : ''));
}

// 清单的界面声明 → { panel: { page, title, titleEn?, icon } | null, settings: 页面 | null, who: 'host' | 'members', apps: [应用] }。
// titleEn：英文界面用的标题（第三方插件没法往 bridge 的英文字典里加词；不给就照旧 tr(title)）。
// 页面一律要在 web/ 下（由 /plugins/<id>/web/ 提供）；旧写法 web.page 等同 ui.panel.page。
// apps：主页应用（app-spec.mjs 的 normApps）；给了 dir 才查图标文件，给了 lint 数组就把丢弃的原因写进去（清单体检）。
export function normUi(m, dir = null, lint = null) {
  const ui = m.ui && typeof m.ui === 'object' ? m.ui : {};
  const page = (v) => {
    const p = typeof v === 'string' ? v.replace(/\\/g, '/') : '';
    return /^web\/[^?#]+$/.test(p) && !p.includes('..') ? p : null;
  };
  const rawPanel = ui.panel != null ? ui.panel : (m.web && typeof m.web.page === 'string' ? { page: m.web.page } : null);
  const pp = rawPanel && page(typeof rawPanel === 'string' ? rawPanel : rawPanel.page);
  const panel = pp ? {
    page: pp,
    title: String((typeof rawPanel === 'object' && rawPanel.title) || m.name || m.id).slice(0, 30),
    ...(typeof rawPanel === 'object' && typeof rawPanel.titleEn === 'string' && rawPanel.titleEn.trim() ? { titleEn: rawPanel.titleEn.trim().slice(0, 30) } : {}),
    icon: /^[a-z][a-z0-9-]{0,23}$/.test(String(rawPanel.icon || '')) ? rawPanel.icon : 'puzzle',
  } : null;
  const settings = page(typeof ui.settings === 'string' ? ui.settings : ui.settings && ui.settings.page);
  const apps = normApps(ui.apps, { dir, lint });
  return { panel, settings, who: ui.who === 'members' ? 'members' : 'host', apps };
}

// ── 清单体检（不拒装，只提示）：未知字段、未知控件、能力声明、用了内部接口、英文界面 ───────────
const KNOWN_KEYS = new Set(['$schema', 'id', 'name', 'version', 'description', 'author', 'homepage', 'license', 'repository', 'keywords',
  'entry', 'category', 'config', 'requires', 'restart', 'defaultEnabled', 'ui', 'web', 'engines', 'permissions', 'replaces']);
const WIDGETS = new Set(['textarea', 'password', 'slider', 'chips', 'segmented', 'checks']);
// 能力声明的词表（展示用，不强制）：清单 permissions 里写这些名字，安装后详情页按人话列出来
export const PERMISSIONS = Object.freeze({
  chat: '以你授权的账号运行 Claude',
  'chat.agy': '以你授权的账号运行 Antigravity',
  sandbox: '在插件专属的隔离工作空间中运行 Claude（使用服务器的 Claude 额度）',
  'claude.tools': '为 Claude 添加工具与提示词',
  files: '读写账号或沙箱工作空间中的文件',
  share: '生成公开链接（只读工作空间）',
  process: '在服务器上启动外部程序',
  webhook: '接收外部推送（开放回调地址）',
  network: '访问外部网络服务',
  notify: '向你发送通知（界面提示与手机通知栏）',
  schedule: '按时间表在后台运行',
  routes: '添加自定义接口',
  models: '为 Claude 与 dimensio 提供模型服务（显示在其模型列表中）',
  events: '订阅 Bridge 事件（对话开始与结束、工具调用、登录等）',
  'claude.control': '拦截并改写 Claude 的每一步（钩子、审批策略、发出的消息、每轮参数）',
  // ui 也管主页应用：详情页得让用户知道装了它主页会多出图标、点开是插件自己的全屏页面
  ui: '向 Bridge 界面添加卡片、菜单项、命令、工作台标签页与主页应用（图标与全屏页面）',
  auth: '提供外部登录方式',
  'claude.memory': '查看 Claude 记忆目录的位置与篇数（不读取内容）',
  ops: '以你的身份查看 Bridge 中的会话、项目等（只读）',
  'claude.projects': '将文件夹添加为你的 Claude 项目（仅添加，不删除）',
  // 页面权限。声明了也不等于能用——第一次用要使用者本人在 bridge 画的授权框里同意（plugins/page-grants.mjs）
  'page.chat': '在应用页面里以你的身份和 Claude 对话',
  'page.files': '读写你在选择器里选中的文件',
});
const MAX_SCAN_FILES = 300;

function scanInternalImports(dir) {
  const hits = new Set();
  let n = 0;
  const walk = (d, depth) => {
    if (depth > 6 || n > MAX_SCAN_FILES) return;
    let ents = [];
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!(depth === 0 && e.name === 'web')) walk(p, depth + 1); continue; }
      if (!/\.(mjs|cjs|js)$/i.test(e.name)) continue;
      if (++n > MAX_SCAN_FILES) return;
      let src = '';
      try { if (statSync(p).size > 2 * 1024 * 1024) continue; src = readFileSync(p, 'utf8'); } catch { continue; }
      for (const m of src.matchAll(/['"]@bridge\/core\/([^'"\s]+)['"]/g)) hits.add(m[1]);
    }
  };
  walk(dir, 0);
  return [...hits].sort();
}

function widgetProblems(schema, prefix = '') {
  const out = [];
  for (const [k, s] of Object.entries(schema && typeof schema === 'object' ? schema : {})) {
    if (!s || typeof s !== 'object') continue;
    const name = prefix + k;
    if (s.widget != null && !WIDGETS.has(s.widget)) out.push(`配置「${name}」的 widget「${s.widget}」无法识别（可用：${[...WIDGETS].join(' / ')}）`);
    if (s.fields) out.push(...widgetProblems(s.fields, name + '.'));
    if (s.items && s.items.fields) out.push(...widgetProblems(s.items.fields, name + '[].'));
    if (s.value && typeof s.value === 'object') out.push(...(s.value.type ? widgetProblems({ $value: s.value }, name + '.') : widgetProblems(s.value, name + '.')));
  }
  return out;
}

// 返回 { lint: [人话], permissions: [{ id, label }] | null, internal: [模块], i18n: { en? } }
export function inspectManifest(m, dir, source) {
  const lint = [];
  for (const k of Object.keys(m)) if (!KNOWN_KEYS.has(k)) lint.push(`清单中有无法识别的字段「${k}」，请检查拼写`);
  lint.push(...widgetProblems(m.config));
  let permissions = null;
  if (m.permissions != null) {
    if (!Array.isArray(m.permissions)) lint.push('permissions 应为能力名的列表');
    else {
      permissions = [];
      for (const p of m.permissions) {
        if (typeof p !== 'string' || !PERMISSIONS[p]) { lint.push(`permissions 中的「${p}」无法识别（可用：${Object.keys(PERMISSIONS).join(' / ')}）`); continue; }
        permissions.push({ id: p, label: PERMISSIONS[p] });
      }
    }
  }
  const api = m.engines && m.engines.pluginApi != null ? Number(m.engines.pluginApi) : null;
  if (api == null) lint.push('清单未声明 engines.pluginApi，按接口 v2 处理（新插件请填写 3）');
  const internal = source === 'installed' || source === 'local' ? scanInternalImports(dir) : [];
  if (internal.length) lint.push(`依赖 Bridge 内部接口（@bridge/core/${internal.slice(0, 3).join('、@bridge/core/')}${internal.length > 3 ? ' 等 ' + internal.length + ' 个' : ''}），Bridge 升级后可能失效，建议改用 ctx 提供的公共接口`);
  const i18n = {};
  try {
    const f = path.join(dir, 'locales', 'en.json');
    if (existsSync(f) && statSync(f).size <= 200 * 1024) {
      const j = readJsonFile(f);
      if (j && typeof j === 'object' && !Array.isArray(j)) i18n.en = j;
      else lint.push('locales/en.json 应为对象');
    }
  } catch (e) { lint.push('无法读取 locales/en.json：' + (e?.message || e)); }
  return { lint, permissions, internal, i18n };
}

function entryOf(dir, source) {
  const { manifest: m, entryPath } = readPluginDir(dir);
  const ins = inspectManifest(m, dir, source);
  // 应用声明的问题（丢掉的、图标不对的）并进清单体检
  const ui = normUi(m, dir, ins.lint);
  const api = m.engines && Number.isInteger(Number(m.engines.pluginApi)) && m.engines.pluginApi != null ? Number(m.engines.pluginApi) : 2;
  return {
    id: m.id,
    name: String(m.name || m.id).slice(0, 60),
    description: String(m.description || '').slice(0, 500),
    category: String(m.category || 'third-party'),
    version: String(m.version || ''),
    author: String(m.author || ''),
    homepage: String(m.homepage || ''),
    requires: Array.isArray(m.requires) ? m.requires.filter((x) => typeof x === 'string') : [],
    replaces: Array.isArray(m.replaces) ? m.replaces.filter((x) => typeof x === 'string') : [],
    restart: !!m.restart,
    defaultEnabled: m.defaultEnabled !== false,
    config: m.config || null,
    web: m.web && typeof m.web === 'object' ? { page: typeof m.web.page === 'string' ? m.web.page : null } : null,
    extra: { ui, lint: ins.lint, permissions: ins.permissions, internal: ins.internal, i18n: ins.i18n },
    pluginApi: api,
    source,
    dir,
    load: loaderOf(entryPath),
  };
}

// ── 启动时登记全部 ─────────────────────────────────────────────────────────
export async function registerAll(kernel) {
  installCoreResolver();
  builtinEntries.clear();
  for (const e of BUILTIN_PLUGINS) {
    if (typeof e.available === 'function' && !e.available()) continue;
    const { available, defaultEnabled, ...rest } = e;
    const ent = { ...rest, source: 'builtin', pluginApi: PLUGIN_API_VERSION, defaultEnabled: typeof defaultEnabled === 'function' ? !!defaultEnabled() : defaultEnabled !== false };
    builtinEntries.set(ent.id, ent);
    kernel.register(withOverride(kernel, ent));
  }
  for (const cat of MODULE_CATALOG) registerModulePlugin(kernel, cat);
  const seen = new Set();
  // 装好的
  let names = [];
  try { names = readdirSync(INSTALLED_PLUGINS_DIR).filter((n) => !n.startsWith('.')); } catch {}
  for (const n of names) {
    const dir = path.join(INSTALLED_PLUGINS_DIR, n);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    registerDir(kernel, dir, 'installed', seen);
  }
  // 登记的本机开发目录
  for (const p of kernel.readState().local) registerDir(kernel, String(p), 'local', seen);
}

// ── 市场版盖住内置功能 ─────────────────────────────────────────────────────
// 内置插件的原始登记信息（换回内置实现时用）。
const builtinEntries = new Map();
export const isBuiltinId = (id) => builtinEntries.has(id) || BUILTIN_PLUGINS.some((e) => e.id === id);

// 读 .overrides/<id>/：可用 → { dir, version, config, ui, load }；装着但用不了 → { dir, version, error }；没有 → null。
export function overrideInfo(id) {
  const dir = path.join(OVERRIDES_DIR, id);
  if (!existsSync(path.join(dir, MANIFEST))) return null;
  let m = null;
  try { m = readJsonFile(path.join(dir, MANIFEST)); } catch {}
  const version = String(m?.version || '');
  try {
    if (!m || m.id !== id) throw new PluginError(400, '清单里的 id 对不上');
    if (!hasUpperBound(m.engines?.bridge)) throw new PluginError(400, 'engines.bridge 没写适用到哪一版 bridge（盖内置功能的版本必须有上界）');
    const { entryPath } = readPluginDir(dir);
    return { dir, version, config: m.config ?? null, ui: normUi(m, dir), load: loaderOf(entryPath) };
  } catch (e) {
    return { dir, version, error: String(e?.message || e) };
  }
}

// 内置实现的登记补丁（恢复内置版 / 市场版出错退回时用）。override：详情里显示的市场版状态，null = 没装市场版。
function builtinPatch(ent, override) {
  return { version: ent.version || '', dir: ent.dir || null, config: ent.config ?? null, extra: { ...(ent.extra || {}), override }, load: ent.load, fallback: null };
}

// 市场版的登记补丁：load 换成市场版，内置实现当后备（市场版起不来，内核自动换回并调 onFallback）。
function overridePatch(kernel, ent, ov) {
  return {
    version: ov.version, dir: ov.dir, config: ov.config ?? ent.config ?? null,
    extra: { ...(ent.extra || {}), ui: ov.ui, override: { version: ov.version, active: true, error: null } },
    load: ov.load,
    fallback: {
      load: ent.load,
      onFallback: (why) => kernel.update(ent.id, builtinPatch(ent, { version: ov.version, active: false, error: `市场版 v${ov.version} 出错，已退回内置版：${why}` })),
    },
  };
}

function withOverride(kernel, ent) {
  const ov = overrideInfo(ent.id);
  if (!ov) return ent;
  if (ov.error) return { ...ent, extra: { ...(ent.extra || {}), override: { version: ov.version, active: false, error: `市场版 v${ov.version} 没用上：${ov.error}` } } };
  const p = overridePatch(kernel, ent, ov);
  return { ...ent, ...p };
}

// 把（已解包、校验过的）市场版放进 .overrides/<id>/ 并换上。热插件当场换；restart 插件下次启动换。
async function placeOverride(kernel, srcDir, id) {
  const ent = builtinEntries.get(id);
  if (!ent || !kernel.has(id)) throw new PluginError(404, '这台 bridge 没有内置功能「' + id + '」');
  const dest = path.join(OVERRIDES_DIR, id);
  mkdirSync(OVERRIDES_DIR, { recursive: true });
  if (existsSync(dest)) moveToTrash(dest, trashKey(id, true));
  renameSync(srcDir, dest);
  const ov = overrideInfo(id);
  if (!ov || ov.error) {
    moveToTrash(dest, trashKey(id, true));
    throw new PluginError(400, '市场版用不了：' + (ov?.error || '清单缺失'));
  }
  if (ent.restart) {
    // 运行中的还是启动时那一份：只记下「重启后换上 vX」
    const cur = kernel.get(id).extra?.override || { version: '', active: false, error: null };
    kernel.update(id, { extra: { ...(kernel.get(id).extra || {}), override: { ...cur, pending: { install: ov.version } } } });
    return { ...kernel.get(id), pendingRestart: true };
  }
  kernel.update(id, overridePatch(kernel, ent, ov));
  return kernel.reload(id);
}

// 恢复内置版：市场版移进回收区，换回内置实现。
export async function restoreBuiltin(kernel, id) {
  const ent = builtinEntries.get(id);
  if (!ent || !kernel.has(id)) throw new PluginError(404, '没有内置功能「' + id + '」');
  const dest = path.join(OVERRIDES_DIR, id);
  if (!existsSync(dest)) throw new PluginError(400, '「' + ent.name + '」用的就是内置版');
  moveToTrash(dest, trashKey(id, true));
  kernel.writeState((s) => { if (s.sources) delete s.sources[id]; });
  if (ent.restart) {
    const cur = kernel.get(id).extra?.override;
    kernel.update(id, { extra: { ...(kernel.get(id).extra || {}), override: cur?.active ? { ...cur, pending: { restore: true } } : null } });
    return { ...kernel.get(id), pendingRestart: !!cur?.active };
  }
  kernel.update(id, builtinPatch(ent, null));
  return kernel.reload(id);
}

// ── 回退到上一版（回收区里最近的一份）──────────────────────────────────────
// 回收区命名：普通插件 <id>-<时间戳>，盖内置功能的市场版 @<id>-<时间戳>（@ 不会出现在插件 id 里，两类互不混淆）。
const trashKey = (id, builtin) => (builtin ? '@' + id : id);
function trashCandidates(id, builtin) {
  const prefix = trashKey(id, builtin) + '-';
  let names = [];
  try { names = readdirSync(TRASH).filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))); } catch {}
  return names.sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length))).map((n) => {
    const dir = path.join(TRASH, n);
    try { const m = readJsonFile(path.join(dir, MANIFEST)); return m && m.id === id ? { dir, version: String(m.version || '') } : null; } catch { return null; }
  }).filter(Boolean);
}

// 能回退到哪一版（没有可回退的给 null）：插件详情据此显示「回退到 vX」。
export function rollbackTarget(kernel, id) {
  const p = kernel.get(id);
  if (!p) return null;
  if (p.source === 'installed') return trashCandidates(id, false)[0] || null;
  if (p.source === 'builtin' && p.extra?.override) return trashCandidates(id, true)[0] || null;
  return null;
}

export async function rollbackPlugin(kernel, id) {
  const p = kernel.get(id);
  if (!p) throw new PluginError(404, '未找到插件「' + id + '」');
  const builtin = p.source === 'builtin';
  if (!builtin && p.source !== 'installed') throw new PluginError(400, '只有装的插件和市场版内置功能能回退');
  const prev = trashCandidates(id, builtin)[0];
  if (!prev) throw new PluginError(404, '回收区里没有「' + p.name + '」的旧版');
  // 先挪进暂存区（腾出回收区里的那一份），再走正常的覆盖安装：当前版本照旧进回收区，可以再回退回来
  const work = path.join(STAGING, crypto.randomBytes(6).toString('hex'));
  mkdirSync(STAGING, { recursive: true });
  renameSync(prev.dir, work);
  try {
    return builtin ? await placeOverride(kernel, work, id) : await placePlugin(kernel, work, id);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function registerDir(kernel, dir, source, seen) {
  try {
    const e = entryOf(dir, source);
    if (seen.has(e.id) || kernel.has(e.id)) {
      console.error(`[plugins] ${dir} 的 id「${e.id}」和已有插件重名，没登记`);
      return null;
    }
    seen.add(e.id);
    kernel.register(e);
    return e.id;
  } catch (e) {
    console.error(`[plugins] ${dir} 没登记：${e.message}`);
    return null;
  }
}

// agent 扩展：代码已由 server.mjs 早早 loadModules() 载入（agent 能不能跑要先看扩展在不在），这里把它的
// 路由 / 预热接进插件生命周期。没装的扩展不进表（安装入口在功能扩展的 Agent 区）。
function registerModulePlugin(kernel, cat) {
  const st = moduleStatus(cat.id);
  if (!st || !st.installed) return;
  kernel.register({
    id: cat.id,
    name: cat.label,
    description: { vertex: 'Gemini 对话页，以及 Claude 的图像 / 视频 / 语音 / 音乐生成工具（media）。', codex: 'ChatGPT 页：本机 Codex 驱动的对话与编程。', dimensio: 'dimensio 页：多模型 agent 工作台。' }[cat.id] || '',
    category: 'agent',
    source: 'module',
    version: st.version || '',
    dir: st.dir,
    locked: true,
    restart: true,
    extra: { moduleSource: st.source, agents: cat.agents },
    load: async () => {
      const mod = getModule(cat.id);
      if (!mod) throw new Error(moduleStatus(cat.id)?.error || '扩展没加载成功');
      return {
        apply(ctx) {
          const a = ctx.service('auth');
          if (typeof mod.register === 'function') mod.register(ctx.router, { authOk: a.authOk, identify: a.identify });
          if (typeof mod.startup === 'function') ctx.when('ready', () => { mod.startup({ production: ctx.service('runtime').production }); });
        },
      };
    },
  });
}

// ── 安装 / 卸载 / 本机目录 ─────────────────────────────────────────────────
const firstExisting = (list) => list.find((p) => { try { return statSync(p).isFile(); } catch { return false; } });
// 钉死 System32 的 bsdtar：裸跑 'tar' 可能命中 Git 的 GNU tar，把 C:\… 当远程主机（扩展中心同款坑）。
const BSDTAR = () => firstExisting(['C:\\Windows\\System32\\tar.exe', '/usr/bin/bsdtar', '/usr/bin/tar']) || 'tar';
const execFileAsync = promisify(execFile);
const runTar = (args) => execFileAsync(BSDTAR(), args, { windowsHide: true, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });

function sanitizeTree(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) { rmSync(p, { recursive: true, force: true }); continue; }
    if (ent.isDirectory()) sanitizeTree(p);
  }
}

// 清单可以在包根，也可以在唯一的一层子目录里（GitHub 打包的 zip 都多套一层 <仓库>-<分支>/）。
function findPluginRoot(dir) {
  if (existsSync(path.join(dir, MANIFEST))) return dir;
  const subs = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== '__MACOSX');
  if (subs.length === 1 && existsSync(path.join(dir, subs[0].name, MANIFEST))) return path.join(dir, subs[0].name);
  throw new PluginError(400, `包里找不到 ${MANIFEST}（放在压缩包根上，或唯一的一层子目录里）`);
}

// Windows 上刚解压 / 刚写完的文件常被杀毒或索引短暂占着，改名报 EPERM / EBUSY：等一下重试几次。
function renameSync(from, to) {
  for (let i = 0; ; i++) {
    try { return fsRenameSync(from, to); }
    catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1));
    }
  }
}

const moveToTrash = (dir, id) => {
  mkdirSync(TRASH, { recursive: true });
  const dst = path.join(TRASH, id + '-' + Date.now());
  renameSync(dir, dst);
  // 换下来的旧版只留最近几份
  try {
    const old = readdirSync(TRASH).filter((n) => n.startsWith(id + '-') && /^\d+$/.test(n.slice(id.length + 1))).sort().reverse().slice(3);
    for (const n of old) rmSync(path.join(TRASH, n), { recursive: true, force: true });
  } catch {}
};

// 从 zip 安装（或覆盖安装同 id 的已装插件）。返回插件摘要。
// opts（插件市场用，market.mjs）：expect { id, version } 包里的清单必须对得上；builtin:true = 盖内置功能的市场版。
// 内置功能的 id 只有 builtin:true 才能占（上传 zip / GitHub 装同名包照旧拒绝）。
export async function installFromArchive(kernel, buf, opts = {}) {
  if (!buf || !buf.length) throw new PluginError(400, '未收到文件');
  const work = path.join(STAGING, crypto.randomBytes(6).toString('hex'));
  mkdirSync(work, { recursive: true });
  const tmp = path.join(STAGING, path.basename(work) + '.zip');
  writeFileSync(tmp, buf);
  try {
    try { await runTar(['-xf', tmp, '-C', work]); }
    catch { await runTar(['--options', 'hdrcharset=UTF-8', '-xf', tmp, '-C', work]); }
  } catch (e) {
    rmSync(work, { recursive: true, force: true });
    throw new PluginError(400, '无法解压压缩包（需为 .zip 格式）：' + String(e.stderr || e.message).slice(0, 200));
  } finally { rmSync(tmp, { force: true }); }
  try {
    sanitizeTree(work);
    const root = findPluginRoot(work);
    const { manifest } = readPluginDir(root);
    const ex = opts.expect;
    if (ex && ex.id && manifest.id !== ex.id) throw new PluginError(400, `包里的插件是「${manifest.id}」，不是「${ex.id}」`);
    if (ex && ex.version && String(manifest.version || '') !== ex.version) throw new PluginError(400, `包里的版本是 ${manifest.version || '（没写）'}，索引说是 ${ex.version}`);
    if (opts.builtin) {
      if (!isBuiltinId(manifest.id)) throw new PluginError(400, `「${manifest.id}」不是这台 bridge 的内置功能`);
      return await placeOverride(kernel, root, manifest.id);
    }
    return await placePlugin(kernel, root, manifest.id);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

async function placePlugin(kernel, srcDir, id) {
  if (isBuiltinId(id)) throw new PluginError(409, `id「${id}」是内置功能的名字（内置功能的新版只能从插件市场装）`);
  const existing = kernel.get(id);
  if (existing && existing.source !== 'installed') throw new PluginError(409, `id「${id}」已被${existing.source === 'local' ? '本机开发目录' : '内置功能'}占用`);
  const dest = path.join(INSTALLED_PLUGINS_DIR, id);
  mkdirSync(INSTALLED_PLUGINS_DIR, { recursive: true });
  if (existing) {
    // 覆盖安装：换目录，再按新代码重新加载（热插件当场换上；要重启的插件新代码下次启动生效——
    // 内存里跑着的是已加载的旧模块，换掉磁盘上的文件不影响它）
    if (existsSync(dest)) moveToTrash(dest, id);
    renameSync(srcDir, dest);
    const e = entryOf(dest, 'installed');
    kernel.update(id, e);
    if (existing.restart) return { ...kernel.get(id), pendingRestart: true };
    return kernel.reload(id, e.load);
  }
  if (existsSync(dest)) moveToTrash(dest, id);
  renameSync(srcDir, dest);
  const e = entryOf(dest, 'installed');
  return kernel.register(e);
}

export async function uninstallPlugin(kernel, id) {
  const p = kernel.get(id);
  if (!p) throw new PluginError(404, '未找到插件「' + id + '」');
  if (p.source === 'local') return unlinkLocal(kernel, id);
  if (p.source === 'builtin' && existsSync(path.join(OVERRIDES_DIR, id))) { await restoreBuiltin(kernel, id); return { id, restored: true }; }
  if (p.source !== 'installed') throw new PluginError(400, '内置功能仅可停用，无法卸载');
  await kernel.unregister(id);
  const dir = path.join(INSTALLED_PLUGINS_DIR, id);
  if (existsSync(dir)) moveToTrash(dir, id);
  kernel.writeState((s) => { delete s.plugins[id]; if (s.sources) delete s.sources[id]; });
  return { id, removed: true };
}

// 登记本机开发目录：直接从那儿加载，改了代码点「重新加载」即生效（不用打包安装）。
export async function linkLocal(kernel, dir) {
  const abs = path.resolve(String(dir || ''));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new PluginError(400, '目录不存在：' + abs);
  const e = entryOf(abs, 'local');
  if (kernel.has(e.id)) throw new PluginError(409, `id「${e.id}」已有同名插件`);
  kernel.writeState((s) => { if (!s.local.some((p) => path.resolve(p) === abs)) s.local.push(abs); });
  return kernel.register(e);
}

export async function unlinkLocal(kernel, id) {
  const p = kernel.get(id);
  if (!p || p.source !== 'local') throw new PluginError(404, '「' + id + '」不是登记的本机目录');
  await kernel.unregister(id);
  kernel.writeState((s) => { s.local = s.local.filter((x) => path.resolve(x) !== path.resolve(p.dir)); delete s.plugins[id]; });
  return { id, removed: true };
}

// 重新加载：清单可能也改了（名字、配置 schema），一起重读。
export async function reloadPlugin(kernel, id) {
  const p = kernel.get(id);
  if (!p) throw new PluginError(404, '未找到插件「' + id + '」');
  if (p.source !== 'installed' && p.source !== 'local') throw new PluginError(400, '内置功能随 Bridge 更新，无需重新加载');
  const e = entryOf(p.dir, p.source);
  if (e.id !== id) throw new PluginError(400, `清单里的 id 改成了「${e.id}」——请先卸载再按新 id 装`);
  kernel.update(id, e);
  return kernel.reload(id, e.load);
}

export const pluginWebDir = (p) => (p && p.dir && (p.source === 'installed' || p.source === 'local' || (p.source === 'builtin' && p.extra?.override?.active)) ? path.join(p.dir, 'web') : null);
