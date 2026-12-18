// 模型中心 › 搜索资源的预设目录与模型中心服务识别。
// 分为两类：
//   1. 可复用模型中心凭据（HUB_KINDS）：Vertex AI、智谱、小米 MiMo、Kimi Coding、通义 DashScope、Gemini API、DeepSeek、OpenAI；
//   2. 专用纯搜索 API（DEDICATED_KINDS）：Tavily、博查 Bocha、Exa、Brave Search、Serper、SearXNG、DuckDuckGo、自定义 HTTP JSON。

export const LANG_PREFS = Object.freeze(['all', 'zh', 'en', 'zhOnly', 'enOnly']);
export const CRED_MODES = Object.freeze(['hub', 'own', 'none']);
export const AUTH_STYLES = Object.freeze(['bearer', 'x-api-key', 'none']);
export const CACHE_MINUTES = Object.freeze([0, 5, 15, 60]);
export const FETCH_MODES = Object.freeze(['snippet', 'short', 'browser']);

export const AGENT_KEYS = Object.freeze(['claude', 'codex', 'agy', 'dimensio']);
export const AGENT_SCOPES = Object.freeze(['non_native', 'all', 'off']);
export const AGENT_MODES = Object.freeze({
  claude: Object.freeze(['proxy', 'mcp']),
  codex: Object.freeze(['dynamic', 'proxy_loop']),
  agy: Object.freeze(['hybrid', 'hook', 'native_only']),
  dimensio: Object.freeze(['native_first', 'chain_only']),
});

export const DEFAULT_AGENTS = Object.freeze({
  claude: Object.freeze({ scope: 'non_native', mode: 'proxy', preferUpstream: true, route: 'global' }),
  codex: Object.freeze({ scope: 'non_native', mode: 'dynamic', preferUpstream: true, route: 'global' }),
  agy: Object.freeze({ scope: 'non_native', mode: 'hybrid', preferUpstream: true, route: 'global' }),
  dimensio: Object.freeze({ enabled: true, mode: 'native_first', route: 'global' }),
});

export const DEFAULT_BUDGET = Object.freeze({
  maxResults: 6,
  maxChars: 600,
  timeoutSec: 25,
  cacheMin: 15,
  fetchMode: 'snippet',
  shareMembers: false,
});

