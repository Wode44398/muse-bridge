// Claude 分页「自定义 API」——模型服务注册表（2026-10-21，维护者：给 Claude 接自定义 API，各种调用参数都能调）。
//
// 一个「模型服务」= 一个兼容 Anthropic Messages 或 OpenAI Chat Completions 的端点 + 一组模型 + 默认调用参数。
// Claude Code（SDK 里的 CLI）照常跑，只是模型请求经本机代理（claude-providers-proxy.mjs）转到这个端点：
// 代理逐请求换鉴权、改写参数（输出上限 / 温度 / top_p / top_k / 思考 / 停止序列 / 额外请求体）、
// 做兼容裁剪，OpenAI 协议的再整体翻译。会话里选的模型 id 是 custom:<服务 id>:<模型 id>。
//
// 模型上的能力字段（自动识别见 src/model-knowledge/knowledge.mjs，每个都能在设置里手改）：
//   kind          chat = 对话模型；other = 语音识别 / 合成、向量这类（不进模型菜单、不当默认模型）
//   contextWindow / maxOutput / vision
//   thinking      思考方式：none 不发思考参数 / budget = thinking.budget_tokens / adaptive = thinking.type adaptive
//                 （+ output_config.effort）/ effort = 档位表里每档的值写进 effortField（或整体深合并）
//   efforts       档位表 [{ id, name, value }]（最多 8 档）——输入框里的推理强度就列这些；空表 = 不显示推理强度
//   effortDefault 没选档位时用哪档；'' = 什么都不发（用厂商默认）
//   effortField   effort 方式写哪个字段（点分路径，如 reasoning_effort / output_config.effort / reasoning.effort）；
//                 空 = 按协议默认（OpenAI → reasoning_effort，Anthropic → output_config.effort），档位值是对象时深合并进请求体根
//   alwaysThinks  不发参数也会思考（小米、Kimi、GLM-5.3）：不剥历史思考块，OpenAI 协议回传 reasoning_content
//   source        各能力的来源 { contextWindow, maxOutput, vision, thinking: api | table | probe | guess | default | user }
// 老配置（没有 efforts 的）读进来时按原来的思考方式换算档位（行为不变），能查到型号表的顺手补上真实能力，下次保存落盘。
//
// 服务上的 showInPicker：false = 模型不出现在模型菜单里（正在用它的会话照常能跑；和「启用」是两回事——停用是硬停）。
//
// 存储（数据根下，已 gitignore）：
//   claude-providers/providers.json   配置（不含密钥）：{ rev, providers:[…] }
//   claude-providers/connector-secrets.*  API Key，AES-256-GCM + DPAPI（复用 extension-secrets.mjs）
//
// 按身份分开（2026-10-27，维护者：普通用户自带 Key）：主机管理员一份（上面两个文件），每个成员一份，
// 放在 claude-providers/users/<账号>/ 下（主机数据根里，不在成员自己的工作空间——他的 Claude 读写不到）。
// 成员的服务只许连公网（替他连任意地址 = SSRF，见 public-net.mjs），最多 10 个，没有「本机模型」预设。
// 内存里的服务对象带 owner（owner 键：'admin' / 'u:<账号>'），落盘与给前端时去掉。
//
// 管理员共享给成员（2026-10-28，维护者：成员能用管理员公开的服务）：管理员的服务上标 shared，成员解析模型 / 列菜单 /
// 派子 agent 时在自己那份之后并进管理员标了 shared 的（findProvider）。拿到的就是管理员那份服务对象（owner = 管理员）：
// 代理据此取管理员的 Key、不按成员的公网限制查地址（地址是管理员定的）。成员看得到名字和模型，看不到地址和 Key，
// 改 / 删 / 测试 / 拉列表都只认他自己那份（getProvider），够不着。管理员取消共享或停用，成员那边立刻没了。
// 用共享服务的轮花的是管理员的 Key：计入成员的额度（轮数），不像他自己的 Key 那样免额度（agents/claude.mjs）。
import path from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { readJson, writeJson } from '../jsonfile.mjs';
import { ROOT, config as bootConfig } from '../config/index.mjs';
import { readSecrets, writeSecrets } from '../extension-secrets.mjs';
import { HOST_OWNER, isLentKey, lentKey, parseOwnerKey, plainKey, ranByAdmin } from './principal.mjs';
import { OWN_KEYS_CLOSED, ownHubGate, ownKeysGate, ownKeysOpen } from './own-keys.mjs';
// 型号知识（已知型号表、思考模板、档位 ID 规则）和 dimensio 的自定义服务共用：src/model-knowledge/
import { guessKind, tableEntry, thinkingTemplate, fixKnownBaseUrl, TIER_ID_RE, MAX_TIERS, OFF_TIER_IDS } from '../model-knowledge/knowledge.mjs';
// 插件提供的模型服务（ctx.models.provide，2026-11-01）：勾了 claude 的并进主机（勾了 members 时连成员）能用的服务，见文末「插件提供的服务」
import { modelServices, modelServicesRev, modelServicesStructRev, onModelServicesChange, onOwnModelServicesChange, ownModelServices, ownModelServicesRev, serviceHash } from './model-services.mjs';
// 模型中心发布的服务：子 agent 调用策略按它真实的上游地址认 plan（subagentServiceUrl）
import { listHubServices, savedHubOf, HUB_PLUGIN } from './model-hub/registry.mjs';

export const PROVIDERS_DIR = path.join(ROOT, 'claude-providers');
export { HOST_OWNER };
export const MEMBER_MAX_PROVIDERS = 10;

/**
 * 这个身份能不能用自定义 API，能的话回它的 owner 键（快照、分享、没开 Claude 的成员回 null）。
 * 管理员代他发起的轮回的是带 #lent 的键：只看得到管理员共享的，他自己填 Key 的一个都没有。
 */
export function customOwner(ctx) {
  if (!ctx || ctx.snap) return null;
  if (ctx.kind === 'admin') return HOST_OWNER;
  if (ctx.kind === 'user' && ctx.key && ctx.allowClaude !== false) return ranByAdmin(ctx) ? lentKey(ctx.key) : ctx.key;
  return null;
}
export const isMemberOwner = (owner) => !!owner && owner !== HOST_OWNER;
const ownerOf = (owner) => owner || HOST_OWNER;
// 成员的目录名：账号 id 本身（安全字符时），否则取哈希
function dirOf(owner) {
  owner = ownerOf(owner);
  if (owner === HOST_OWNER) return PROVIDERS_DIR;
  const p = parseOwnerKey(owner);
  if (!p || p.kind !== 'user' || !p.id) throw new Error('自定义 API 只认主机管理员与成员账号');
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(p.id) ? p.id : 'h-' + createHash('sha256').update(p.id).digest('hex').slice(0, 24);
  return path.join(PROVIDERS_DIR, 'users', id);
}

