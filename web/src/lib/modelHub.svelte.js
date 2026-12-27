// 模型中心的前端数据面。模型中心是「模型从哪来」的唯一管理入口：
//   管理员：/api/model-hub 的总览——模型中心自己的服务（文本给 Claude / dimensio、媒体给 Media Studio）、Vertex、
//           老的三套（Claude 专用服务、dimensio 自建服务、Studio 自己的服务）与插件提供的；
//           Claude 订阅号池沿用 agentSettings（ags），dimensio 内置厂商的 Key 沿用 dimensioSettings（ds）。
//   成员：  同一个接口给的是他自己那一份（hub.member）：服务、去向只有他自己的，没有 Vertex、ChatGPT 订阅、插件和「与成员共享」。
//           要服务器启用成员沙箱才给用（hub.own 写明原因）；没放行又没存过服务时 hub.ok 为假，界面只剩他的 Claude 服务
//           （claudeProviders 的 cp）与管理员共享给他的——和连着老服务端时一样。
// v2 起首页是设置里的一个分区（model-hub，HubHome 渲染），添加 / 详情 / 老编辑器是挂在 App 根上的浮层（hubUi.sheet，
// HubOverlays 渲染）——设置、dimensio 的「模型服务」面板、Studio 的托管服务行都经 openHubSheet / openModelHub 唤起。
// 后端：src/routes/model-hub.mjs。
import { api } from './api.js';
import { asked } from './latestRead.js';
import { me } from './state.svelte.js';
import { busOn } from './bus.js';
import { cp, cpSummaryText } from './claudeProviders.svelte.js';
import { openSettingsFromChat } from './settingsNav.svelte.js';
import { t, tr } from './i18n.js';
import { recall, remember } from './lastKnown.js';
import { onWhoChange } from './whoChange.svelte.js';

const HUB_KEYS = ['ok', 'member', 'own', 'max', 'v2', 'studioErr', 'vertex', 'services', 'claude', 'dimensio', 'studio', 'plugins', 'claudeGemini', 'codexHub', 'agyHub', 'prefs', 'builtins'];
const blank = () => ({
  ok: false,        // 拿到过总览，而且有东西可看（成员那份没放行、又没存过服务时为假）：设置入口与首页看它
  known: false,     // 问过、或有上次的快照：成员据此分清「还没问」与「没有」
  member: false,    // 看到的是成员自己那一份
  own: null,        // 成员：这一份现在给不给用 { ok, why, text }（why 见 src/runtime/own-keys.mjs）；管理员恒为 null
  max: 0,           // 成员：最多几个服务
  v2: false,        // 服务端是 v2（有识别 / 目录 / 按模型分去向）。ok 而非 v2 = 新前端连着老服务端：只能看、启停，见 hubLegacy()
  loading: false,
  err: '',
  studioErr: '',    // v2 服务端读不出 Studio 的服务列表时给的一句人话（这时 studio 是空数组，不代表真的一个都没有）
  vertex: null,     // { enabled, agents, members, models: [id], location, configured, known: [{id,label}], published }
  services: [],     // 模型中心服务（ServiceView：线路带 hasKey / keyTail / state，不带 Key；models 各带 kind / agents）
  claude: [],       // 只在 Claude 的自定义服务（只读摘要，带 kinds）
  dimensio: null,   // 只在 dimensio 的自定义服务；null = 这台服务器没开 dimensio
  studio: null,     // Studio 自己的服务（StudioView）；null = 没装 studio 扩展。managed 的属于某个模型中心服务，首页不单列
  plugins: [],      // 插件提供的
  claudeGemini: false, // 服务端的 Claude 认得 Gemini 原生协议（v7.82 起）；老服务端 = false，Gemini 协议的服务照旧不给 Claude
  codexHub: false, // 服务端的 codex 能用模型中心的文本模型（总览带 codexHub: true）；false = 不出 Codex 去向
  agyHub: false,   // 服务端的 agy 能用模型中心的文本模型（总览带 agyHub: true）；false = 不出 Antigravity 去向
  prefs: null,      // 模型中心的开关 { agentMediaConfig }；null = 老服务端没有（界面不出这一组）
  builtins: null,   // Studio 的内置媒体服务（Vertex / 本机）：[{ id, name, dialect, enabled, shared, models:[{ id, label, kind, enabled }] }]；null = 没开 Studio / 老服务端
});
// 上次拉到的总览（lib/lastKnown）：冷开设置时根页就有「模型中心」这一行，进来第一帧就是整张列表
export const hub = $state({ ...blank(), ...hubSnap(recall('hub')) });
function hubSnap(o) {
  if (!o || typeof o !== 'object' || (!o.ok && !o.member)) return {};
  const r = { known: true };
  for (const k of HUB_KEYS) if (k in o) r[k] = o[k];
  return r;
}

