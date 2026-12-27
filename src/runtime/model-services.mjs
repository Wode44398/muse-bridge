// 插件提供的模型服务（2026-11-01，维护者：把 Gemini 网页版反代做成插件，勾选哪些 agent 能用）。
//
// 插件用 ctx.models.provide(spec) 登记一个模型服务（兼容 Anthropic Messages 或 OpenAI Chat Completions 的端点 + 一组模型），
// 按 spec.agents 注进各个 agent 的模型列表：
//   claude    → claude-providers.mjs 把它并进主机（和勾了 members 时的成员）能用的服务，会话模型 id 照旧是 custom:<服务>:<模型>，
//               走同一个本机代理；设置里的「模型服务」编辑器看不到也改不了它（由插件管）。
//   dimensio  → dimensio 扩展把它写进管理员实例的 custom-providers/plugin-providers.json（harness/server/custom-providers.ts 读），
//               「模型服务」里出现一张由插件管理的卡（只能用、不能改）；勾了 members 的成员实例也读得到。
//   agy       → agy 扩展把模型塞进 agy 自己拉的模型目录（modules/agy/server/byok/），agy 发来的请求在 bridge 里翻译后打到这里的 baseUrl；
//               勾了 members 的成员进程也看得到。
// 插件停用 / 改配置 / 重载时自动撤掉。这里只管登记与通知，各 agent 怎么接由它们自己订阅（onModelServicesChange）。
//
// spec（公共接口，见手册 plugins 章「给 agent 提供模型」，只做加法）：
//   id          插件内唯一，缺省 'default'（小写字母数字连字符）
//   name        显示名（≤40）
//   protocol    'anthropic' | 'openai' | 'gemini'（gemini = Google 原生 generateContent；2026-11-13 起 Claude 的本机代理也会翻译它）
//   baseUrl     端点根地址（http / https；插件是主机装的，本机地址也行）
//   apiKey      可选；authStyle 'x-api-key' | 'bearer' | 'goog' | 'none'（缺省：有 key 按协议，没有 = none）；headers [{ name, value }]
//   agents      ['claude', 'dimensio', 'codex', 'agy'] 的子集（缺省给 claude 与 dimensio；codex 只认 Responses 协议，带了 responsesUrl 或是 openai 协议（网关自动给，见下）才留得下）
//   responsesUrl 可选：同一个服务的 OpenAI Responses 端点根地址（Codex 的 provider base_url 填它，Codex 自己在后面拼 /responses）。
//               模型中心的服务都带（指向网关的 responses 段，网关按需转成 Chat Completions / Anthropic Messages）
//   members     true = 多用户服务端的成员也能用（缺省只给服务器主机）
//   models      [{ id, label?, agents?, contextWindow?, maxOutput?, vision?, thinking?, efforts?: [{ id, name, value }], effortDefault?, alwaysThinks?, cacheTtl? }]
//               models[i].cacheTtl（2026-11-14）：提示缓存多久变冷（分钟；0 = 不缓存 / 不提示）。不给 = 各 agent 按 model-knowledge/cache-ttl.mjs 自己算
//               models[i].agents（2026-11-10 模型中心 v2）：这个模型给哪些 agent，取与服务级 agents 的交集；
//               不传 = 跟服务级。某个 agent 下一个模型都没有时，那一侧整条服务不出现（modelServices(agent) 过滤）。
//   native      可选（模型中心用）：{ vendor, key, baseUrl? }——这个服务就是 dimensio 自带专门适配的那家厂商（vendor = 它的厂商 id）。
//               dimensio 扩展不把它登记成一张新卡，而是让那家厂商用这把 Key（和地址）；别的 agent 不看这个字段。
//   logo        可选：品牌标的键（如 openrouter、deepseek-color），dimensio 的「模型服务」卡片据此画标
//   defaultModel、timeoutSec、retries?（失败重试 0–5）、compat（Claude 代理的兼容开关：promptCaching / stripBetas / slimBody / stripThinkingHistory / replayReasoning / maxTokensField；
//               dimensio 认其中的 promptCaching / replayReasoning / maxTokensField）
//   models[i].params（2026-11-15）：调用参数 { maxTokens, temperature, topP, topK, thinking, thinkingBudget, stop, extraBody }，形状同 Claude 外接服务的模型级 params
// —— 12-04 本机模型插件（只做加法）——
//   codex 自动接入：protocol 'openai'、没给 responsesUrl、agents 里有 codex 的插件服务，由模型网关代出一个 Responses 端点
//               （registry 经 setAutoResponsesUrl 注入；网关起来之前登记的，注入时重算一遍）。不满足的照旧去掉 codex。
//   takeover    可选：{ <agent>: '<内置厂商 id>' }——这个服务接替某个 agent 的内置厂商（如 { dimensio: 'local' }：dimensio 里
//               选着旧「本机模型」的会话改走它）。键限 TAKEOVER_KEYS（四个 agent + studio），值限小写字母（≤32）。
//               studio（第二轮）：{ studio: 'local' } = 接管 Media Studio 的本机图像模型（local 方言），Studio 按 takeoverService 找它、
//               把生成与状态改发到这个服务的 baseUrl。studio 不是 agent（不进 MODEL_AGENTS）：这类服务常是 agents: []，各 agent 自然滤掉。
//   models[i].local   布尔：本机显卡上跑的（不计费、同一时间只跑一个）；各 agent 的子 agent 调用策略据此记成本 0
//   models[i].loaded  布尔：此刻已加载（插件状态变了 svc.update）；local 且 loaded === false 的不派给子 agent
//   models[i].aliases 旧 id（≤8 个，小写字母数字 . _ -，≤64）：接替旧会话时按它认型号
import { createHash } from 'node:crypto';
import { HOST_OWNER } from './principal.mjs';