// gemini = Google 原生 generateContent（2026-11-13 起代理整体翻译，见 claude-providers-gemini.mjs）；goog = x-goog-api-key 头
export const PROTOCOLS = ['anthropic', 'openai', 'gemini'];
export const AUTH_STYLES = ['x-api-key', 'bearer', 'goog', 'none'];
export const THINKING_KINDS = ['none', 'budget', 'adaptive', 'effort'];
// 服务级「思考」策略：auto 跟随会话里选的档位（没选用默认档）；off 一律用「关闭」档（没有就不发）；on 没选时用默认档、没默认用最高档。
export const THINKING_MODES = ['auto', 'off', 'on'];
export const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'];
export const MODEL_KINDS = ['chat', 'other'];
const SOURCES = new Set(['api', 'table', 'public', 'probe', 'guess', 'inherit', 'default', 'user']);
export { TIER_ID_RE };

const ID_RE = /^p-[0-9a-f]{6,12}$/;
const MODEL_ID_RE = /^[\w.:\/@+-]{1,200}$/;
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const FIELD_RE = /^[A-Za-z_][\w-]{0,40}(?:\.[A-Za-z_][\w-]{0,40}){0,4}$/;
// 鉴权与逐跳头由代理自己管，自定义头不许覆盖它们。
const RESERVED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'x-api-key', 'x-goog-api-key', 'authorization', 'anthropic-version', 'content-type', 'accept-encoding']);

// 常用厂商预设：只给地址、协议、鉴权方式和兼容默认值；型号一律以「拉取模型列表」为准（各家改得勤）。
// modelsUrl：Anthropic 端点下没有 /v1/models 的厂商，拉模型列表改去这里（小米、DeepSeek 一类）。
export const PRESETS = Object.freeze([
  { id: 'anthropic', name: 'Anthropic API', note: '官方按量计费', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', authStyle: 'x-api-key', compat: { promptCaching: true, slimBody: false, stripBetas: false } },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic', authStyle: 'x-api-key' },
  { id: 'moonshot', name: 'Kimi · Moonshot', protocol: 'anthropic', baseUrl: 'https://api.moonshot.cn/anthropic', authStyle: 'x-api-key' },
  { id: 'zhipu', name: '智谱 GLM', protocol: 'anthropic', baseUrl: 'https://open.bigmodel.cn/api/anthropic', authStyle: 'x-api-key' },
  { id: 'dashscope', name: '阿里云百炼', protocol: 'anthropic', baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic', authStyle: 'x-api-key' },
  { id: 'minimax', name: 'MiniMax', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic', authStyle: 'x-api-key' },
  // 小米 MiMo：Anthropic 兼容地址是 …/anthropic，…/v1 是 OpenAI 兼容地址（两种都实测跑通）
  { id: 'mimo', name: '小米 MiMo', note: '按量计费', protocol: 'anthropic', baseUrl: 'https://api.xiaomimimo.com/anthropic', authStyle: 'x-api-key' },
  { id: 'mimo-plan', name: '小米 MiMo Token Plan', note: '套餐', protocol: 'anthropic', baseUrl: 'https://token-plan-cn.xiaomimimo.com/anthropic', authStyle: 'x-api-key' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', authStyle: 'bearer' },
  { id: 'siliconflow', name: '硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', authStyle: 'bearer' },
  { id: 'gemini', name: 'Google Gemini', note: 'AI Studio 的 Key', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', authStyle: 'goog' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', authStyle: 'bearer', compat: { maxTokensField: 'max_completion_tokens' } },
  { id: 'local', name: '本机模型', note: 'Ollama / llama.cpp / LM Studio', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', authStyle: 'none', compat: { useProxy: false } },
]);

// —— 规范化（所有入口都过这里：坏值一律抛 400，给人看的中文）——
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const int = (v, lo, hi, what) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${what}要是 ${lo}–${hi} 之间的整数`);
  return n;
};
const num = (v, lo, hi, what) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${what}要在 ${lo}–${hi} 之间`);
  return Math.round(n * 1000) / 1000;
};
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const str = (v, max) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

export function normalizeBaseUrl(v) {
  const s = String(v || '').trim().replace(/\/+$/, '');
  if (!s) throw bad('接口地址不能为空');
  let u;
  try { u = new URL(s); } catch { throw bad('接口地址无效'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad('接口地址只支持 http / https');
  if (u.username || u.password) throw bad('接口地址中请勿包含用户名和密码，API Key 请单独填写');
  if (u.search || u.hash) throw bad('接口地址中请勿包含 ? 参数或 #');
  return s;
}

// 额外请求体：必须是 JSON 对象，最后深合并进每个请求（用户说了算）。存原文，方便原样回显。
export function parseExtraBody(text) {
  const s = String(text ?? '').trim();
  if (!s) return { text: '', obj: null };
  if (s.length > 8000) throw bad('额外请求体太长（上限 8000 字符）');
  let o;
  try { o = JSON.parse(s); } catch (e) { throw bad('额外请求体不是有效的 JSON：' + ((e && e.message) || '')); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('额外请求体要是 JSON 对象（{…}）');
  return { text: s, obj: o };
}

// 调用参数（服务级默认、模型级覆盖共用一个形状；模型级的 null = 沿用服务级）。
export function normalizeParams(p = {}) {
  p = p && typeof p === 'object' ? p : {};
  const stop = Array.isArray(p.stop) ? p.stop.map((x) => String(x ?? '').slice(0, 64)).filter(Boolean).slice(0, 8) : [];
  return {
    maxTokens: int(p.maxTokens, 1, 1_000_000, '最大输出'),
    temperature: num(p.temperature, 0, 2, 'temperature '),
    topP: num(p.topP, 0, 1, 'top_p '),
    topK: int(p.topK, 1, 1000, 'top_k '),
    thinking: p.thinking == null ? null : oneOf(p.thinking, THINKING_MODES, null),
    thinkingBudget: int(p.thinkingBudget, 1024, 200_000, '思考预算'),
    stop,
    extraBody: parseExtraBody(p.extraBody).text,
  };
}

function normalizeHeaders(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const h of list.slice(0, 16)) {
    const name = String(h?.name ?? '').trim();
    if (!name) continue;
    if (!HEADER_RE.test(name)) throw bad(`请求头名「${name.slice(0, 40)}」不合法`);
    if (RESERVED_HEADERS.has(name.toLowerCase())) throw bad(`请求头「${name}」由 bridge 自己管，不能自定义`);
    const value = String(h?.value ?? '').replace(/[\r\n]+/g, ' ').slice(0, 2000);
    out.push({ name, value });
  }
  return out;
}

// —— 档位表 ——
function tierValue(v, where) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') return v.slice(0, 200);
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw bad(`${where}的发送值不是有效数字`); return v; }
  if (typeof v === 'boolean') return v;
  if (typeof v === 'object' && !Array.isArray(v)) {
    const s = JSON.stringify(v);
    if (s.length > 2000) throw bad(`${where}的发送值太长（上限 2000 字符）`);
    return JSON.parse(s);
  }
  throw bad(`${where}的发送值要是文字、数字、true / false 或 JSON 对象`);
}
export function normalizeTiers(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const t of list.slice(0, MAX_TIERS)) {
    const id = String(t?.id ?? '').trim().toLowerCase();
    if (!TIER_ID_RE.test(id)) throw bad(`档位 ID「${id.slice(0, 30)}」无效：仅限小写字母、数字、_ 和 -，最多 24 个字符`);
    if (seen.has(id)) throw bad(`档位「${id}」重复`);
    seen.add(id);
    out.push({ id, name: str(t.name, 24) || id, value: tierValue(t.value, `档位「${id}」`) });
  }
  return out;
}
function normalizeField(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!FIELD_RE.test(s) || s.split('.').some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) throw bad(`写入字段「${s.slice(0, 60)}」无效：需为点分路径，例如 reasoning_effort、output_config.effort`);
  return s;
}
function normalizeSource(s) {
  const out = {};
  if (s && typeof s === 'object') for (const k of ['contextWindow', 'maxOutput', 'vision', 'thinking']) if (SOURCES.has(s[k])) out[k] = s[k];
  return out;
}