/**
 * 当前打开的浮层（HubOverlays 按它渲染；null = 没开）：
 *   { type:'service', id } | { type:'service', add:true }    模型中心服务的详情 / 添加（HubService）
 *   { type:'vertex' }                                         Vertex 上游（HubVertex）
 *   { type:'claude', id } | { type:'claude', presets:true }   Claude 专用服务的编辑器 / 预设选择
 *   { type:'dkey', vendor:{ id, name, hasKey } }              dimensio 内置厂商的 Key
 *   { type:'studio', initial }                                 Studio 的服务管理器（MediaProviderManager）：只剩成员 / 老服务端用
 *   { type:'builtin', id }                                     Studio 的内置媒体服务（本机图像模型，HubBuiltin）
 */
// look：新设置外壳开着，浮层跟着用多孔桥的样子（components/modelhub/look.css）
export const hubUi = $state({ sheet: null, look: false });

const SHEET_TYPES = new Set(['service', 'vertex', 'claude', 'dkey', 'studio', 'builtin', 'search-edit', 'search-add', 'search-agent', 'search-budget', 'search-sim']);
/** 这一份现在能不能改：管理员恒可以，成员要看放没放行。 */
export const hubOpen = () => hub.ok && (!hub.member || hub.own?.ok === true);
export const hubFull = () => hub.member && hub.max > 0 && hub.services.length >= hub.max;
// 成员能开的只有自己的服务，各看各的放没放行：Claude 与 Media Studio 里自己填的看 cp.own，模型中心的看 hubOpen()；其余浮层背后的接口只给服务器管理员
const memberSheet = (type) => (type === 'claude' || type === 'studio' ? cp.own?.ok !== false : type === 'service' && hub.member && hubOpen());

/**
 * 新前端连着老服务端（离线 apk 比服务器新）：总览拿得到，但没有识别 / 目录 / 按模型分去向这些接口。
 * 这时首页只读 + 启停，添加服务与服务详情都不开（开了是一屏 404）。总览还没拉到时不算（不知道是哪一版）。
 */
export const hubLegacy = () => hub.ok && !hub.v2;

/**
 * 首页「改为共用」之后模型给谁——确认框按它措辞，必须和后端 adopt（src/routes/model-hub.mjs）实际做的一致：
 *   'both'    Claude / dimensio 的服务照抄成模型中心服务，文本模型两边都给
 *   'origin'  照抄过去仍只有原来那一边能选：Gemini 接口的服务给不了 Claude（老服务端）；这台服务器没开 dimensio（hub.dimensio 为 null）
 *   'studio'  Studio 的服务原地托管，媒体模型不动
 * from：'claude' | 'dimensio' | 'studio'；proto：原服务的接口协议（只有 dimensio 的服务可能是 gemini）。
 */
export function adoptReach(from, proto = '') {
  if (from === 'studio') return 'studio';
  if (from === 'dimensio') return proto === 'gemini' && !hub.claudeGemini ? 'origin' : 'both';
  return hub.dimensio ? 'both' : 'origin';
}

