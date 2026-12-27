// 模型中心的总览：把散在各处的模型来源摆到一张表上（只读视图，不带任何 Key）。
//   · 共用（模型中心自己的：Vertex + API 池服务）   registry.mjs
//   · 只在 Claude 的自定义服务                       claude-providers.mjs
//   · 只在 dimensio 的自定义服务                     dimensio 扩展读它的 providers.json（经 setDimensioProvidersReader 注入）
//   · 插件提供的                                     model-services.mjs
//   · Media Studio 的服务（v2）                      studio 扩展的 hub 桥（studio-link.mjs）；没装 / 没加载 = null
// Claude 订阅号池的账号与用量由前端直接打 /api/admin/claude-accounts(+/usage)。
import { listProviders, sharedProvidersView, HOST_OWNER } from '../claude-providers.mjs';
import { ownHubGate, ownKeysView } from '../own-keys.mjs';
import { modelServices } from '../model-services.mjs';
import { hostHub, HUB_PLUGIN } from './registry.mjs';
import { hostStudio, studioLink, fromStudioKind } from './studio-link.mjs';

let dimensioReader = null;
/** dimensio 扩展启动时注入：() => [{ id, name, protocol, host, models: 数量, shared }]。 */
export function setDimensioProvidersReader(fn) { dimensioReader = fn; }

let dimensioExporter = null;
/**
 * dimensio 扩展启动时注入：(id) => { name, protocol, baseUrl, authStyle, headers, models: [{ id, label, contextWindow, maxOutput, vision }],
 * defaultModel, key } | null —— 把管理员实例里一个自定义服务连 Key 一起读出来，供「改为共用」照抄（只在服务端内部流转，不下发）。
 */
export function setDimensioProviderExporter(fn) { dimensioExporter = fn; }
export function exportDimensioProvider(id) { return dimensioExporter ? dimensioExporter(id) : null; }

let codexHubProbe = null;
/**
 * codex 扩展启动时注入：() => boolean——它这一侧能接模型中心的模型（hub home 起得来、会读 modelServices('codex')）。
 * 没注入 = false：前端不给「Codex」这个去向，免得勾了却哪儿都不出现。
 */
export function setCodexHubProbe(fn) { codexHubProbe = typeof fn === 'function' ? fn : null; }
function codexHub() {
  try { return codexHubProbe ? codexHubProbe() === true : false; } catch (e) { console.error('[model-hub] codex 去向读不出来：', e?.message || e); return false; }
}

let agyHubProbe = null;
/**
 * agy 扩展启动时注入：() => boolean——它这一侧能接模型中心的模型（装了 agy、agent 开着，会读 modelServices('agy')）。
 * 没注入 = false：前端不给「Antigravity」这个去向。
 */
export function setAgyHubProbe(fn) { agyHubProbe = typeof fn === 'function' ? fn : null; }
function agyHub() {
  try { return agyHubProbe ? agyHubProbe() === true : false; } catch (e) { console.error('[model-hub] agy 去向读不出来：', e?.message || e); return false; }
}

const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
const count = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// Studio 里这几种方言要么用 Google 云凭据（vertex）、要么根本没有地址和 Key（local），抄不成模型中心的「地址 + Key」服务
const NOT_ADOPTABLE = new Set(['vertex', 'local']);
/** 桥给的一条 → StudioView（契约 §5.4）。种类换成模型中心的叫法（speech → voice）；不带 Key（桥本来也只给 keyTail，这里连它也不往外给）。 */
function studioView(p) {
  const kinds = { image: 0, video: 0, voice: 0, music: 0 };
  for (const [k, n] of Object.entries(p?.kinds || {})) { const hk = fromStudioKind(k); if (hk in kinds) kinds[hk] += count(n); }
  const managed = p?.managed === true;
  return {
    id: String(p?.id || ''), name: String(p?.name || ''), dialect: String(p?.dialect || ''), preset: String(p?.preset || ''),
    host: p?.host || host(p?.baseUrl), enabled: p?.enabled !== false, shared: p?.shared === true, hasKey: p?.hasKey === true,
    managed, hubRef: managed ? String(p?.hubRef || '') : '',
    kinds, models: count(p?.models),
    adoptable: !managed && !NOT_ADOPTABLE.has(p?.dialect) && p?.hasKey === true && !!p?.baseUrl,
    // 内置媒体服务（不是「地址 + Key」）：模型中心的 Vertex 卡 / 本机卡直接管，前端不单列成 Studio 服务
    builtin: !managed && NOT_ADOPTABLE.has(p?.dialect) ? String(p.dialect) : '',
  };
}

function readBuiltins() {
  try {
    const list = hostStudio.builtins();
    return Array.isArray(list) ? list.map((b) => ({ ...b, models: (b.models || []).map((m) => ({ ...m, kind: fromStudioKind(m.kind) })) })) : null;
  } catch (e) { console.error('[model-hub] Media Studio 的内置服务读不出来：', e?.message || e); return null; }
}