const LEGACY_CTX = 200_000, LEGACY_OUT = 32_000;
// 老的四选一思考方式 → 档位表（老配置迁移、老版 apk 的编辑器保存时共用；fromTable = 按型号表的模板出的）。
function legacyThink(legacy, tbl, protocol) {
  const tpl = tbl && tbl.think ? thinkingTemplate(tbl.think, protocol, { dflt: tbl.dflt }) : null;   // dflt：型号表记的默认档（Opus 5.5 是 medium）
  // 原来是「不支持」（前端写死的默认值）或「Anthropic 协议 + effort」（这个组合以前什么都不发，等于没配）：按型号表来
  if (tpl && (legacy === 'none' || (legacy === 'effort' && protocol !== 'openai'))) return { ...tpl, fromTable: true };
  if (legacy === 'budget') return { thinking: 'budget', efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map((x) => ({ id: x, name: x === 'xhigh' ? 'Extra' : x[0].toUpperCase() + x.slice(1), value: null })), effortField: '', effortDefault: 'high' };
  if (legacy === 'adaptive') return { thinking: 'adaptive', efforts: [{ id: 'adaptive', name: '自适应', value: null }], effortField: '', effortDefault: 'adaptive' };
  // 以前没选档位 OpenAI 协议照发 high；Anthropic 协议以前什么都不发，默认档留空保持不发
  if (legacy === 'effort') return { thinking: 'effort', efforts: ['low', 'medium', 'high'].map((x) => ({ id: x, name: x[0].toUpperCase() + x.slice(1), value: x })), effortField: '', effortDefault: protocol === 'openai' ? 'high' : '' };
  return { thinking: 'none', efforts: [], effortField: '', effortDefault: '' };
}
// 老配置（没有 efforts 档位表）→ 新形状。原则：行为不变；型号表里有的、原来又是写死默认值的，换成真实能力。
function migrateLegacy(m, id, protocol) {
  const tbl = tableEntry(id);
  const source = {};
  let contextWindow = int(m.contextWindow, 4096, 4_000_000, '上下文窗口');
  let maxOutput = int(m.maxOutput, 256, 1_000_000, '输出上限');
  let vision = m.vision !== false;
  if (tbl && tbl.ctx && (contextWindow == null || contextWindow === LEGACY_CTX)) { contextWindow = tbl.ctx; source.contextWindow = 'table'; }
  if (tbl && tbl.out && (maxOutput == null || maxOutput === LEGACY_OUT)) { maxOutput = tbl.out; source.maxOutput = 'table'; }
  // 视觉：老配置的 true 是前端写死的默认值，型号表说了算；人手动关掉的（false）不动
  if (tbl && typeof tbl.vision === 'boolean' && m.vision !== false) { vision = tbl.vision; source.vision = 'table'; }
  const think = legacyThink(oneOf(m.thinking, THINKING_KINDS, 'none'), tbl, protocol);
  if (think.fromTable) source.thinking = 'table';
  return {
    contextWindow: contextWindow ?? LEGACY_CTX, maxOutput: maxOutput ?? LEGACY_OUT, vision,
    thinking: think.thinking, efforts: think.efforts, effortField: think.effortField, effortDefault: think.effortDefault,
    alwaysThinks: m.alwaysThinks === true || !!think.alwaysThinks, source,
  };
}

function normalizeModel(m, i, protocol) {
  const id = String(m?.id ?? '').trim();
  if (!MODEL_ID_RE.test(id)) throw bad(`第 ${i + 1} 个模型的 ID 无效（仅可包含字母、数字及 . _ - / : @ +，最长 200 个字符）`);
  const kindGiven = oneOf(m.kind, MODEL_KINDS, '');
  const kind = kindGiven || guessKind(id);
  let caps;
  if (!Array.isArray(m.efforts)) caps = migrateLegacy(m, id, protocol);
  else {
    const thinking = oneOf(m.thinking, THINKING_KINDS, 'none');
    // 「不思考」就不看档位表（界面切到「不思考」时它可能还带着、甚至有填坏的档，用户已经看不见它了）
    let efforts = thinking === 'none' ? [] : normalizeTiers(m.efforts);
    // 写入字段只有「档位」方式用（界面也只在这时露出来）：别的方式下留着的坏值不拦保存，直接清掉
    let effortField = thinking === 'effort' ? normalizeField(m.effortField) : '';
    let effortDefault = efforts.some((t) => t.id === m.effortDefault) ? m.effortDefault : '';
    // 有思考方式却没有档位 = 老版 apk 的编辑器（四选一，原样带回服务端给的空档位表）：新版编辑器保存时会把这种
    // 改成「不思考」，所以这里只可能是老界面刚选的预算 / 自适应 / 档位——按老规则补档位，别让它什么都不发
    if (thinking !== 'none' && !efforts.length) {
      const legacy = legacyThink(thinking, null, protocol);
      efforts = legacy.efforts; effortField = legacy.effortField; effortDefault = legacy.effortDefault;
    }
    caps = {
      contextWindow: int(m.contextWindow, 4096, 4_000_000, '上下文窗口') ?? LEGACY_CTX,
      maxOutput: int(m.maxOutput, 256, 1_000_000, '输出上限') ?? LEGACY_OUT,
      vision: m.vision !== false,
      thinking,
      efforts,
      effortField,
      effortDefault,
      alwaysThinks: m.alwaysThinks === true,
      source: normalizeSource(m.source),
    };
  }
  return {
    id,
    label: str(m.label, 80) || id,
    // 没标 kind 的（老配置、老版 apk 新加的）按名字判成非对话的（asr / tts…）默认不启用；落盘后 kind 有值，之后手动打开不受影响
    enabled: m.enabled !== false && (!!kindGiven || kind === 'chat'),
    kind,
    ...caps,
    params: normalizeParams(m.params),
  };
}

// 模型服务强制走出站代理（2026-10-27，Muse 同步第 23 条）：只能经出站代理访问外网的部署（Muse Bridge 的 VM）声明
//   环境变量 BRIDGE_PROXY_FORCED=1（其余非空值 = 不强制，可用来压掉 config），其次 config.json 的 "proxyForced": true。
// 声明了：保存一律 useProxy:true（normalizeProvider）；发请求时也不认存档里早先的 false（claude-providers-proxy.mjs）；
// GET /api/claude/providers 带 proxyForced:true，编辑器据此不摆「走出站代理」开关。走代理时照旧尊重 NO_PROXY（net-proxy.mjs）。
export function providerProxyForced({ env = process.env, cfg = bootConfig } = {}) {
  const v = String(env.BRIDGE_PROXY_FORCED ?? '').trim().toLowerCase();
  if (v) return ['1', 'true', 'on', 'yes'].includes(v);
  return !!(cfg && cfg.proxyForced === true);
}