/** 打开一个浮层；已开着别的就直接换过去（HubOverlays 按 type + id 换内容）。返回是否打开了。 */
export function openHubSheet(sheet) {
  if (!sheet || typeof sheet !== 'object' || !SHEET_TYPES.has(sheet.type)) return false;
  if (me.kind !== 'admin' && !(me.kind === 'user' && memberSheet(sheet.type))) return false;
  // 老服务端没有服务浮层要的接口：如实回 false，调用方各自降级（首页弹一句提示，dimensio 的「模型服务」退回它自己的表单）
  if (sheet.type === 'service' && hubLegacy()) return false;
  // 拷一份：调用方手里的对象（比如总览里的一行）以后被重拉替换时，浮层不跟着变
  hubUi.sheet = { ...sheet };
  return true;
}
export function closeHubSheet() { hubUi.sheet = null; }

/** 身份会在运行时变（切服务器、换号），所以是函数而不是常量。 */
export const canOpenModelHub = () => me.kind === 'admin' || me.kind === 'user';

/**
 * 外部入口（dimensio 的「模型服务」面板、聊天里的「去配置」等）：
 *   'add'        → 直接开添加：模型中心的添加流程；成员没有自己那一份时，开 Claude 专用服务的预设选择
 *   sheet 对象   → 原样交给 openHubSheet
 *   其余 / null  → 打开设置的「模型中心」分区（分屏格里托宿主页开；独立窗口没有设置页 → 返回 false）
 */
export function openModelHub(start = null, opts = null) {
  if (!canOpenModelHub()) return false;
  if (start && typeof start === 'object') return openHubSheet(start);
  // opts.from（{ x, y, w, h, r }）：发起它的那块小面板，服务浮层从它原地长出来（只有服务浮层认，别的浮层照旧）
  const from = opts && opts.from && typeof opts.from === 'object' ? { ...opts.from } : null;
  if (start === 'add') return openHubSheet(me.kind === 'admin' || (hub.member && hubOpen()) ? { type: 'service', add: true, ...(from ? { from } : {}) } : { type: 'claude', presets: true });
  return openSettingsFromChat('model-hub');
}

const msg = (e) => tr((e && e.body && (e.body.error || (typeof e.body === 'string' ? e.body : ''))) || (e && e.message) || String(e));
// 网络层抛出来的原始错误（断网、跨域、超时）没有 status，消息是浏览器的英文——换成人话
function human(e) {
  if (e && !e.status && !e.body && (e.name === 'TypeError' || e.name === 'AbortError')) return t('无法连接服务器');
  // 403 而服务端没给原因（反代拦下的、老服务端）：别把「Forbidden」原样亮给用户
  if (e && e.status === 403 && !(e.body && e.body.error)) return t('没有权限');
  // 网关（隧道 / 反代）替服务器答的 5xx 是一整页 HTML，截 200 字亮出来只会是一串标签
  if (e && typeof e.body === 'string' && /^\s*</.test(e.body)) return t('服务器响应异常（HTTP {s}）', { s: e.status });
  return msg(e);
}

function adopt(r) {
  hub.vertex = r.vertex || null;
  hub.services = Array.isArray(r.services) ? r.services : [];
  hub.claude = Array.isArray(r.claude) ? r.claude : [];
  hub.dimensio = Array.isArray(r.dimensio) ? r.dimensio : null;
  hub.studio = Array.isArray(r.studio) ? r.studio : null;
  hub.plugins = Array.isArray(r.plugins) ? r.plugins : [];
  hub.builtins = Array.isArray(r.builtins) ? r.builtins : null;
  hub.claudeGemini = r.claudeGemini === true;
  // codex 这一侧接得上模型中心（扩展装了、能读模型中心给它的服务）：文本模型多一个 Codex 去向；老服务端没有这个键
  hub.codexHub = r.codexHub === true;
  // agy 这一侧接得上模型中心（装了 agy、agent 开着）：文本模型多一个 Antigravity 去向；老服务端没有这个键
  hub.agyHub = r.agyHub === true;
  hub.prefs = r.prefs && typeof r.prefs === 'object' ? { ...r.prefs } : null;
  // v2 的总览带 v: 2；'studio' in r 是给没带 v 的 v2 留的口子（它总会序列化 studio 键，没装扩展也是 null）。
  // 老服务端（v1）两样都没有
  hub.v2 = r.v >= 2 || 'studio' in r;
  hub.studioErr = typeof r.studioErr === 'string' ? r.studioErr : '';
  hub.member = r.member === true;
  hub.own = hub.member && r.own && typeof r.own === 'object' ? { ok: r.own.ok === true, why: r.own.why || '', text: r.own.text || '', boxed: r.own.boxed === true } : null;
  hub.max = hub.member && r.max > 0 ? r.max : 0;
  hub.ok = !hub.member || hub.own?.ok === true || hub.services.length > 0;
  hub.known = true;
  remember('hub', hubSnap(hub));
}