export const SEARCH_PRESETS = Object.freeze([
  // —— 专用搜索 API ——
  {
    kind: 'tavily', category: 'dedicated', name: 'Tavily', logo: 'tavily',
    baseUrl: 'https://api.tavily.com/search',
    defaultLang: 'en', defaultProxy: true, authStyle: 'bearer', needsKey: true,
    modes: ['basic', 'advanced'], defaultMode: 'basic',
    keyPlaceholder: 'tvly-...',
    note: 'AI 专用搜索，英文与技术文档质量高',
  },
  {
    kind: 'bocha', category: 'dedicated', name: '博查 Bocha', logo: 'bocha',
    baseUrl: 'https://api.bochaai.com/v1/web-search',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'bearer', needsKey: true,
    modes: ['summary', 'raw'], defaultMode: 'summary',
    keyPlaceholder: 'sk-...',
    note: '中文与国内网页搜索，摘要完整且免代理',
  },
  {
    kind: 'exa', category: 'dedicated', name: 'Exa', logo: 'exa',
    baseUrl: 'https://api.exa.ai/search',
    defaultLang: 'en', defaultProxy: true, authStyle: 'x-api-key', needsKey: true,
    modes: ['auto', 'neural', 'keyword'], defaultMode: 'auto',
    keyPlaceholder: 'exa-...',
    note: '语义检索，适合论文、技术博客与代码库',
  },
  {
    kind: 'brave', category: 'dedicated', name: 'Brave Search', logo: 'brave',
    baseUrl: 'https://api.search.brave.com/res/v1/web/search',
    defaultLang: 'en', defaultProxy: true, authStyle: 'x-api-key', needsKey: true,
    modes: ['web'], defaultMode: 'web',
    keyPlaceholder: 'BSA...',
    note: '独立网页索引，稳定且无 LLM 额外开销',
  },
  {
    kind: 'serper', category: 'dedicated', name: 'Serper', logo: 'serper',
    baseUrl: 'https://google.serper.dev/search',
    defaultLang: 'en', defaultProxy: true, authStyle: 'x-api-key', needsKey: true,
    modes: ['search', 'news'], defaultMode: 'search',
    keyPlaceholder: 'Serper API Key',
    note: 'Google 搜索结果接口，低延迟',
  },
  {
    kind: 'searxng', category: 'dedicated', name: 'SearXNG', logo: 'searxng',
    baseUrl: 'http://127.0.0.1:8888/search',
    defaultLang: 'all', defaultProxy: false, authStyle: 'none', needsKey: false,
    modes: ['json'], defaultMode: 'json',
    keyPlaceholder: '',
    note: '自托管元搜索引擎，免 Key 且可聚合多源',
  },
  {
    kind: 'ddg', category: 'dedicated', name: 'DuckDuckGo', logo: 'ddg',
    baseUrl: 'https://html.duckduckgo.com/html/',
    defaultLang: 'all', defaultProxy: true, authStyle: 'none', needsKey: false,
    modes: ['html'], defaultMode: 'html',
    keyPlaceholder: '',
    note: '零配置免 Key 兜底，需可出海网络',
  },
  {
    kind: 'custom', category: 'dedicated', name: '自定义 HTTP JSON', logo: 'custom',
    baseUrl: '',
    defaultLang: 'all', defaultProxy: false, authStyle: 'bearer', needsKey: false,
    modes: ['post', 'get'], defaultMode: 'post',
    keyPlaceholder: 'Bearer Token（可选）',
    note: '对接任意返回 JSON 结果列表的搜索服务',
  },
  // —— 模型厂商自带搜索（可复用模型中心服务，也可单独配 Key） ——
  {
    kind: 'vertex', category: 'hub', name: 'Vertex AI', logo: 'vertexai-color',
    baseUrl: 'https://aiplatform.googleapis.com',
    defaultLang: 'all', defaultProxy: true, authStyle: 'none', needsKey: false,
    modes: ['gemini-3.5-flash', 'gemini-helium', 'gemini-4-neon', 'gemini-3.1-pro-preview', 'gemini-4-argon'], defaultMode: 'gemini-3.5-flash',
    keyPlaceholder: '',
    note: 'Google Search Grounding，复用已上传的 Vertex 凭据',
  },
  {
    kind: 'zhipu', category: 'hub', name: '智谱 Web Search', logo: 'zhipu-color',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4/web_search',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'bearer', needsKey: true,
    modes: ['search_std', 'search_pro', 'search_pro_sogou', 'search_pro_quark'], defaultMode: 'search_std',
    keyPlaceholder: '智谱 API Key',
    note: '智谱独立搜索接口，中文结果稳定',
  },
  {
    kind: 'mimo', category: 'hub', name: '小米 MiMo', logo: 'xiaomi',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'bearer', needsKey: true,
    modes: ['mimo-v2.6-flash'], defaultMode: 'mimo-v2.6-flash',
    keyPlaceholder: '按量付费 API Key（非 tp-）',
    note: '联网搜索插件仅对按量 Key 开放，Token Plan 需单独配 Key',
  },
  {
    kind: 'kimi', category: 'hub', name: 'Kimi 搜索', logo: 'kimi-color',
    baseUrl: 'https://api.kimi.com/coding/v1/search',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'bearer', needsKey: true,
    modes: ['coding'], defaultMode: 'coding',
    keyPlaceholder: 'Kimi for Coding Key',
    note: 'Kimi 订阅端点自带纯搜索接口',
  },
  {
    kind: 'qwen', category: 'hub', name: '通义 DashScope', logo: 'qwen-color',
    baseUrl: 'https://dashscope.aliyuncs.com',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'bearer', needsKey: true,
    modes: ['turbo', 'max'], defaultMode: 'turbo',
    keyPlaceholder: 'sk-...',
    note: '阿里云百炼联网搜索，含中文出处',
  },
  {
    kind: 'gemini', category: 'hub', name: 'Gemini API', logo: 'gemini-color',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultLang: 'all', defaultProxy: true, authStyle: 'x-api-key', needsKey: true,
    modes: ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-helium'], defaultMode: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza...',
    note: 'Gemini Google Search Grounding',
  },
  {
    kind: 'deepseek', category: 'hub', name: 'DeepSeek', logo: 'deepseek-color',
    baseUrl: 'https://api.deepseek.com/anthropic/v1/messages',
    defaultLang: 'zh', defaultProxy: false, authStyle: 'x-api-key', needsKey: true,
    modes: ['deepseek-chat'], defaultMode: 'deepseek-chat',
    keyPlaceholder: 'sk-...',
    note: 'DeepSeek 官方联网搜索',
  },
  {
    kind: 'openai', category: 'hub', name: 'OpenAI Web Search', logo: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultLang: 'en', defaultProxy: true, authStyle: 'bearer', needsKey: true,
    modes: ['low', 'medium', 'high'], defaultMode: 'medium',
    keyPlaceholder: 'sk-...',
    note: 'OpenAI Responses 内置网页搜索',
  },
]);