const COMPAT_DEFAULTS = { promptCaching: false, stripBetas: true, slimBody: true, stripThinkingHistory: false, replayReasoning: false, maxTokensField: 'max_tokens', useProxy: true };

export function normalizeProvider(input, prev = null) {
  const p = { ...(prev || {}), ...(input || {}) };
  const protocol = oneOf(p.protocol, PROTOCOLS, 'anthropic');
  const models = (Array.isArray(p.models) ? p.models : []).slice(0, 300).map((m, i) => normalizeModel(m, i, protocol));
  const ids = new Set();
  for (const m of models) { if (ids.has(m.id)) throw bad(`模型「${m.id}」重复`); ids.add(m.id); }
  // 默认模型（测试连接默认用它、排在本服务分组第一位）只认启用的对话模型——老配置里落在 asr 上的就地改正
  const chatIds = models.filter((m) => m.enabled && m.kind === 'chat').map((m) => m.id);
  const pickChat = (v) => (v && chatIds.includes(v) ? v : '');
  const c ={ ...COMPAT_DEFAULTS, ...(prev?.compat || {}), ...(input?.compat && typeof input.compat === 'object' ? input.compat : {}) };
  return {
    id: prev?.id || p.id,
    name: str(p.name, 40) || '未命名服务',
    note: str(p.note, 80),
    preset: str(p.preset, 24),
    enabled: p.enabled !== false,
    showInPicker: p.showInPicker !== false,
    // 共享给成员：只有管理员那份认（成员的在 createProvider / updateProvider 里一律去掉）
    shared: p.shared === true,
    protocol,
    baseUrl: normalizeBaseUrl(p.baseUrl),
    authStyle: oneOf(p.authStyle, AUTH_STYLES, protocol === 'openai' ? 'bearer' : protocol === 'gemini' ? 'goog' : 'x-api-key'),
    headers: normalizeHeaders(p.headers),
    timeoutSec: int(p.timeoutSec, 10, 1800, '超时') ?? 600,
    retries: int(p.retries, 0, 5, '重试次数') ?? 2,
    models,
    defaultModel: pickChat(p.defaultModel) || chatIds[0] || '',
    // 小任务模型同样只认启用的对话模型：指到 asr / tts 上，标题生成、摘要这类后台小任务会全部 400
    fastModel: pickChat(p.fastModel),
    params: normalizeParams(p.params),
    compat: {
      promptCaching: !!c.promptCaching,
      stripBetas: !!c.stripBetas,
      slimBody: !!c.slimBody,
      stripThinkingHistory: !!c.stripThinkingHistory,
      replayReasoning: !!c.replayReasoning,
      maxTokensField: oneOf(c.maxTokensField, MAX_TOKENS_FIELDS, 'max_tokens'),
      useProxy: c.useProxy !== false || providerProxyForced(),
    },
    createdAt: prev?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

// 官方 API 服务：fast 改由模型菜单的开关管（2026-10-23），以前手写在「额外请求体」里的 "speed" 读进来时去掉，下次保存落盘
//（代理那边对官方地址也一律不发额外请求体里的 speed，见 applyParams）。
function dropSpeedExtra(p) {
  const strip = (params) => {
    if (!params || !params.extraBody) return params;
    let o; try { o = JSON.parse(params.extraBody); } catch { return params; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || !('speed' in o)) return params;
    delete o.speed;
    return { ...params, extraBody: Object.keys(o).length ? JSON.stringify(o, null, 2) : '' };
  };
  return { ...p, params: strip(p.params), models: p.models.map((m) => ({ ...m, params: strip(m.params) })) };
}

// —— 存储（按 owner 一份）——
const regs = new Map();   // owner → { rev, providers }
const NONE = Object.freeze({ rev: 0, providers: Object.freeze([]) });
function load(owner) {
  owner = ownerOf(owner);
  if (isLentKey(owner)) return NONE;
  const hit = regs.get(owner);
  if (hit) return hit;
  const raw = readJson(path.join(dirOf(owner), 'providers.json'), {});
  const list = [];
  for (const p of Array.isArray(raw.providers) ? raw.providers : []) {
    if (!p || !ID_RE.test(String(p.id || ''))) continue;
    try {
      // 已知的地址配错（小米：anthropic 协议配了 OpenAI 兼容的 …/v1，上游必 404）就地改正，下次保存落盘
      const fixed = fixKnownBaseUrl(p.protocol, p.baseUrl);
      if (fixed !== p.baseUrl) console.log(`[claude-providers] ${p.id} baseUrl ${p.baseUrl} → ${fixed}（Anthropic 协议的地址）`);
      const np = normalizeProvider({ ...p, baseUrl: fixed }, p);
      list.push({ ...(fastCapableProvider(np) ? dropSpeedExtra(np) : np), updatedAt: p.updatedAt || Date.now(), owner });
    } catch (e) { console.error('[claude-providers] skip bad provider', p.id, e && e.message); }
  }
  const d = { rev: Number.isFinite(raw.rev) ? raw.rev : 0, providers: list };
  regs.set(owner, d);
  return d;
}
const withoutOwner = ({ owner, ...p }) => p;
function save(owner) {
  const d = load(owner);
  d.rev += 1;
  writeJson(path.join(dirOf(owner), 'providers.json'), { rev: d.rev, providers: d.providers.map(withoutOwner) }, 2);
}

const listeners = new Set();
/** 注册表变了（代理据此丢掉缓存、在线客户端刷新选择器）：fn(owner)。 */
export function onProvidersChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed(owner) { for (const fn of listeners) { try { fn(owner); } catch {} } }

/** 已经读进内存的 owner（fast 探测结论变了要推给这些人）。 */
export const loadedOwners = () => [...regs.keys()];
// 插件服务变了也要换签名（下一条消息冷起 CLI，env 里的输出上限 / 模型名跟着换）
// 插件服务只按「结构」版本号算（modelServicesStructRev）：本机模型加载 / 卸载只翻 loaded，不该让 Claude 会话冷起
export function providersRev(owner) { const r = load(owner).rev, pr = modelServicesStructRev(), own = ownModelServicesRev(ownerOf(owner)); return pr || own ? `${r}+${pr}${own ? '+' + own : ''}` : r; }
/** 只认自己那份（改 / 删 / 测试用）。成员的 Key 没放行时照样找得到——他要能删；取 Key 另有闸（providerKey）。 */
export function getProvider(id, owner) { return load(owner).providers.find((p) => p.id === id) || null; }
// 真拿来用的自己那份：成员的 Key 没放行（服主没开、没有隔离、别人代跑）就当一个都没有
const ownUsable = (owner) => (ownKeysOpen(ownerOf(owner)) ? load(owner).providers : []);

// —— 插件提供的服务（ctx.models.provide，src/runtime/model-services.mjs）——
// 只在内存里：id = p-<10 位哈希>（随插件与服务 id 固定，和随机的 8 位 id 不会撞），owner = 主机（代理按主机取 Key、不查公网），
// 带 plugin = { id, name }。getProvider 不认它（设置里的编辑器改 / 删 / 测试都够不着），findProvider / usableProviders 认。
let pluginCache = { rev: -1, list: [], keys: new Map() };
// 插件给的速度档只收认得的两档、按固定顺序（Standard 不进数组：空 = 没有速度档）
const cleanSpeeds = (v) => (Array.isArray(v) ? ['fast', 'ultrafast'].filter((t) => v.includes(t)) : []);
/**
 * 一条插件服务（modelServices 的记录）→ Claude 形状的服务对象：{ provider（normalizeProvider 的结果，带 owner / plugin / members / upstream）| null,
 * skipped（不合 Claude 规则、跳过的模型 id）, error（整条用不了的原因）}。agy 的外接模型也经它规整（翻译复用这边的参数改写，见 modules/agy/server/byok/）。
 */
export function providerFromModelService(s) {
  const id = 'p-' + serviceHash(s.plugin, s.sid, 10);
  // 逐个先过一遍 Claude 自己的模型规则（id 字符集更严、上下文 / 输出上限有范围）：不合的只跳过它自己，
  // 不然 normalizeProvider 一抛整条服务都没了（模型中心一个服务常有几十个模型，一个怪 id 不该连累全部）
  const models = [], skipped = [];
  for (const m of s.models) {
    const mm = { enabled: true, kind: 'chat', ...m };
    // 订阅目录也列出 Codex 的运行模式。Claude 代理直传 reasoning.effort 时上游拒收这两个值，
    // 只裁剪 Claude 自己的副本，保留 Codex 共用的原始规格。
    if (s.plugin === HUB_PLUGIN && m.id === 'gpt-6.3-astra' && m.reasoningLevels?.length && Array.isArray(m.efforts)) {
      mm.efforts = m.efforts.filter((t) => t?.id !== 'ultra' && t?.id !== 'persistent');
      if (!mm.efforts.length) mm.thinking = 'none';
    }
    try { normalizeModel(mm, models.length, s.protocol); models.push(mm); } catch { skipped.push(m.id); }
  }
  if (!models.length) return { provider: null, skipped, error: '' };
  try {
    const p = normalizeProvider({
      id, name: s.name, note: `插件 · ${s.pluginName}`, protocol: s.protocol, baseUrl: s.baseUrl, authStyle: s.authStyle, headers: s.headers,
      timeoutSec: s.timeoutSec, retries: s.retries ?? 1, models, defaultModel: s.defaultModel,
      // 上游是官方 Anthropic（经模型中心网关）：按官方预设算，isOfficial 才认（1 小时缓存、metadata、fast）
      ...(s.upstream === 'api.anthropic.com' && s.protocol === 'anthropic' ? { preset: 'anthropic' } : {}),
      compat: { useProxy: false, ...s.compat },
    });
    // 本机模型（12-04）：normalizeModel 不认 local / loaded，按 id 补回去（代理据此放宽 CLI 的流空闲上限，子 agent 候选据此记成本 0）
    // 速度档（12-12）：模型中心在官方 OpenAI 的服务上给的 speeds（['fast'] / ['fast','ultrafast']）normalizeModel 也不认，同样补回去——
    // 菜单据此出速度分段，代理据此把型号名拼成 <型号>@fast / @ultrafast 发给网关
    const flags = new Map(s.models.filter((m) => typeof m.local === 'boolean' || typeof m.loaded === 'boolean' || cleanSpeeds(m.speeds).length)
      .map((m) => [m.id, {
        ...(typeof m.local === 'boolean' ? { local: m.local } : {}), ...(typeof m.loaded === 'boolean' ? { loaded: m.loaded } : {}),
        ...(cleanSpeeds(m.speeds).length ? { speeds: cleanSpeeds(m.speeds) } : {}),
      }]));
    const pm = flags.size ? { ...p, models: p.models.map((m) => (flags.has(m.id) ? { ...m, ...flags.get(m.id) } : m)) } : p;
    return { provider: { ...pm, owner: HOST_OWNER, plugin: { id: s.plugin, name: s.pluginName }, members: s.members, ...(s.upstream ? { upstream: s.upstream } : {}), ...(s.realUrl ? { realUrl: s.realUrl } : {}) }, skipped, error: '' };
  } catch (e) { return { provider: null, skipped, error: String(e?.message || e) }; }
}
function pluginProviders() {
  const r = modelServicesRev();
  if (pluginCache.rev === r) return pluginCache.list;
  const list = [], keys = new Map();
  for (const s of modelServices('claude')) {
    const { provider, skipped, error } = providerFromModelService(s);
    if (skipped.length) console.error(`[claude-providers] 插件 ${s.plugin} 的模型服务「${s.name}」里 ${skipped.length} 个模型不合 Claude 的规则，已跳过：${skipped.slice(0, 5).join('、')}`);
    if (error) console.error(`[claude-providers] 插件 ${s.plugin} 的模型服务「${s.name}」不可用：`, error);
    if (!provider) continue;
    list.push(provider);
    keys.set(provider.id, s.apiKey);
  }
  pluginCache = { rev: r, list, keys };
  return list;
}
const pluginProvidersFor = (owner) => pluginProviders().filter((p) => !isMemberOwner(owner) || p.members);
// 成员自己那份模型中心发布的（model-hub/members.mjs）：算他自己的（花他自己的 Key），地址是本机网关（viaGateway），线路与 Key 在网关那头
const hubCache = new Map();   // owner → { rev, list }
function hubProviders(owner) {
  if (!isMemberOwner(owner) || isLentKey(owner)) return [];
  const rev = ownModelServicesRev(owner), hit = hubCache.get(owner);
  if (hit && hit.rev === rev) return hit.list;
  const list = ownModelServices(owner, 'claude').map((s) => providerFromModelService(s).provider).filter(Boolean)
    .map(({ plugin: _p, members: _m, note: _n, ...p }) => ({ ...p, note: '', owner, viaGateway: true }));
  if (rev) hubCache.set(owner, { rev, list });
  return list;
}
/** 这个服务是插件提供的：回 { id, name }，否则 null。 */
export function providerPlugin(id) { return pluginProviders().find((p) => p.id === id)?.plugin || null; }
// 插件服务登记 / 撤掉：推给在线页面刷新选择器（路由层订阅了 onProvidersChange，主机变了顺带推给成员）
onModelServicesChange(() => changed(HOST_OWNER));
onOwnModelServicesChange((owner) => { load(owner); changed(owner); });

// —— 管理员共享给成员 ——
/** 这个 owner 能用的管理员共享服务（只有成员有；管理员自己的本来就在他那份里）。 */
export function sharedProviders(owner) {
  return isMemberOwner(owner) ? load(HOST_OWNER).providers.filter((p) => p.shared) : [];
}
/** 解析模型、列菜单、派子 agent 用：先找自己的，成员再找管理员共享的。改 / 删 / 测试一律用 getProvider（只认自己的）。 */
export function findProvider(id, owner) {
  return ownUsable(owner).find((p) => p.id === id) || hubProviders(owner).find((p) => p.id === id) || sharedProviders(owner).find((p) => p.id === id) || pluginProvidersFor(owner).find((p) => p.id === id) || null;
}
/** 自己的服务在前、管理员共享的其次、插件提供的最后（id 撞了算前面的）。 */
function usableProviders(owner) {
  const own = ownUsable(owner);
  const extra = [...hubProviders(owner), ...sharedProviders(owner), ...pluginProvidersFor(owner)];
  if (!extra.length) return own;
  const seen = new Set(own.map((p) => p.id));
  return [...own, ...extra.filter((p) => !seen.has(p.id) && seen.add(p.id))];
}
/** 设置页给成员看的共享服务（管理员共享的 + 插件开给成员的）：只有名字、预设（品牌标）、协议和模型名，不给地址、请求头、Key。 */
export function sharedProvidersView(owner) {
  // 不进模型菜单的不列：并进模型中心的原件还留着给老会话用，和它在模型中心的那份会成两条
  const list = (isMemberOwner(owner) ? [...sharedProviders(owner), ...pluginProvidersFor(owner)] : []).filter((p) => p.showInPicker !== false);
  return list.map((p) => ({
    id: p.id, name: p.name, note: p.note, preset: p.preset, protocol: p.protocol, enabled: p.enabled,
    models: p.models.filter((m) => m.enabled && m.kind === 'chat').map((m) => ({ id: m.id, label: m.label })),
    defaultModel: p.defaultModel,
  }));
}

// —— 密钥 ——
function secrets(owner) {
  try { return readSecrets(dirOf(owner)); } catch (e) { console.error('[claude-providers] secrets unreadable:', e && e.message); return {}; }
}
const storedKey = (id, owner) => { const s = secrets(owner)[id]; return s && typeof s.key === 'string' ? s.key : ''; };
/** 发请求时取 Key。成员自己的 Key 没放行就取不出来，不管是从哪条路走到这里的。 */
export function providerKey(id, owner) {
  // 插件提供的服务：Key 在插件给的 spec 里（内存），不进加密存储
  if (pluginProviders().some((p) => p.id === id)) return pluginCache.keys.get(id) || '';
  return ownKeysOpen(ownerOf(owner)) ? storedKey(id, owner) : '';
}
function setKey(id, key, owner) {
  const map = { ...secrets(owner) };
  if (key) map[id] = { key }; else delete map[id];
  writeSecrets(dirOf(owner), map);   // 失败就抛——绝不退回明文
}

/** 给前端的视图：不带完整密钥，只给尾 4 位供辨认。 */
export function publicProvider(p) {
  const key = storedKey(p.id, p.owner);
  return { ...withoutOwner(p), hasKey: !!key, keyTail: key ? key.slice(-4) : '' };
}
export function listProviders(owner) { return load(owner).providers.map(publicProvider); }
export const holdsProviders = (owner) => load(owner).providers.length > 0;
/** 这个 owner 能看到的预设（成员没有「本机模型」：只许连公网）。 */
export const presetsFor = (owner) => (isMemberOwner(owner) ? PRESETS.filter((p) => p.id !== 'local') : PRESETS);

// opts.id：指定服务 id（演出台灌状态用：剧本里的模型写的是原会话的 custom:<服务 id>:<模型>，要原样解析得到）。
// 格式不对或已被占用就照常随机分配。
export function createProvider(input, owner, opts = {}) {
  owner = ownerOf(owner);
  const d = load(owner);
  const max = isMemberOwner(owner) ? MEMBER_MAX_PROVIDERS : 30;
  if (d.providers.length >= max) throw bad(`模型服务最多 ${max} 个`);
  // 连管理员共享过来的一起避开（成员的模型 id 里服务 id 撞了，会话就分不清是谁的）
  const taken = new Set([...d.providers, ...usableProviders(owner)].map((x) => x.id));
  let id = typeof opts.id === 'string' && /^p-[0-9a-f]{6,12}$/.test(opts.id) && !taken.has(opts.id) ? opts.id : '';
  while (!id || taken.has(id)) id = 'p-' + randomBytes(4).toString('hex');
  const p = { ...normalizeProvider({ ...input, id, ...(isMemberOwner(owner) ? { shared: false } : {}) }), owner };
  const key = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
  if (key.length > 4000) throw bad('API Key 过长');
  if (key) setKey(id, key, owner);
  d.providers.push(p);
  save(owner); changed(owner);
  return publicProvider(p);
}

export function updateProvider(id, patch, owner) {
  owner = ownerOf(owner);
  const d = load(owner);
  const i = d.providers.findIndex((p) => p.id === id);
  if (i < 0) throw Object.assign(new Error('未找到该模型服务'), { status: 404 });
  const next = { ...normalizeProvider({ ...patch, id, ...(isMemberOwner(owner) ? { shared: false } : {}) }, d.providers[i]), owner };
  // apiKey：字符串 = 换新；空串 = 清掉；不传 = 不动
  if (typeof patch?.apiKey === 'string') {
    const key = patch.apiKey.trim();
    if (key.length > 4000) throw bad('API Key 过长');
    setKey(id, key, owner);
  }
  d.providers[i] = next;
  save(owner); changed(owner);
  return publicProvider(next);
}

export function deleteProvider(id, owner) {
  owner = ownerOf(owner);
  const d = load(owner);
  const i = d.providers.findIndex((p) => p.id === id);
  if (i < 0) return false;
  d.providers.splice(i, 1);
  try { setKey(id, '', owner); } catch {}
  save(owner); changed(owner);
  return true;
}

// —— 会话里的模型 id：custom:<服务 id>:<模型 id>（模型 id 自己可以带冒号 / 斜杠）——
const CUSTOM_RE = /^custom:(p-[0-9a-f]{6,12}):(.+)$/;
export const customModelId = (pid, mid) => `custom:${pid}:${mid}`;
export const isCustomModelId = (s) => typeof s === 'string' && CUSTOM_RE.test(s);
export function parseCustomModel(s) {
  const m = typeof s === 'string' ? CUSTOM_RE.exec(s) : null;
  return m ? { pid: m[1], mid: m[2] } : null;
}

/** 解析成 { provider, model }：服务被删 / 停用、模型被删 / 关掉时回 null（调用方给人话错误）。「显示在模型列表」关着不影响。 */
/** owner = 谁的注册表（会话属主的 owner 键；不传 = 主机管理员）。 */
export function resolveCustomModel(s, owner) {
  const r = parseCustomModel(s);
  if (!r) return null;
  const provider = findProvider(r.pid, owner);
  if (!provider || !provider.enabled) return null;
  const model = provider.models.find((m) => m.id === r.mid && m.enabled);
  return model ? { provider, model } : null;
}

/** 解析不到时怎么跟他说：是他自己的服务（在 Claude 里填的，或他模型中心里的）、只是现在不给用，就说不给用的原因；别的（删了、停用了）回 ''。 */
export function customClosedReason(s, owner) {
  const r = parseCustomModel(s), key = plainKey(ownerOf(owner));
  if (!r || !isMemberOwner(key)) return '';
  const inHub = savedHubOf(key)?.listHubServices().some((x) => 'p-' + serviceHash(HUB_PLUGIN, x.id, 10) === r.pid);
  if (!inHub && !getProvider(r.pid, key)) return '';
  const g = (inHub ? ownHubGate : ownKeysGate)(owner);
  return g.ok ? '' : OWN_KEYS_CLOSED[g.why];
}

/** 这个模型是不是他自己服务里的（花他自己的 Key，不是管理员共享的那份）。官方模型、认不出的都回 false。 */
export function ownsCustomModel(model, ctx) {
  const owner = isCustomModelId(model) ? customOwner(ctx) : null;
  const r = owner ? resolveCustomModel(model, owner) : null;
  return !!r && (r.provider.owner || owner) === owner;
}

/**
 * 用量页给旧记录归类用：这个成员加过自己的服务没有，哪些型号只在他自己的服务里有。从没加过 → null。
 * 删光了服务也算加过（文件还在）：以前那些记录说不准花的是谁的。
 */
export function memberProviderModels(owner) {
  if (!existsSync(path.join(dirOf(owner), 'providers.json'))) return null;
  const names = (list) => new Set(list.flatMap((p) => (p.models || []).map((m) => m.id)));
  const lent = names(sharedProviders(owner));
  return { only: new Set([...names(load(owner).providers)].filter((m) => !lent.has(m) && !/^claude[-_.]/i.test(m))) };
}

/** 删号：他自己填的服务连同 Key 一起删（不论他的数据是删还是归档）。只认成员，管理员那份动不了。 */
export function dropMemberProviders(owner) {
  if (!isMemberOwner(owner)) return;
  rmSync(dirOf(owner), { recursive: true, force: true });
  regs.delete(owner);
}

/** 模型档位表里最高的「开着」的一档（Ultracode = 这一档 + 动态工作流）；表空 / 只有关闭档 → ''（厂商默认）。 */
export function customTopTier(model) {
  const on = ((model && model.efforts) || []).filter((t) => !OFF_TIER_IDS.includes(t.id));
  return on.length ? on[on.length - 1].id : '';
}

/** 这个档位 id 是不是该自定义模型档位表里的（chat 路由校验请求里的 effort 用）。 */
export function customEffortOk(modelId, e, owner) {
  if (typeof e !== 'string' || !TIER_ID_RE.test(e)) return false;
  const r = resolveCustomModel(modelId, owner);
  return !!(r && (r.model.efforts || []).some((t) => t.id === e));
}

// fast mode（`speed:"fast"` + beta 头 fast-mode-2026-02-01）只有 Anthropic 官方 API 认。支持哪些型号靠真探测：
// 代理对官方地址的每个启用模型打一次 max_tokens=1 的带 speed 请求（claude-providers-proxy.mjs 的 ensureFastProbes），
// 200 / fast 额度 429 = 支持，400「does not support the `speed` parameter」= 不支持，结果按型号落盘（fast-probe.json，7 天复探）。
// 还没探出来（刚加的服务、网络错）先按实测表：2026-10-23 真 key 逐个打，Opus 5.5 / 5 / 4.8 / 4.6 回 200；
// Opus 4.7、Fable 5 / 5.1、Sonnet、Haiku 回 400。订阅号那条路（CLI settings.fastMode）的支持表在 capabilities.mjs，两边不一样。
// Fable 5.2（2026-11-09）按官方文档支持 fast（$16/$80），先进表，真探测结果照旧盖过它。
// 2026-11-13：去掉 Opus 4.6（带 speed 也回 200，但官方写明按标准速度跑，usage.speed 是 standard——开关是假的）
// 与 Opus 4.8（fast 已弃用，2026-11-30 移除，之后带 speed 直接报错）。
const API_FAST = new Set(['claude-fable-5-2', 'claude-opus-5-5', 'claude-opus-5']);
const FAST_NEVER = new Set(['claude-opus-4-8', 'claude-opus-4-6']);
const FAST_HOSTS = new Set(['api.anthropic.com']);
const isFirstPartyHost = (u) => { try { return FAST_HOSTS.has(new URL(u).hostname); } catch { return false; } };
export function _fastHostForTests(h) { FAST_HOSTS.add(h); }
const FAST_FILE = path.join(PROVIDERS_DIR, 'fast-probe.json');
export const FAST_PROBE_TTL = 7 * 86400_000;
let fastProbes = null;   // 型号 id → { ok, at }（官方 API 上型号支不支持 fast 跟账号无关，按型号记）
const probes = () => (fastProbes ||= (() => { const j = readJson(FAST_FILE, {}); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; })());
const bareId = (id) => String(id).replace(/\[1m\]$/i, '');
/** 这个服务能不能开 fast：Anthropic 协议 + 官方 api.anthropic.com。 */
// 请求真到 Anthropic 官方接口的服务（官方 key 直连 / 经自家代理转官方）。自动模式的安全检查只在官方接口上跑，
// 别的服务上自动模式会把每个要检查的动作都拒掉（runtime/auto-mode-reach.mjs）
export const firstPartyProvider = (p) => !!(p && p.protocol === 'anthropic' && (isFirstPartyHost(p.baseUrl) || FAST_HOSTS.has(p.upstream)));
export const fastCapableProvider = firstPartyProvider;
/** 这个服务的请求实际发到哪台主机：模型中心发布的看它给的上游，自己填地址的看地址。 */
export function upstreamHost(p) {
  if (p && p.upstream) return p.upstream;
  try { return new URL(p.baseUrl).hostname.toLowerCase(); } catch { return ''; }
}
/** 探测结果：true / false；null = 没探过或过期（该探了）。 */
export function fastProbe(modelId) {
  const r = probes()[bareId(modelId)];
  return r && typeof r.ok === 'boolean' && Date.now() - (r.at || 0) < FAST_PROBE_TTL ? r.ok : null;
}
/** 记一次探测结果；回 true = 结论变了（调用方据此通知在线客户端刷新菜单）。 */
export function recordFastProbe(modelId, ok) {
  const id = bareId(modelId), m = probes();
  const was = fastProbe(id);
  m[id] = { ok: !!ok, at: Date.now() };
  try { writeJson(FAST_FILE, m, 2); } catch {}
  return was !== !!ok;
}
export function _resetFastProbesForTests(map = {}) { fastProbes = map; }
/** 这个自定义模型能不能开 fast：官方 API 服务上、探测说支持（没探出来按实测表）。 */
export function customSupportsFast(provider, model) {
  if (!fastCapableProvider(provider) || !model || FAST_NEVER.has(bareId(model.id))) return false;   // FAST_NEVER：落盘的旧探测结果（4.6 的「200 即支持」）也不认
  const probed = fastProbe(model.id);
  return probed ?? API_FAST.has(bareId(model.id));
}

/**
 * 这个自定义模型能选的速度档（不含 Standard）：OpenAI 协议、型号带 speeds 的（模型中心的官方 OpenAI 服务）按它给的；
 * 官方 Anthropic 服务上能开 fast 的 → ['fast']；别的 → []。菜单（customModelsView）与本机代理都按它判。
 */
export function customSpeeds(provider, model) {
  if (!provider || !model) return [];
  if (provider.protocol === 'openai' && cleanSpeeds(model.speeds).length) return cleanSpeeds(model.speeds);
  return customSupportsFast(provider, model) ? ['fast'] : [];
}

/**
 * 模型选择器用的扁平清单：启用的服务里启用的对话模型。服务关了「显示在模型列表」的照样列出、标 hidden——
 * 正在用它的会话芯片要取名字，菜单只在它是当前模型时才露出来。
 */
export function customModelsView(owner) {
  const out = [];
  for (const p of usableProviders(owner)) {
    if (!p.enabled) continue;
    // 管理员共享过来的：不给地址（managed = 菜单里标「管理员共享」）
    const managed = p.owner !== ownerOf(owner);
    for (const m of p.models) {
      if (!m.enabled || m.kind !== 'chat') continue;
      out.push({
        id: customModelId(p.id, m.id), name: m.label, provider: p.id, providerName: p.name, preset: p.preset,
        // 自己那份模型中心的服务，地址是带键的本机网关：给界面认品牌用的换成真实上游主机
        baseUrl: managed ? '' : p.viaGateway ? (p.upstream ? 'https://' + p.upstream : '') : p.baseUrl,
        ...(managed ? { managed: true } : {}), ...(p.plugin ? { plugin: p.plugin.name } : {}),
        thinking: m.thinking, vision: m.vision, contextWindow: m.contextWindow,
        // 上下文窗口的来源（api / probe / user 实打实；table / guess / default 是估的）：菜单徽章据此加「≈」，同编辑器
        ctxSource: (m.source && m.source.contextWindow) || '',
        efforts: (m.efforts || []).map((t) => ({ id: t.id, name: t.name })), effortDefault: m.effortDefault || '', alwaysThinks: !!m.alwaysThinks,
        isDefault: p.defaultModel === m.id, hidden: p.showInPicker === false,
        fast: customSupportsFast(p, m),
        // 速度档（12-12）：能选的非 Standard 档（customSpeeds）。菜单有档才出速度分段
        speeds: customSpeeds(p, m),
        // 自动模式用不了（安全检查只在官方接口上跑）：权限模式菜单据此把「自动」置灰
        ...(firstPartyProvider(p) ? {} : { noAuto: true }),
        // 本机模型（插件标了 local）：菜单行小字写「已加载 / 用时加载」。这份清单只给前端菜单（hello 与总线 claude.providers），
        // 不进系统提示（那边是 subagentModelCatalog，只带 local），所以 loaded 放这里不碍会话签名与提示缓存
        ...(m.local === true ? { local: true, loaded: !!m.loaded } : {}),
      });
    }
  }
  return out;
}

// —— 子 agent 跨服务调度（设置 › Claude › 对话 › 子 agent 调度偏好）——
// 动态工作流的 agent({model}) 收任意字符串、CLI 原样写进 body.model，代理据此把这个子 agent 的请求转到对应服务。
// 给 Claude 看的模型名：全服唯一就用型号 id 本身（好写、不易抄错），重名的用 custom:<服务>:<型号>。
function chatModels(owner) {
  const out = [];
  for (const p of usableProviders(owner)) {
    if (!p.enabled) continue;
    for (const m of p.models) if (m.enabled && m.kind === 'chat') out.push({ provider: p, model: m });
  }
  return out;
}

/** 按子 agent 写的模型名找 { provider, model }：custom:<服务>:<型号> 精确；裸型号 id 不分大小写、全服只有一个才算。 */
export function resolveSubagentModel(name, owner) {
  if (typeof name !== 'string' || !name) return null;
  if (isCustomModelId(name)) return resolveCustomModel(name, owner);
  const n = name.replace(/\[1m\]$/i, '').toLowerCase();
  const hits = chatModels(owner).filter((x) => x.model.id.toLowerCase() === n);
  return hits.length === 1 ? hits[0] : null;
}

/** 这个 owner 看得见的服务里叫这个裸型号 id 的全部模型，停用的与非对话的也算（只用来说清点名的型号为什么用不了）。 */
export function subagentCandidates(name, owner) {
  const n = String(name || '').toLowerCase();
  return usableProviders(owner).flatMap((p) => p.models.filter((m) => m.id.toLowerCase() === n)
    .map((m) => ({ provider: p, model: m, enabled: !!(p.enabled && m.enabled), kind: m.kind })));
}

/** 可派给子 agent 的模型清单（系统提示里列给 Claude）：[{ name, label, provider, contextWindow, vision, efforts, pid }]（pid = 服务 id）。 */
export function subagentModelCatalog(owner) {
  // 本机模型（插件标了 local）：照常列上、带 local（成本记 0，阶梯只在没有云端模型够得着时才挑它，见 model-ratings ladderOf）。
  // 不按 loaded 筛：这份清单进系统提示，加载 / 卸载一翻就改提示词，主机上所有会话的提示缓存全失效；没加载的模型路由会按需加载
  const all = chatModels(owner);
  const count = new Map();
  for (const x of all) { const k = x.model.id.toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
  return all.map(({ provider: p, model: m }) => ({
    name: count.get(m.id.toLowerCase()) > 1 ? customModelId(p.id, m.id) : m.id,
    label: m.label || m.id, provider: p.name, contextWindow: m.contextWindow || 0, vision: !!m.vision,
    efforts: (m.efforts || []).map((t) => t.id),
    pid: p.id,
    ...(m.local === true ? { local: true } : {}),
  }));
}

// —— 子 agent 调用策略的成本口径（runtime/model-ratings.mjs）：服务的真实上游地址 ——
// 第三方服务按真实地址认 plan（runtime/dispatch-chart.mjs 的 planOfBaseUrl）。模型中心发布的服务（插件 model-hub）在这里的 baseUrl
// 是本机网关，要回模型中心取它自己的地址：各线路地址不一致时取第一条启用的线路（线路地址空 = 用服务的）。
// 模型中心的服务视图要解密钥、读目录，按插件服务的 rev 缓存一份 id → 地址（模型中心每次改动都会重新发布，rev 跟着变）。
let hubUrlCache = { rev: -1, map: null };
function hubRealUrls() {
  const r = modelServicesRev();
  if (hubUrlCache.rev === r && hubUrlCache.map) return hubUrlCache.map;
  const map = new Map();
  try {
    for (const h of listHubServices()) {
      const line = (h.lines || []).find((l) => l && l.enabled !== false);
      map.set(h.id, (line && line.baseUrl) || h.baseUrl || '');
    }
  } catch (e) { console.error('[claude-providers] 读不出模型中心的服务地址：', e?.message || e); }
  hubUrlCache = { rev: r, map };
  return map;
}

/** 服务 id → 它真实的上游地址（模型中心的服务回模型中心里填的地址）；找不到服务 / Vertex 这类没有固定地址的 → null。 */
export function subagentServiceUrl(providerId, owner) {
  if (typeof providerId !== 'string' || !providerId) return null;
  const p = findProvider(providerId, ownerOf(owner));
  if (!p) return null;
  if (p.viaGateway) return p.realUrl || null;
  if (!p.plugin || p.plugin.id !== HUB_PLUGIN) return p.baseUrl || null;
  const s = modelServices('claude').find((x) => x.plugin === HUB_PLUGIN && 'p-' + serviceHash(x.plugin, x.sid, 10) === p.id);
  return (s && hubRealUrls().get(s.sid)) || null;   // Vertex（vertex-c / vertex-d）不在模型中心的服务列表里 → null
}

/** 模型服务（modelServices 给的那种）真实的上游地址；没有固定地址的 → ''。 */
export const modelServiceUrl = (s) => s.realUrl || (s.plugin === HUB_PLUGIN ? hubRealUrls().get(s.sid) : s.baseUrl) || '';

export function _resetProvidersForTests() { regs.clear(); }