let pending = null;
let queued = null;
let turn = 0;   // 换过几次登录的人：上一个人的请求晚到了，不拿来画
onWhoChange(() => hub.known || !!pending, () => { turn++; pending = queued = null; Object.assign(hub, blank()); hubUi.sheet = null; }, () => loadHub());
/**
 * 拉总览。访客、老服务端（对成员回 403，更老的 404）→ 静默，hub.ok 保持 false，界面不出入口。
 * force：写操作之后用——正在拉的那次可能是写之前发出去的，结果是旧的，所以排一次「它完了再拉」（多个写合并成一次）。
 */
export function loadHub(force = false) {
  if (!canOpenModelHub()) return Promise.resolve();
  if (pending) {
    if (!force) return pending;
    return (queued ||= pending.then(() => { queued = null; return loadHub(); }));
  }
  hub.loading = true;
  const mine = turn;
  const p = pending = asked(api.get('/api/model-hub'))
    // 后面还排着一次的，这次多半是写入之前发出的：不拿它盖住刚写成的
    .then((r) => { if (mine !== turn || (queued && hub.ok)) return; adopt(r || {}); hub.err = ''; })
    // 401 / 403 / 404 = 没有这个入口了（换了身份、换了服务器）：上一次留下的报错也一并清掉，别让界面停在一条过期的错误上
    .catch((e) => { if (mine !== turn) return; if (e && [401, 403, 404].includes(e.status)) { hub.ok = hub.member = false; hub.own = null; hub.known = true; hub.err = ''; remember('hub', null); } else hub.err = human(e); })
    .finally(() => { if (pending === p) { hub.loading = false; pending = null; } });
  return p;
}

// 成员：别的设备改了、服主开关了成员沙箱或自带 Key；还没交过来的 Claude / Studio 服务也列在同一张表里，那两边变了一起跟上。读过一次的才重拉
busOn((ev) => { if (hub.known && (ev?.type === 'model-hub' || (hub.member && /^(claude|studio)\.providers$/.test(ev?.type || '')))) loadHub(true); });

async function call(fn) {
  let r;
  try { r = await fn(); } catch (e) { throw new Error(human(e)); }
  if (r && r.error) throw new Error(r.error);
  return r || {};
}
const path = (p) => '/api/model-hub/' + String(p || '').replace(/^\/+/, '');

/** 写操作：成功后重拉总览；失败抛带人话的 Error。 */
export async function hubPost(p, body) {
  const r = await call(() => api.post(path(p), body || {}));
  await loadHub(true);
  return r;
}
/** 删成员自己的一个媒体服务（存在 Media Studio 那边）：服务器停用了自带 Key 时，首页上只剩这一件事可做。 */
export async function dropStudioService(id) { await call(() => api.post('/api/studio/providers/delete', { id })); await loadHub(true); }
/** 只问不改（识别、测试线路、拉模型列表）。 */
export const hubAsk = (p, body) => call(() => api.post(path(p), body || {}));
/** GET /api/model-hub/<path>（如 'catalog?id=h-…'）。 */
export const hubGet = (p) => call(() => api.get(path(p)));

