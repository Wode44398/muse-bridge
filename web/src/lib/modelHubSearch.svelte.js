// 模型中心 › 搜索资源的前端状态与接口层。
// 后端：src/routes/model-hub-search.mjs（/api/model-hub/search*）。
import { api } from './api.js';
import { asked } from './latestRead.js';
import { me } from './state.svelte.js';
import { recall, remember } from './lastKnown.js';
import { t, tr } from './i18n.js';

const SNAP_KEYS = ['ok', 'sources', 'hubCandidates', 'presets', 'hubPresets', 'agents', 'budget'];

function readSnap(obj) {
  if (!obj || typeof obj !== 'object' || !obj.ok) return {};
  const out = {};
  for (const k of SNAP_KEYS) if (k in obj) out[k] = obj[k];
  return out;
}

export const hubSearch = $state({
  ok: false,
  loading: false,
  err: '',
  sources: [],
  hubCandidates: [],
  presets: [],
  hubPresets: [],
  agents: {
    claude: { scope: 'non_native', mode: 'proxy', preferUpstream: true, route: 'global' },
    codex: { scope: 'non_native', mode: 'dynamic', preferUpstream: true, route: 'global' },
    agy: { scope: 'non_native', mode: 'hybrid', preferUpstream: true, route: 'global' },
    dimensio: { enabled: true, mode: 'native_first', route: 'global' },
  },
  budget: {
    maxResults: 6,
    maxChars: 600,
    timeoutSec: 25,
    cacheMin: 15,
    fetchMode: 'snippet',
    shareMembers: false,
  },
  probingAll: false,
  probingIds: {},
  ...readSnap(recall('hub-search')),
});

function humanErr(err) {
  if (err && !err.status && !err.body && (err.name === 'TypeError' || err.name === 'AbortError')) return t('无法连接服务器');
  if (err && err.status === 403 && !(err.body && err.body.error)) return t('没有权限');
  if (err && typeof err.body === 'string' && /^\s*</.test(err.body)) return t('服务器响应异常（HTTP {s}）', { s: err.status });
  return tr((err && err.body && (err.body.error || (typeof err.body === 'string' ? err.body : ''))) || (err && err.message) || String(err));
}

function adopt(data) {
  if (!data || typeof data !== 'object') return;
  if (Array.isArray(data.sources)) hubSearch.sources = data.sources;
  if (Array.isArray(data.hubCandidates)) hubSearch.hubCandidates = data.hubCandidates;
  if (Array.isArray(data.presets)) hubSearch.presets = data.presets;
  if (Array.isArray(data.hubPresets)) hubSearch.hubPresets = data.hubPresets;
  if (data.agents && typeof data.agents === 'object') hubSearch.agents = data.agents;
  if (data.budget && typeof data.budget === 'object') hubSearch.budget = data.budget;
  hubSearch.ok = true;
  hubSearch.err = '';
  remember('hub-search', readSnap(hubSearch));
}

let inflight = null;
let queued = null;

export function loadHubSearch(force = false) {
  if (me.kind !== 'admin') return Promise.resolve();
  if (inflight) {
    if (!force) return inflight;
    return (queued ||= inflight.then(() => { queued = null; return loadHubSearch(); }));
  }
  hubSearch.loading = true;
  inflight = asked(api.get('/api/model-hub/search'))
    .then((r) => { if (queued && hubSearch.ok) return; adopt(r || {}); })   // 后面还排着一次的，这次多半是写入之前发出的
    .catch((e) => {
      if (e && [401, 403, 404].includes(e.status)) {
        hubSearch.ok = false;
        hubSearch.err = '';
        remember('hub-search', null);
      } else {
        hubSearch.err = humanErr(e);
      }
    })
    .finally(() => {
      hubSearch.loading = false;
      inflight = null;
    });
  return inflight;
}

async function postSearch(subpath, body = {}) {
  let res;
  try {
    res = await api.post('/api/model-hub/search/' + subpath.replace(/^\/+/, ''), body);
  } catch (e) {
    throw new Error(humanErr(e));
  }
  if (res && res.error) throw new Error(tr(res.error));
  if (res?.overview) adopt(res.overview);
  return res || {};
}

export const createSearchSource = (body) => postSearch('source/create', body);
export const updateSearchSource = (id, patch) => postSearch('source/update', { id, patch });
export const deleteSearchSource = (id) => postSearch('source/delete', { id });
export const reorderSearchSources = (ids) => postSearch('source/reorder', { ids });
export const updateSearchAgent = (agent, patch) => postSearch('agent', { agent, patch });
export const updateSearchBudget = (patch) => postSearch('budget', patch);
export const simulateSearch = (body) => postSearch('simulate', body);