export const MODEL_AGENTS = Object.freeze(['claude', 'dimensio', 'codex', 'agy']);
// 不点名时给的去向：插件与老数据只知道这两家，codex、agy 要明确勾（codex 只走 Responses，见 responsesUrl）
export const DEFAULT_MODEL_AGENTS = Object.freeze(['claude', 'dimensio']);
// takeover 认的键：四个 agent + Media Studio（studio 不是 agent，只在接管内置厂商时出现）
export const TAKEOVER_KEYS = Object.freeze([...MODEL_AGENTS, 'studio']);
const SID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const LOGO_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;   // 品牌标的键（web/src/lib/brandLogos.js 里的文件基名）
const MODEL_ID_RE = /^[^\s\u0000-\u001f]{1,200}$/;
const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TAKEOVER_RE = /^[a-z]{1,32}$/;

// 插件服务的 Responses 端点（registry 注入：(插件, 服务 id) → 网关地址 | ''）。不在这里 import 网关，免得循环依赖
let autoResponses = null;
/** 注入 / 换掉自动 Responses 地址的算法，并对已登记的服务全部重算一遍（网关起来前登记的这时补上 codex）。 */
export function setAutoResponsesUrl(fn) {
  autoResponses = typeof fn === 'function' ? fn : null;
  let any = false;
  for (const e of entries.values()) {
    try {
      const next = normalize(e.plugin, e.pluginName, e.raw);
      if (JSON.stringify(next) === JSON.stringify(e.cur)) continue;
      e.cur = next; services.set(next.key, next); any = true;
    } catch (err) { console.error('[model-services] 重算 Responses 地址失败：', err?.message || err); }
  }
  if (any) bump();
}

const services = new Map();   // `${插件}/${sid}` → 规范化后的记录
// 成员自己那份模型中心发布的，单放一边：下面取服务的函数一概不带它们，只有点名要某个成员的 ownModelServices 才给——
// 哪一处忘了分人，漏掉的是他自己看不到，不会是别人看到了
const owned = new Map();      // owner → Map(同一种键 → 记录)
const entries = new Map();    // 同一个键 → { plugin, pluginName, raw（插件给的原始 spec）, cur }：注入 Responses 地址时据此重算
let rev = 0;
const listeners = new Set();

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const httpUrl = (v) => {
  try { const u = new URL(String(v || '')); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString().replace(/\/+$/, '') : ''; } catch { return ''; }
};
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');