/** 改模型中心的开关（{ agentMediaConfig: true }）：成功后重拉总览；失败抛带人话的 Error。 */
export const setHubPrefs = (patch) => hubPost('prefs', patch);

// —— 媒体模型的调用配置（Media Studio 的模型配置层：参数覆盖、调用配方、预演、试跑）——
// 键 = '<Studio 服务 id>/<模型 id>'：模型中心服务托管到 Studio 后，服务视图的 media.providerId 就是 Studio 服务 id
/** 一个模型的配置视图（基础卡、生效卡、覆盖、配方、示例）。 */
export const mediaConfigGet = (key) => call(() => api.get('/api/studio/model-config?key=' + encodeURIComponent(key))).then((r) => r.config);
/** 这个 Studio 服务里哪些模型配过：{ 模型 id: { over?, recipe? } }。 */
export const mediaConfigList = (pid) => call(() => api.get('/api/studio/model-config?provider=' + encodeURIComponent(pid))).then((r) => r.configs || {});
/** 写配置：{ key, over?, recipe? }（null = 删掉）→ { config, warnings }。 */
export const mediaConfigSet = (body) => call(() => api.post('/api/studio/model-config', body));
/** 预演（dry:true，不花钱）/ 试跑（dry:false，回 { job }）。 */
export const mediaTrial = (body) => call(() => api.post('/api/studio/model-trial', body));
/** 试跑的记录 { job, trace, done }。 */
export const mediaTrialResult = (jobId) => call(() => api.get('/api/studio/model-trial?job=' + encodeURIComponent(jobId)));

export const KINDS = ['text', 'image', 'video', 'voice', 'music'];
/** 种类的中文名（用时套 tr()：tr(KIND_NAME[k])；要静态收词的地方直接写字面的 t('文本') 等，五个词都在字典里）。 */
export const KIND_NAME = { text: '文本', image: '图像', video: '视频', voice: '配音', music: '音乐' }; // i18n-ignore 这里是键表，显示时才翻
export const AGENT_NAME = { claude: 'Claude', dimensio: 'dimensio', codex: 'Codex', agy: 'Antigravity', studio: 'Media Studio' };
export const PROTO_NAME = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' };

/**
 * 按种类数已添加的模型 → { text: n, image: n, … }（没有的种类不出键）。
 * 不带 kind 的按文本算：老服务端（v1）的模型都是文本、没有这个字段；v2 已添加的模型 kind 一定在 KINDS 里。
 */
export function kindTally(models) {
  const c = {};
  for (const m of Array.isArray(models) ? models : []) {
    if (!m) continue;
    const k = m.kind ?? 'text';
    if (KINDS.includes(k)) c[k] = (c[k] || 0) + 1;
  }
  return c;
}

/** 设置入口行的一句话摘要。 */
export function hubSummaryText() {
  if (!hub.ok) return cpSummaryText() || '';
  const own = hub.services.length + (hub.vertex && hub.vertex.configured ? 1 : 0);
  const legacy = hub.claude.length + (hub.dimensio ? hub.dimensio.length : 0)
    + (hub.studio ? hub.studio.filter((s) => !s.managed).length : 0);
  const n = own + legacy;
  if (!n) return '';
  return t('{n} 个模型服务', { n });
}

/** 线路现在的状态文字：'' = 正常。 */
export function lineNote(l, now = Date.now()) {
  if (!l.enabled) return t('已停用');
  if (!l.hasKey) return t('缺少 Key');
  const st = l.state || {};
  if (st.coolUntil > now) {
    const m = Math.max(1, Math.round((st.coolUntil - now) / 60000));
    // coolWhy 是服务端写的中文短语（Key 无效 / 限额 / 连不上…），属于运行时文案：走 tr()，静态检查不收它
    return t('{why}，约 {m} 分钟后重试', { why: st.coolWhy ? tr(st.coolWhy) : t('冷却中'), m });
  }
  return '';
}
export const coolingCount = (s, now = Date.now()) => (s.lines || []).filter((l) => l.enabled && (l.state?.coolUntil || 0) > now).length;