export async function probeSearchSource(id, query = '') {
  hubSearch.probingIds = { ...hubSearch.probingIds, [id]: true };
  try {
    return await postSearch('source/probe', { id, ...(query ? { query } : {}) });
  } finally {
    const next = { ...hubSearch.probingIds };
    delete next[id];
    hubSearch.probingIds = next;
  }
}

export async function probeAllSearchSources() {
  if (hubSearch.probingAll) return null;
  hubSearch.probingAll = true;
  try {
    return await postSearch('probe-all', {});
  } finally {
    hubSearch.probingAll = false;
  }
}

// —— 纯视图计算函数 ——
export function langLabel(code) {
  if (code === 'zh') return t('中文优先');
  if (code === 'en') return t('英文优先');
  if (code === 'zhOnly') return t('仅中文');
  if (code === 'enOnly') return t('仅英文');
  return t('中英通用');
}

export function cacheLabel(min) {
  if (min === 0) return t('关闭');
  if (min === 5) return t('5 分钟');
  if (min === 60) return t('1 小时');
  return t('15 分钟');
}

export function fetchModeLabel(mode) {
  if (mode === 'short') return t('摘要过短时抓取正文');
  if (mode === 'browser') return t('交由侧边浏览器');
  return t('仅用搜索摘要');
}

export function scopeLabel(scope) {
  if (scope === 'all') return t('所有模型');
  if (scope === 'off') return t('已关闭');
  return t('仅非原生模型');
}

export function healthTag(src) {
  if (!src) return null;
  if (!src.enabled || src.health === 'disabled') return { text: t('已停用'), tone: 'mute' };
  if (src.health === 'hub_off') return { text: t('模型中心已停用'), tone: 'warn' };
  if (src.health === 'hub_missing') return { text: t('原服务已删除'), tone: 'warn' };
  if (src.health === 'tp_key') return { text: t('需专用 Key'), tone: 'warn' };
  if (src.health === 'no_key') return { text: t('缺少 Key'), tone: 'warn' };
  if (src.health === 'cooldown') return { text: t('冷却中'), tone: 'warn' };
  if (src.health === 'error') return { text: t('连接异常'), tone: 'warn' };
  return { text: t('就绪'), tone: 'on' };
}

function langRank(pref, lang) {
  if (lang === 'zh') {
    if (pref === 'zhOnly' || pref === 'zh') return 0;
    if (pref === 'all') return 1;
    return 2;
  }
  if (pref === 'enOnly' || pref === 'en') return 0;
  if (pref === 'all') return 1;
  return 2;
}

/** 按当前主链与语言视图计算实际回退顺序（与后端 planSearchChain 保持完全一致）。 */
export function effectiveChain(sources, lang = 'zh', preferredId = 'global') {
  const list = Array.isArray(sources) ? sources : [];
  const eligible = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.enabled || ['hub_off', 'hub_missing', 'no_key', 'tp_key'].includes(s.health)) continue;
    if (lang === 'zh' && s.lang === 'enOnly') continue;
    if (lang === 'en' && s.lang === 'zhOnly') continue;
    eligible.push({
      s,
      index: i,
      cool: s.health === 'cooldown' ? 1 : 0,
      pin: preferredId && preferredId !== 'global' && s.id === preferredId ? 0 : 1,
      lr: langRank(s.lang, lang),
    });
  }
  eligible.sort((a, b) => (a.cool - b.cool) || (a.pin - b.pin) || (a.lr - b.lr) || (a.index - b.index));
  return eligible.map((x) => x.s);
}

export function agentSummary(agentKey, cfg, sources) {
  if (!cfg) return '';
  const pinned = cfg.route && cfg.route !== 'global' ? (sources || []).find((s) => s.id === cfg.route) : null;
  const routeTxt = pinned ? t('优先 {name}', { name: pinned.name }) : t('全局主链');
  if (agentKey === 'dimensio') {
    if (!cfg.enabled) return t('统一接管已关闭 · 使用内置后端');
    const m = cfg.mode === 'chain_only' ? t('按全局主链顺序') : t('同厂商原生优先');
    return `${m} · ${routeTxt}`;
  }
  if (cfg.scope === 'off') return t('接管已关闭 · 使用客户端默认搜索');
  let modeTxt = '';
  if (agentKey === 'claude') modeTxt = cfg.mode === 'mcp' ? t('MCP 工具 · 禁用原生搜索') : t('代理接管原生 WebSearch');
  else if (agentKey === 'codex') modeTxt = cfg.mode === 'proxy_loop' ? t('代理内模拟原生搜索') : t('动态工具 · 禁用内置搜索');
  else if (agentKey === 'agy') modeTxt = cfg.mode === 'hook' ? t('拦截并改用统一搜索') : cfg.mode === 'native_only' ? t('仅使用自带搜索') : t('自带搜索 · 补充中文 MCP');
  return `${modeTxt} · ${routeTxt}`;
}