// Studio：没有桥 = null；读不出来 = [] + studioErr（不冒充「一个服务都没有」，前端照着提示）
function studioRows(link) {
  try {
    const list = link.list();
    if (list === null) return { studio: null };
    if (!Array.isArray(list)) throw new Error('返回的不是列表');
    return { studio: list.map(studioView) };
  } catch (e) {
    console.error('[model-hub] Media Studio 的服务读不出来：', e?.message || e);
    return { studio: [], studioErr: '无法读取 Media Studio 的服务列表，详情请查看服务器日志' };
  }
}
const claudeRow = (p) => {
  const n = p.models.filter((m) => m.enabled && m.kind !== 'other').length;
  return {
    id: p.id, name: p.name, note: p.note || '', preset: p.preset || '', protocol: p.protocol, host: host(p.baseUrl), enabled: p.enabled !== false,
    shown: p.showInPicker !== false, shared: p.shared === true, hasKey: p.hasKey || p.authStyle === 'none', models: n, kinds: { text: n },
  };
};

/**
 * 成员自己的模型中心。形状同管理员的总览，少几块：没有 Vertex、内置媒体服务、插件与全局开关；去向没有 Antigravity，Codex 要他用得上才有。
 * own = 现在能不能用（own-keys.mjs）：不能用时服务照列，只能删。shared = 管理员共享给他的（只读，不给地址）。
 */
export function memberOverview(hub) {
  const owner = hub.owner, services = hub.listHubServices(), done = hub.migratedOf('claude');
  const moved = (id) => services.some((s) => s.id === done[id]);   // 并过去的那个服务还在才不单列
  return {
    v: 2, member: true, own: ownKeysView(owner, ownHubGate), max: hub.maxServices,
    claudeGemini: true, dimensioNative: false, prefs: null, codexHub: codexHub() && hub.codexHere(), agyHub: false, vertex: null, builtins: null, plugins: [],
    dimensio: hub.dimensioHere() ? [] : null,   // null = 他用不上 dimensio：不出这个去向。他在 dimensio 里自己填的服务留在那边管
    services,
    claude: listProviders(owner).filter((p) => !moved(p.id)).map(claudeRow),
    shared: sharedProvidersView(owner),
    ...studioRows(studioLink(owner)),
  };
}

export function hubOverview() {
  const { listHubServices, vertexView, hubFlag, hubPrefs, migratedOf } = hostHub;
  let dimensio = null;
  try {
    const list = dimensioReader ? dimensioReader() : null;
    // 自定义服务都是文本模型（媒体模型在 Media Studio）：种类计数只有 text 一项，和 Claude 那栏对齐
    // 已经并进模型中心的（迁移台账里有）不再单列：原件只是留着给老会话用
    const done = migratedOf('dimensio');
    dimensio = Array.isArray(list) ? list.filter((p) => !done[p?.id] && !p?.hubRef).map((p) => ({ ...p, kinds: { text: count(p?.models) } })) : null;
  } catch (e) { console.error('[model-hub] dimensio 服务读不出来：', e?.message || e); }
  const { studio, studioErr = '' } = studioRows(hostStudio);
  const doneClaude = migratedOf('claude');
  return {
    v: 2,
    // Claude 的本机代理会翻译 Gemini 原生协议（2026-11-13）：前端据此放开「Gemini 协议的服务给 Claude」；老服务端没有这一项
    claudeGemini: true,
    // dimensio 自带适配的厂商已经交给模型中心（它们是普通的模型中心服务了）：前端不再单列「dimensio 内置厂商」
    dimensioNative: hubFlag('dimensioNative'),
    // 用户能改的开关（registry HUB_PREFS）：agentMediaConfig = 允许 AI 配置媒体接口
    prefs: hubPrefs(),
    // codex 这一侧接得上模型中心：前端据此给文本模型多一个「Codex」去向
    codexHub: codexHub(),
    // agy 这一侧接得上模型中心：文本模型多一个「Antigravity」去向
    agyHub: agyHub(),
    vertex: vertexView(),
    services: listHubServices(),
    // 已经并进模型中心的 Claude 服务不再单列（原服务藏在菜单外、老会话照常能跑）
    claude: listProviders(HOST_OWNER).filter((p) => !doneClaude[p.id]).map(claudeRow),
    dimensio,   // null = 这台服务器没开 dimensio
    studio,     // null = 这台服务器没开 Media Studio；managed 的属于对应的模型中心服务（前端不单列）
    builtins: readBuiltins(),   // Studio 的内置媒体服务（Vertex / 本机）明细：模型中心的 Vertex 卡、本机卡直接改它们；null = 没开 Studio
    ...(studioErr ? { studioErr } : {}),
    plugins: modelServices().filter((s) => s.plugin !== HUB_PLUGIN).map((s) => ({
      // pluginId（12-04）：前端据此打开提供它的插件的面板（插件有面板时整行可点）
      id: s.key, name: s.name, plugin: s.pluginName, pluginId: s.plugin, protocol: s.protocol, agents: s.agents, models: s.models.length,
      // 接管 Media Studio 本机图像模型的服务（takeover.studio，第二轮）：agents 是 []，去向显示成 Media Studio、数的是图像模型
      ...(s.takeover?.studio ? { agents: ['studio'], kinds: { image: s.models.length } } : {}),
    })),
  };
}