const PRESET_MAP = new Map(SEARCH_PRESETS.map((p) => [p.kind, p]));
export const ALL_SEARCH_KINDS = Object.freeze(SEARCH_PRESETS.map((p) => p.kind));
export const HUB_SEARCH_KINDS = Object.freeze(SEARCH_PRESETS.filter((p) => p.category === 'hub').map((p) => p.kind));

export function presetOf(kind) {
  return PRESET_MAP.get(String(kind || '')) || null;
}

/** 根据模型中心服务的地址 / native 标记推断它自带哪种搜索能力（识别不出返回 ''）。 */
export function detectHubSearchKind(service) {
  if (!service || typeof service !== 'object') return '';
  if (service.kind === 'chatgpt') return '';
  const native = String(service.native || '').toLowerCase();
  if (native === 'zhipu') return 'zhipu';
  if (native === 'mimo') return 'mimo';
  if (native === 'kimi') return 'kimi';
  if (native === 'qwen') return 'qwen';
  if (native === 'gemini') return 'gemini';
  if (native === 'openai') return 'deepseek';
  const raw = String(service.baseUrl || '').trim();
  if (!raw) return '';
  let host = '', pathname = '';
  try {
    const u = new URL(raw);
    host = u.hostname.toLowerCase();
    pathname = u.pathname.toLowerCase();
  } catch { return ''; }
  if (host === 'open.bigmodel.cn' || host.endsWith('.bigmodel.cn') || host === 'api.z.ai') return 'zhipu';
  if (host.includes('xiaomimimo.com')) return 'mimo';
  if (host === 'api.kimi.com' && pathname.includes('/coding')) return 'kimi';
  if (host.includes('dashscope')) return 'qwen';
  if (host === 'generativelanguage.googleapis.com') return 'gemini';
  if (host === 'api.deepseek.com') return 'deepseek';
  if (host === 'api.openai.com') return 'openai';
  return '';
}

/** 判断一组模型中心服务的 Key 里，第一条启用的 Key 是否是小米 Token Plan（tp- 开头）。 */
export function isMimoTokenPlan(auth) {
  if (!auth) return false;
  const active = (auth.lines || []).filter((l) => l.enabled !== false && l.key);
  if (!active.length) return false;
  return active.every((l) => String(l.key).trim().startsWith('tp-'));
}