/** 服务的稳定短哈希（各 agent 据此造自己的服务 id：同一个插件服务每次启动 id 不变，会话里记着的模型照样认得）。 */
export const serviceHash = (plugin, sid, len) => createHash('sha1').update(`plugin:${plugin}/${sid}`).digest('hex').slice(0, len);

function normalize(plugin, pluginName, spec) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const sid = s.id == null ? 'default' : String(s.id);
  if (!SID_RE.test(sid)) throw bad(`模型服务 id「${sid}」不合法（小写字母、数字、连字符，≤32）`);
  const protocol = s.protocol === 'openai' ? 'openai' : s.protocol === 'gemini' ? 'gemini' : s.protocol === 'anthropic' || s.protocol == null ? 'anthropic' : null;
  if (!protocol) throw bad('protocol 只能是 anthropic、openai 或 gemini');
  let baseUrl = '';
  try {
    const u = new URL(String(s.baseUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw 0;
    baseUrl = u.toString().replace(/\/+$/, '');
  } catch { throw bad('baseUrl 要是 http(s) 地址'); }
  const apiKey = typeof s.apiKey === 'string' ? s.apiKey.trim().slice(0, 4000) : '';
  const authStyle = ['x-api-key', 'bearer', 'goog', 'none'].includes(s.authStyle) ? s.authStyle : apiKey ? (protocol === 'openai' ? 'bearer' : protocol === 'gemini' ? 'goog' : 'x-api-key') : 'none';
  const headers = (Array.isArray(s.headers) ? s.headers : [])
    .filter((h) => h && typeof h.name === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(h.name) && typeof h.value === 'string')
    .slice(0, 20).map((h) => ({ name: h.name, value: h.value.slice(0, 2000) }));
  const wanted = Array.isArray(s.agents) ? MODEL_AGENTS.filter((a) => s.agents.includes(a)) : [...DEFAULT_MODEL_AGENTS];
  // 没给 Responses 地址的 OpenAI 协议服务：点了 codex 就由网关代出一个（模型中心自己的服务给了地址，不走这条）
  let responsesUrl = httpUrl(s.responsesUrl);
  let autoUrl = false;
  if (!responsesUrl && protocol === 'openai' && wanted.includes('codex') && autoResponses) {
    try { responsesUrl = httpUrl(autoResponses(plugin, sid)); autoUrl = !!responsesUrl; } catch { responsesUrl = ''; }
  }
  const agents = wanted.filter((a) => a !== 'codex' || !!responsesUrl);
  const seen = new Set();
  const models = [];
  for (const m of Array.isArray(s.models) ? s.models : []) {
    const id = typeof m === 'string' ? m.trim() : typeof m?.id === 'string' ? m.id.trim() : '';
    if (!MODEL_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    // 只有显式给了 agents 的模型才带这个字段：老插件不传时记录逐字段和以前一样（各 agent 读到的形状不变）
    if (typeof m === 'string') models.push({ id });
    else {
      const { agents: _drop, local: _l, loaded: _ld, aliases: _al, ...rest } = m;
      models.push({
        ...rest, id,
        ...(Array.isArray(m.agents) ? { agents: agents.filter((a) => m.agents.includes(a)) } : {}),
        // 本机模型的三个字段：给了才带（老插件拿到的形状不变）
        ...(typeof m.local === 'boolean' ? { local: m.local } : {}),
        ...(typeof m.loaded === 'boolean' ? { loaded: m.loaded } : {}),
        ...(Array.isArray(m.aliases) ? { aliases: cleanAliases(m.aliases, id) } : {}),
      });
    }
    if (models.length >= 100) break;
  }
  if (!models.length) throw bad('models 至少要有一个模型');
  const defaultModel = models.some((m) => m.id === s.defaultModel) ? s.defaultModel : models[0].id;
  const nv = s.native && typeof s.native === 'object' ? s.native : null;
  const native = nv && typeof nv.vendor === 'string' && /^[a-z]{2,16}$/.test(nv.vendor) && typeof nv.key === 'string' && nv.key.trim() && agents.includes('dimensio')
    ? { vendor: nv.vendor, key: nv.key.trim().slice(0, 4000), baseUrl: typeof nv.baseUrl === 'string' && /^https?:\/\//i.test(nv.baseUrl) ? nv.baseUrl.replace(/\/+$/, '').slice(0, 500) : '' }
    : null;
  const takeover = cleanTakeover(s.takeover);
  return {
    key: `${plugin}/${sid}`, plugin, pluginName: str(pluginName, 40) || plugin, sid,
    name: str(s.name, 40) || str(pluginName, 40) || plugin,
    protocol, baseUrl, ...(responsesUrl ? { responsesUrl } : {}), ...(autoUrl ? { autoResponses: true } : {}),
    apiKey, authStyle, headers, agents, members: s.members === true,
    ...(takeover ? { takeover } : {}),
    models, defaultModel,
    logo: typeof s.logo === 'string' && LOGO_RE.test(s.logo) ? s.logo : '',
    ...(native ? { native } : {}),
    // 请求实际发到的上游主机（模型中心给的；baseUrl 是本机网关时靠它认官方 Anthropic / OpenRouter）
    ...(typeof s.upstream === 'string' && /^[a-z0-9.-]{1,253}$/.test(s.upstream) ? { upstream: s.upstream } : {}),
    // 真实的接口地址（只有成员自己那份模型中心给）：子 agent 调用策略按它认套餐
    ...(typeof s.realUrl === 'string' && httpUrl(s.realUrl) ? { realUrl: httpUrl(s.realUrl) } : {}),
    timeoutSec: Number.isFinite(s.timeoutSec) ? Math.min(1800, Math.max(10, Math.round(s.timeoutSec))) : 600,
    // 失败重试次数（0–5；模型中心的高级设置给的）。不给 = 各 agent 自己的默认
    ...(Number.isInteger(s.retries) && s.retries >= 0 && s.retries <= 5 ? { retries: s.retries } : {}),
    compat: s.compat && typeof s.compat === 'object' ? { ...s.compat } : {},
  };
}

function cleanAliases(list, own) {
  const out = [];
  for (const a of list) {
    const v = typeof a === 'string' ? a.trim() : '';
    if (!ALIAS_RE.test(v) || v === own || out.includes(v)) continue;
    out.push(v);
    if (out.length >= 8) break;
  }
  return out;
}
/** { TAKEOVER_KEYS 里的键: 小写字母 } → 规整后的对象；一项都不合规 = null。 */
function cleanTakeover(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const out = {};
  for (const a of TAKEOVER_KEYS) if (typeof t[a] === 'string' && TAKEOVER_RE.test(t[a])) out[a] = t[a];
  return Object.keys(out).length ? out : null;
}

// 两个版本号：rev 任何变化都加（dimensio 要知道哪个本机模型此刻加载着）；structRev 只在「除了 loaded 以外」的内容变了才加——
// Claude 拿它做会话签名（providersRev → 会话冷起与系统提示里的子 agent 清单），本机模型加载 / 卸载不该让主机上的 Claude 会话全部冷起、提示缓存全失效
let structRev = 0;
const sigOf = (rec) => JSON.stringify(rec);
const structOf = (rec) => JSON.stringify({ ...rec, models: (rec.models || []).map(({ loaded: _l, ...m }) => m) });
function bump(structural = true) {
  rev += 1;
  if (structural) structRev += 1;
  for (const fn of listeners) { try { fn(rev); } catch (e) { console.error('[model-services] listener:', e?.message || e); } }
}

// 版本号与通知也各走各的：一个成员改自己的服务，不能让主机和别人的 Claude 会话跟着换签名、冷起
const ownRevs = new Map(), ownListeners = new Set();
function bumpOwn(owner) {
  ownRevs.set(owner, (ownRevs.get(owner) || 0) + 1);
  for (const fn of ownListeners) { try { fn(owner); } catch (e) { console.error('[model-services] listener:', e?.message || e); } }
}
/** 某个成员自己的服务（模型中心每人一份，model-hub/members.mjs）；agent 同 modelServices。 */
export const ownModelServices = (owner, agent) => forAgent([...(owned.get(owner)?.values() || [])], agent);
export const ownModelServicesRev = (owner) => ownRevs.get(owner) || 0;
/** 哪个成员自己的服务变了：fn(owner)。返回取消订阅的函数。 */
export function onOwnModelServicesChange(fn) { ownListeners.add(fn); return () => ownListeners.delete(fn); }
function provideOwn(plugin, pluginName, spec, owner) {
  let mine = owned.get(owner);
  if (!mine) owned.set(owner, (mine = new Map()));
  let raw = { ...spec }, cur = normalize(plugin, pluginName, raw), gone = false;
  mine.set(cur.key, cur);
  bumpOwn(owner);
  return {
    id: cur.sid,
    update(patch) {
      if (gone) throw new Error('这个模型服务已经撤掉了');
      const next = normalize(plugin, pluginName, { ...raw, ...(patch || {}), id: cur.sid });
      raw = { ...raw, ...(patch || {}), id: cur.sid };
      if (sigOf(next) === sigOf(cur)) return;
      cur = next;
      mine.set(cur.key, cur);
      bumpOwn(owner);
    },
    dispose() {
      if (gone) return;
      gone = true;
      if (mine.get(cur.key) !== cur) return;
      mine.delete(cur.key);
      if (!mine.size && owned.get(owner) === mine) owned.delete(owner);
      bumpOwn(owner);
    },
  };
}

/**
 * 登记一个模型服务（插件内核的 ctx.models.provide 调它）。同一插件同 id 再登记 = 整体替换。
 * 返回 { id, update(patch), dispose() }：update 合并进当前 spec 重新登记；dispose 撤掉（重复调没事）。
 * owner：只有模型中心给——成员自己那份的服务，只有他本人用得到。
 */
export function provideModelService(plugin, pluginName, spec, { owner = HOST_OWNER } = {}) {
  if (owner !== HOST_OWNER) return provideOwn(plugin, pluginName, spec, owner);
  const first = normalize(plugin, pluginName, spec);
  const e = { plugin, pluginName, raw: { ...spec }, cur: first };
  services.set(first.key, first);
  entries.set(first.key, e);
  bump();
  let gone = false;
  return {
    id: first.sid,
    update(patch) {
      if (gone) throw new Error('这个模型服务已经撤掉了');
      const raw = { ...e.raw, ...(patch || {}), id: first.sid };
      const next = normalize(plugin, pluginName, raw);
      const prev = e.cur;
      e.raw = raw;
      // 内容一字未变（插件状态刷新常是这样）：不换记录、不通知——否则每次都让 Claude 会话签名变、下一条消息冷起
      if (sigOf(next) === sigOf(prev)) return;
      e.cur = next;
      services.set(next.key, next);
      entries.set(next.key, e);
      bump(structOf(next) !== structOf(prev));
    },
    dispose() {
      if (gone) return;
      gone = true;
      if (entries.get(e.cur.key) === e) entries.delete(e.cur.key);
      if (services.get(e.cur.key) === e.cur) { services.delete(e.cur.key); bump(); }
    },
  };
}

/**
 * 给某个 agent 的服务（agent 缺省 = 全部，原样返回）。记录是只读快照，别改。
 * 带 agent 时按模型级 agents 再筛一遍：筛掉了模型的返回副本（defaultModel 落在被筛掉的模型上就改成剩下的第一个），
 * 一个都不剩的整条不返回；一个都没筛掉的原样返回（老插件拿到的还是原来那条记录）。
 */
export function modelServices(agent) { return forAgent([...services.values()], agent); }
function forAgent(all, agent) {
  if (!agent) return all;
  const out = [];
  for (const s of all) {
    if (!s.agents.includes(agent)) continue;
    const models = s.models.filter((m) => !Array.isArray(m.agents) || m.agents.includes(agent));
    if (!models.length) continue;
    if (models.length === s.models.length) { out.push(s); continue; }
    out.push({ ...s, models, defaultModel: models.some((m) => m.id === s.defaultModel) ? s.defaultModel : models[0].id });
  }
  return out;
}
export const modelServicesRev = () => rev;

const takeoverWarned = new Set();
/**
 * 接替某个内置厂商的服务：第一条 takeover[key] === builtin 的服务记录（只读快照），没有 = null。
 * 不止一条时取先登记的（Map 按首次登记的先后），并 console.warn 一次（同一对 key / builtin 只提醒一回）。
 * 每次调用现算：插件停用 / 卸载撤掉服务后，调用方下次就退回自己的老路。
 */
export function takeoverService(key, builtin) {
  let first = null, n = 0;
  for (const s of services.values()) {
    if (s.takeover?.[key] !== builtin) continue;
    n += 1;
    if (!first) first = s;
  }
  if (n > 1 && !takeoverWarned.has(key + '/' + builtin)) {
    takeoverWarned.add(key + '/' + builtin);
    console.warn(`[model-services] 有 ${n} 个服务都声明接替 ${key} 的「${builtin}」，用先登记的 ${first.key}`);
  }
  return first;
}
/** 除了 models[i].loaded 以外的内容变了才加的版本号（Claude 的会话签名用它，见上面 bump 的注释）。 */
export const modelServicesStructRev = () => structRev;
/** 有服务登记 / 更新 / 撤掉时调 fn(rev)。返回取消订阅的函数。 */
export function onModelServicesChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function _resetModelServicesForTests() { services.clear(); owned.clear(); entries.clear(); takeoverWarned.clear(); bump(); middlewares.length = 0; }

// —— 模型请求中间件（ctx.models.middleware，插件接口四期）——
// 本机模型代理（claude-providers-proxy.mjs）在按服务参数改写完、发给上游之前，依次交给中间件改请求体。
// only:'own' = 只管这个插件自己提供的服务（服务带 plugin.id）。中间件抛错 / 超时 = 不改（记插件日志），请求照发。
const middlewares = [];   // { plugin, fn, only, timeout, warn }
export function addModelMiddleware(plugin, fn, { only = 'all', timeout, warn } = {}) {
  const m = { plugin, fn, only, timeout: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 30_000) : 5_000, warn: warn || (() => {}) };
  middlewares.push(m);
  return () => { const i = middlewares.indexOf(m); if (i >= 0) middlewares.splice(i, 1); };
}
export const hasModelMiddleware = () => middlewares.length > 0;

/** 代理调：{ provider（插件提供的带 plugin）, model, owner, body } → 改过的 body。 */
export async function applyModelMiddleware({ provider, model, owner, body }) {
  let out = body;
  for (const m of middlewares.slice()) {
    if (m.only === 'own' && provider?.plugin?.id !== m.plugin) continue;
    const view = { provider: { id: provider?.id || '', name: provider?.name || '', protocol: provider?.protocol || '', plugin: provider?.plugin?.id || '' }, model: model?.id || '', owner: owner || '', body: structuredClone(out) };
    let timer;
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => m.fn(view)),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`超过 ${m.timeout / 1000} 秒`)), m.timeout); timer.unref?.(); }),
      ]);
      if (r && typeof r === 'object' && !Array.isArray(r)) out = r;
    } catch (e) { m.warn(`模型请求中间件出错（这次不改）：${String(e?.message || e).slice(0, 200)}`); }
    finally { clearTimeout(timer); }
  }
  return out;
}
