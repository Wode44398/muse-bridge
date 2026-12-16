// 模型中心 › 搜索资源的持久化、加密密钥管理、实时联动视图与运行时状态。
//
// 落盘：
//   <数据根>/model-hub/search.json               结构配置（搜索源排序、各 Agent 接管策略、预算与缓存，不含明文 Key）
//   <数据根>/model-hub/search-secrets/           专用搜索 Key（同 extension-secrets 的 AES-256-GCM + DPAPI，与 services.json 独立目录）
//
// 冷启动零配置：首次加载若 search.json 尚不存在，自动从当前已配好的模型中心服务（Vertex / 智谱 / 小米 / Kimi / 通义 / Gemini / DeepSeek / OpenAI）
// 与免 Key 的 DuckDuckGo 推导出一套可用的内存默认链；用户首次修改时再落盘。

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../../jsonfile.mjs';
import { readSecrets, writeSecrets } from '../../../extension-secrets.mjs';
import { listHubServices, vertexView, hubServiceAuth, hubDataDir } from '../registry.mjs';
import { BAD_KEY_RE, BAD_KEY_MSG } from '../pool.mjs';
import {
  SEARCH_PRESETS, ALL_SEARCH_KINDS, LANG_PREFS, CRED_MODES, AUTH_STYLES, CACHE_MINUTES, FETCH_MODES,
  AGENT_KEYS, AGENT_SCOPES, AGENT_MODES, DEFAULT_AGENTS, DEFAULT_BUDGET,
  presetOf, detectHubSearchKind, isMimoTokenPlan,
} from './presets.mjs';

const MAX_SOURCES = 24;
const MAX_KEYS = 12;
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const notFound = () => Object.assign(new Error('没有这个搜索源'), { status: 404 });
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');
const newId = (p) => p + randomBytes(4).toString('hex');
const clampInt = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
};

let dirOverride = '';
const baseDir = () => dirOverride || hubDataDir();
const filePath = () => path.join(baseDir(), 'search.json');
const secretsDir = () => path.join(baseDir(), 'search-secrets');

// —— 加密密钥存取 ——
const KEYS_UNREADABLE = '搜索源 Key 存储读不出来（密钥文件损坏或解不开，详情见服务器日志）：为免把已存的 Key 清掉，这次没有保存';
function secretsOrNull() {
  try { return readSecrets(secretsDir()); }
  catch (e) { console.error('[model-hub/search] Key 存储读不出来：', e?.message || e); return null; }
}
const readSecretMap = () => secretsOrNull() || {};
const secretKey = (map, sid, kid) => {
  const entry = map[`${sid}/${kid}`];
  return entry && typeof entry.key === 'string' ? entry.key : '';
};
function writeSecretChanges(changes) {
  if (!changes.length) return;
  const cur = secretsOrNull();
  if (!cur) throw Object.assign(new Error(KEYS_UNREADABLE), { status: 500 });
  const map = { ...cur };
  for (const [sid, kid, key] of changes) {
    const k = `${sid}/${kid}`;
    if (key) map[k] = { key };
    else delete map[k];
  }
  writeSecrets(secretsDir(), map);
}

// —— 运行时健康与冷却（仅在内存，重启清零） ——
const runtimeStats = new Map();
function statOf(sid) {
  let s = runtimeStats.get(sid);
  if (!s) {
    s = { ok: 0, fail: 0, lastMs: 0, lastStatus: 0, lastError: '', lastAt: 0, coolUntil: 0, coolWhy: '' };
    runtimeStats.set(sid, s);
  }
  return s;
}
export function sourceRuntimeStat(sid) { return { ...statOf(sid) }; }
export function noteSourceResult(sid, { ok = false, ms = 0, status = 0, error = '', coolMs = 0, coolWhy = '' } = {}) {
  const s = statOf(sid);
  s.lastAt = Date.now();
  s.lastMs = Math.max(0, Math.round(Number(ms) || 0));
  s.lastStatus = status || 0;
  if (ok) {
    s.ok += 1;
    s.lastError = '';
    s.coolUntil = 0;
    s.coolWhy = '';
  } else {
    s.fail += 1;
    s.lastError = String(error || (status ? `HTTP ${status}` : '请求失败')).slice(0, 220);
    if (coolMs > 0) {
      s.coolUntil = Date.now() + coolMs;
      s.coolWhy = String(coolWhy || '').slice(0, 80);
    }
  }
}
export function clearSourceCooldown(sid) {
  const s = statOf(sid);
  s.coolUntil = 0;
  s.coolWhy = '';
}

// —— 变更通知 ——
let rev = 1;
const listeners = new Set();
export function searchRev() { return rev; }
export function onSearchChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify() {
  rev += 1;
  for (const fn of listeners) { try { fn(); } catch {} }
}

// —— 规范化 ——
function normalizeUrl(raw, optional = false) {
  const s = str(raw, 500);
  if (!s) { if (optional) return ''; throw bad('接口地址不能为空'); }
  let u;
  try { u = new URL(s); } catch { throw bad('接口地址格式无效'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad('接口地址仅支持 http 或 https');
  return s.replace(/\/+$/, '');
}

function normalizeKeys(rawKeys, prevKeys = [], { lenient = false } = {}) {
  const prevById = new Map((prevKeys || []).map((k) => [k.id, k]));
  const list = Array.isArray(rawKeys) ? rawKeys : [];
  const out = [];
  const pending = []; // [kid, key]
  for (let i = 0; i < list.length && out.length < MAX_KEYS; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const old = item.id ? prevById.get(String(item.id)) : null;
    const id = old ? old.id : newId('k-');
    const label = str(item.label, 40) || old?.label || `Key ${out.length + 1}`;
    const enabled = typeof item.enabled === 'boolean' ? item.enabled : (old ? old.enabled !== false : true);
    if (typeof item.key === 'string') {
      const trimmed = item.key.trim();
      if (trimmed) {
        if (BAD_KEY_RE.test(trimmed)) {
          if (lenient) continue;
          throw bad(BAD_KEY_MSG);
        }
        pending.push([id, trimmed]);
      } else if (item.clearKey === true) {
        pending.push([id, '']);
      }
    }
    out.push({ id, label, enabled });
  }
  return { keys: out, pending };
}

function normalizeSource(raw, prev = null, { lenient = false } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const kind = String(r.kind ?? prev?.kind ?? '');
  if (!ALL_SEARCH_KINDS.includes(kind)) throw bad('不支持的搜索源类型：' + kind);
  const preset = presetOf(kind);
  const id = prev?.id || (typeof r.id === 'string' && /^s-[0-9a-f]{8}$/.test(r.id) ? r.id : newId('s-'));
  const name = str(r.name ?? prev?.name, 50) || preset.name;
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : (prev ? prev.enabled !== false : true);
  let credMode = String(r.credMode ?? prev?.credMode ?? (preset.category === 'hub' ? 'hub' : preset.needsKey ? 'own' : 'none'));
  if (!CRED_MODES.includes(credMode)) credMode = preset.category === 'hub' ? 'hub' : preset.needsKey ? 'own' : 'none';
  if (kind === 'vertex') credMode = 'hub';
  if (kind === 'ddg') credMode = 'none';

  const hubRef = credMode === 'hub'
    ? (kind === 'vertex' ? 'vertex' : str(r.hubRef ?? prev?.hubRef, 30))
    : '';
  const needUrl = kind === 'custom' || kind === 'searxng';
  const rawBase = r.baseUrl !== undefined ? r.baseUrl : (prev?.baseUrl ?? preset.baseUrl);
  let baseUrl = '';
  if (rawBase || needUrl) {
    try { baseUrl = normalizeUrl(rawBase || preset.baseUrl, !needUrl); }
    catch (e) { if (!lenient) throw e; baseUrl = preset.baseUrl; }
  }
  const authStyle = AUTH_STYLES.includes(r.authStyle) ? r.authStyle : (prev?.authStyle || preset.authStyle || 'bearer');
  const lang = LANG_PREFS.includes(r.lang) ? r.lang : (prev?.lang || preset.defaultLang || 'all');
  const mode = str(r.mode ?? prev?.mode, 80) || preset.defaultMode || '';
  const useProxy = typeof r.useProxy === 'boolean' ? r.useProxy : (prev ? prev.useProxy === true : preset.defaultProxy === true);
  const customModel = str(r.customModel ?? prev?.customModel, 100);
  const createdAt = Number.isFinite(prev?.createdAt) ? prev.createdAt : (Number.isFinite(r.createdAt) ? r.createdAt : Date.now());

  const { keys, pending } = r.keys !== undefined
    ? normalizeKeys(r.keys, prev?.keys || [], { lenient })
    : { keys: (prev?.keys || []).map((k) => ({ ...k })), pending: [] };

  // 便捷字段：新建或编辑时允许直接传单把 apiKey
  if (typeof r.apiKey === 'string' && r.apiKey.trim()) {
    const trimmed = r.apiKey.trim();
    if (BAD_KEY_RE.test(trimmed) && !lenient) throw bad(BAD_KEY_MSG);
    if (!BAD_KEY_RE.test(trimmed)) {
      if (!keys.length) keys.push({ id: newId('k-'), label: '默认 Key', enabled: true });
      pending.push([keys[0].id, trimmed]);
    }
  }

  return {
    source: { id, name, kind, enabled, credMode, hubRef, baseUrl, authStyle, lang, mode, useProxy, ...(customModel ? { customModel } : {}), keys, createdAt },
    pending,
  };
}

function normalizeAgents(raw, prev = DEFAULT_AGENTS) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const agent of AGENT_KEYS) {
    const base = prev[agent] || DEFAULT_AGENTS[agent];
    const p = src[agent] && typeof src[agent] === 'object' ? src[agent] : {};
    const allowedModes = AGENT_MODES[agent];
    if (agent === 'dimensio') {
      out.dimensio = {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : base.enabled !== false,
        mode: allowedModes.includes(p.mode) ? p.mode : base.mode,
        route: str(p.route ?? base.route, 30) || 'global',
      };
    } else {
      out[agent] = {
        scope: AGENT_SCOPES.includes(p.scope) ? p.scope : base.scope,
        mode: allowedModes.includes(p.mode) ? p.mode : base.mode,
        preferUpstream: typeof p.preferUpstream === 'boolean' ? p.preferUpstream : base.preferUpstream !== false,
        route: str(p.route ?? base.route, 30) || 'global',
      };
    }
  }
  return out;
}

function normalizeBudget(raw, prev = DEFAULT_BUDGET) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const cacheMin = CACHE_MINUTES.includes(Number(p.cacheMin)) ? Number(p.cacheMin) : (prev.cacheMin ?? DEFAULT_BUDGET.cacheMin);
  return {
    maxResults: clampInt(p.maxResults ?? prev.maxResults, 3, 15, DEFAULT_BUDGET.maxResults),
    maxChars: clampInt(p.maxChars ?? prev.maxChars, 200, 1200, DEFAULT_BUDGET.maxChars),
    timeoutSec: clampInt(p.timeoutSec ?? prev.timeoutSec, 5, 60, DEFAULT_BUDGET.timeoutSec),
    cacheMin,
    fetchMode: FETCH_MODES.includes(p.fetchMode) ? p.fetchMode : (prev.fetchMode || DEFAULT_BUDGET.fetchMode),
    shareMembers: typeof p.shareMembers === 'boolean' ? p.shareMembers : prev.shareMembers === true,
  };
}

// —— 零配置默认种子（首次未落盘时由模型中心现状推导） ——
function seedDefaultSources() {
  const out = [];
  const vx = vertexView();
  if (vx?.configured) {
    const p = presetOf('vertex');
    out.push({
      id: 's-00000001', name: 'Vertex AI', kind: 'vertex', enabled: vx.enabled !== false,
      credMode: 'hub', hubRef: 'vertex', baseUrl: p.baseUrl, authStyle: 'none',
      lang: p.defaultLang, mode: p.defaultMode, useProxy: true, keys: [], createdAt: 1,
    });
  }
  let seq = 2;
  const seenHub = new Set();
  for (const svc of listHubServices()) {
    const kind = detectHubSearchKind(svc);
    if (!kind || seenHub.has(svc.id)) continue;
    seenHub.add(svc.id);
    const p = presetOf(kind);
    out.push({
      id: `s-${String(seq++).padStart(8, '0')}`,
      name: svc.name || p.name, kind, enabled: svc.enabled !== false,
      credMode: 'hub', hubRef: svc.id, baseUrl: p.baseUrl, authStyle: p.authStyle,
      lang: p.defaultLang, mode: p.defaultMode, useProxy: p.defaultProxy, keys: [], createdAt: seq,
    });
  }
  // 免 Key 兜底排最后
  const ddg = presetOf('ddg');
  out.push({
    id: 's-000000dd', name: ddg.name, kind: 'ddg', enabled: true,
    credMode: 'none', hubRef: '', baseUrl: ddg.baseUrl, authStyle: 'none',
    lang: ddg.defaultLang, mode: ddg.defaultMode, useProxy: true, keys: [], createdAt: 999,
  });
  return out;
}

let state = null;
function load() {
  if (state) return state;
  const fp = filePath();
  const raw = existsSync(fp) ? readJson(fp, null) : null;
  if (!raw || typeof raw !== 'object') {
    state = {
      persisted: false,
      sources: seedDefaultSources(),
      agents: normalizeAgents({}, DEFAULT_AGENTS),
      budget: normalizeBudget({}, DEFAULT_BUDGET),
    };
    return state;
  }
  const sources = [];
  for (const s0 of Array.isArray(raw.sources) ? raw.sources : []) {
    try {
      const { source } = normalizeSource(s0, null, { lenient: true });
      if (!sources.some((x) => x.id === source.id)) sources.push(source);
    } catch (e) {
      console.error('[model-hub/search] 跳过异常搜索源：', e?.message || e);
    }
  }
  state = {
    persisted: true,
    sources,
    agents: normalizeAgents(raw.agents, DEFAULT_AGENTS),
    budget: normalizeBudget(raw.budget, DEFAULT_BUDGET),
  };
  return state;
}

function save() {
  const d = load();
  mkdirSync(baseDir(), { recursive: true });
  writeJson(filePath(), {
    v: 1,
    sources: d.sources,
    agents: d.agents,
    budget: d.budget,
  }, 2);
  d.persisted = true;
}

// —— 实时联动健康评估与前端视图 ——
function evaluateSource(src, secMap, hubById, vx) {
  const preset = presetOf(src.kind);
  const st = statOf(src.id);
  const now = Date.now();
  let hubLinked = null;
  let health = 'ready';
  let healthNote = '';
  let tpKeyWarn = false;

  const keysView = (src.keys || []).map((k) => {
    const val = secretKey(secMap, src.id, k.id);
    return { id: k.id, label: k.label, enabled: k.enabled !== false, hasKey: !!val, keyTail: val ? val.slice(-4) : '' };
  });

  if (!src.enabled) {
    health = 'disabled';
  } else if (src.credMode === 'hub') {
    if (src.kind === 'vertex' || src.hubRef === 'vertex') {
      hubLinked = { id: 'vertex', name: 'Vertex AI', enabled: !!vx?.enabled, configured: !!vx?.configured };
      if (!vx?.configured) { health = 'no_key'; healthNote = '未配置 Vertex 凭据'; }
      else if (!vx?.enabled) { health = 'hub_off'; healthNote = '模型中心已停用 Vertex AI'; }
    } else {
      const svc = hubById.get(src.hubRef);
      if (!svc) {
        health = 'hub_missing';
        healthNote = '关联的模型中心服务已删除';
      } else {
        const auth = hubServiceAuth(svc.id);
        const hasKey = (auth?.lines || []).some((l) => l.enabled !== false && (svc.authStyle === 'none' || !!l.key));
        hubLinked = { id: svc.id, name: svc.name, enabled: svc.enabled !== false, hasKey };
        if (svc.enabled === false) {
          health = 'hub_off';
          healthNote = '模型中心已停用原服务';
        } else if (!hasKey) {
          health = 'no_key';
          healthNote = '原服务缺少可用 Key';
        } else if (src.kind === 'mimo' && isMimoTokenPlan(auth)) {
          tpKeyWarn = true;
          health = 'tp_key';
          healthNote = 'Token Plan (tp-) Key 不支持联网搜索，请切为单独按量 Key';
        }
      }
    }
  } else if (src.credMode === 'own') {
    const hasOwnKey = keysView.some((k) => k.enabled && k.hasKey);
    if (preset?.needsKey && !hasOwnKey) {
      health = 'no_key';
      healthNote = '未填写专用 API Key';
    } else if (src.kind === 'mimo') {
      const activeRaw = (src.keys || []).filter((k) => k.enabled !== false).map((k) => secretKey(secMap, src.id, k.id)).filter(Boolean);
      if (activeRaw.length && activeRaw.every((k) => k.startsWith('tp-'))) {
        tpKeyWarn = true;
        health = 'tp_key';
        healthNote = 'Token Plan (tp-) Key 不支持联网搜索，请改填按量 Key';
      }
    }
  } else if (src.kind === 'custom' && !src.baseUrl) {
    health = 'no_key';
    healthNote = '未填写接口地址';
  }

  if (health === 'ready' && st.coolUntil > now) {
    health = 'cooldown';
    healthNote = st.coolWhy || '冷却中';
  } else if (health === 'ready' && st.lastError && st.fail > 0 && st.ok === 0) {
    health = 'error';
    healthNote = st.lastError;
  }

  return {
    id: src.id,
    name: src.name,
    kind: src.kind,
    category: preset?.category || 'dedicated',
    logo: preset?.logo || '',
    enabled: src.enabled !== false,
    credMode: src.credMode,
    hubRef: src.hubRef || '',
    hubLinked,
    baseUrl: src.baseUrl || preset?.baseUrl || '',
    authStyle: src.authStyle,
    lang: src.lang,
    mode: src.mode,
    modes: preset?.modes || [],
    useProxy: src.useProxy === true,
    customModel: src.customModel || '',
    needsKey: preset?.needsKey === true,
    keys: keysView,
    hasKey: src.credMode === 'none' || (src.credMode === 'hub' ? !!hubLinked && health !== 'no_key' && health !== 'hub_missing' : keysView.some((k) => k.enabled && k.hasKey)),
    tpKeyWarn,
    health,
    healthNote,
    stats: {
      ok: st.ok,
      fail: st.fail,
      lastMs: st.lastMs,
      lastStatus: st.lastStatus,
      lastError: st.lastError,
      lastAt: st.lastAt,
      coolUntil: st.coolUntil,
      coolWhy: st.coolWhy,
    },
    createdAt: src.createdAt,
  };
}

/** 未关联到搜索源的可复用模型中心服务（供「＋ 添加搜索源」一键复用）。 */
function buildHubCandidates(sources, hubServices, vx) {
  const linked = new Set(sources.filter((s) => s.credMode === 'hub' && s.hubRef).map((s) => s.hubRef));
  const out = [];
  if (vx?.configured && !linked.has('vertex')) {
    out.push({
      hubRef: 'vertex',
      kind: 'vertex',
      name: 'Vertex AI',
      logo: 'vertexai-color',
      enabled: vx.enabled !== false,
      note: 'Google Search Grounding · 复用 Vertex 凭据',
      tpKeyWarn: false,
    });
  }
  for (const svc of hubServices) {
    if (linked.has(svc.id)) continue;
    const kind = detectHubSearchKind(svc);
    if (!kind) continue;
    const preset = presetOf(kind);
    const auth = kind === 'mimo' ? hubServiceAuth(svc.id) : null;
    out.push({
      hubRef: svc.id,
      kind,
      name: svc.name || preset.name,
      logo: svc.brand?.logo || preset.logo || '',
      enabled: svc.enabled !== false,
      host: svc.host || '',
      note: preset.note,
      tpKeyWarn: kind === 'mimo' && isMimoTokenPlan(auth),
    });
  }
  return out;
}

/** 供前端模型中心 › 搜索资源页读取的完整只读视图（绝不返回任何明文 Key）。 */
export function searchOverview() {
  const d = load();
  // 如果还没落盘，每次概览都与最新模型中心同步种子（比如刚配好 Vertex 或智谱），保证首次进入所见即真实服务
  if (!d.persisted) d.sources = seedDefaultSources();
  const secMap = readSecretMap();
  const hubServices = listHubServices();
  const hubById = new Map(hubServices.map((s) => [s.id, s]));
  const vx = vertexView();
  const sources = d.sources.map((s) => evaluateSource(s, secMap, hubById, vx));
  return {
    v: 1,
    rev,
    persisted: d.persisted,
    sources,
    hubCandidates: buildHubCandidates(d.sources, hubServices, vx),
    presets: SEARCH_PRESETS.filter((p) => p.category === 'dedicated'),
    hubPresets: SEARCH_PRESETS.filter((p) => p.category === 'hub'),
    agents: d.agents,
    budget: d.budget,
  };
}

/** 仅服务端内部使用：获取指定搜索源的原始配置 + 解析后的真实凭据（用于实际发起搜索）。 */
export function resolveSourceExecution(sourceId) {
  const d = load();
  if (!d.persisted) d.sources = seedDefaultSources();
  const src = d.sources.find((s) => s.id === sourceId);
  if (!src) return null;
  const preset = presetOf(src.kind);
  const secMap = readSecretMap();
  const vx = vertexView();
  const hubById = new Map(listHubServices().map((s) => [s.id, s]));
  const view = evaluateSource(src, secMap, hubById, vx);

  if (src.credMode === 'hub') {
    if (src.kind === 'vertex' || src.hubRef === 'vertex') {
      return { source: src, view, vertex: true, location: vx?.location || 'global', keys: [], baseUrl: preset.baseUrl, useProxy: src.useProxy, authStyle: 'none' };
    }
    const auth = hubServiceAuth(src.hubRef);
    const keys = (auth?.lines || [])
      .filter((l) => l.enabled !== false && (auth.authStyle === 'none' || !!l.key))
      .map((l) => ({ id: l.id, label: l.label || '主 Key', key: l.key || '', baseUrl: l.baseUrl || auth.baseUrl || '' }));
    return {
      source: src, view, vertex: false, keys,
      baseUrl: src.baseUrl || auth?.baseUrl || preset?.baseUrl || '',
      hubBaseUrl: auth?.baseUrl || '',
      useProxy: src.useProxy,
      authStyle: auth?.authStyle || src.authStyle,
      headers: auth?.headers || [],
    };
  }

  if (src.credMode === 'own') {
    const keys = (src.keys || [])
      .filter((k) => k.enabled !== false)
      .map((k) => ({ id: k.id, label: k.label, key: secretKey(secMap, src.id, k.id), baseUrl: '' }))
      .filter((k) => !!k.key);
    return {
      source: src, view, vertex: false, keys,
      baseUrl: src.baseUrl || preset?.baseUrl || '',
      hubBaseUrl: '',
      useProxy: src.useProxy,
      authStyle: src.authStyle,
      headers: [],
    };
  }

  return {
    source: src, view, vertex: false, keys: [{ id: 'none', label: '无需 Key', key: '', baseUrl: '' }],
    baseUrl: src.baseUrl || preset?.baseUrl || '',
    hubBaseUrl: '',
    useProxy: src.useProxy,
    authStyle: 'none',
    headers: [],
  };
}

export function getSearchConfig() {
  const d = load();
  if (!d.persisted) d.sources = seedDefaultSources();
  return { sources: d.sources, agents: d.agents, budget: d.budget };
}

// —— 写操作 ——
export function createSearchSource(input) {
  const d = load();
  if (d.sources.length >= MAX_SOURCES) throw bad(`最多添加 ${MAX_SOURCES} 个搜索源`);
  const { source, pending } = normalizeSource(input, null);
  if (source.credMode === 'hub' && source.hubRef && d.sources.some((x) => x.credMode === 'hub' && x.hubRef === source.hubRef)) {
    throw bad('这个模型中心服务已经在搜索源列表里了');
  }
  if (pending.length) writeSecretChanges(pending.map(([kid, key]) => [source.id, kid, key]));
  // 新增启用源放到启用源末尾（已停用项之前）
  const firstOff = d.sources.findIndex((x) => x.enabled === false);
  if (source.enabled !== false && firstOff >= 0) d.sources.splice(firstOff, 0, source);
  else d.sources.push(source);
  save();
  notify();
  return { source: searchOverview().sources.find((x) => x.id === source.id), overview: searchOverview() };
}

export function updateSearchSource(id, patch) {
  const d = load();
  const idx = d.sources.findIndex((x) => x.id === id);
  if (idx < 0) throw notFound();
  const prev = d.sources[idx];
  const { source, pending } = normalizeSource(patch, prev);
  const goneKeys = (prev.keys || []).filter((k) => !source.keys.some((x) => x.id === k.id)).map((k) => [source.id, k.id, '']);
  const changes = [...pending.map(([kid, key]) => [source.id, kid, key]), ...goneKeys];
  if (changes.length) writeSecretChanges(changes);
  d.sources[idx] = source;
  clearSourceCooldown(source.id);
  save();
  notify();
  return { source: searchOverview().sources.find((x) => x.id === source.id), overview: searchOverview() };
}

export function deleteSearchSource(id) {
  const d = load();
  const prev = d.sources.find((x) => x.id === id);
  if (!prev) throw notFound();
  const gone = (prev.keys || []).map((k) => [prev.id, k.id, '']);
  if (gone.length) writeSecretChanges(gone);
  d.sources = d.sources.filter((x) => x.id !== id);
  // 清理指向被删搜索源的 Agent route
  for (const agent of AGENT_KEYS) {
    if (d.agents[agent]?.route === id) d.agents[agent] = { ...d.agents[agent], route: 'global' };
  }
  runtimeStats.delete(id);
  save();
  notify();
  return { overview: searchOverview() };
}

export function reorderSearchSources(ids) {
  if (!Array.isArray(ids)) throw bad('ids 必须是数组');
  const d = load();
  const byId = new Map(d.sources.map((s) => [s.id, s]));
  const next = [];
  const seen = new Set();
  for (const rawId of ids) {
    const id = String(rawId || '');
    const s = byId.get(id);
    if (s && !seen.has(id)) { next.push(s); seen.add(id); }
  }
  for (const s of d.sources) if (!seen.has(s.id)) next.push(s);
  d.sources = next;
  save();
  notify();
  return { overview: searchOverview() };
}

export function updateSearchAgent(agent, patch) {
  if (!AGENT_KEYS.includes(agent)) throw bad('不支持的 Agent：' + agent);
  const d = load();
  const merged = normalizeAgents({ [agent]: { ...d.agents[agent], ...(patch && typeof patch === 'object' ? patch : {}) } }, d.agents);
  // 校验 route 要么是 'global'，要么指向真实存在的 source
  const r = merged[agent].route;
  if (r && r !== 'global' && !d.sources.some((s) => s.id === r)) merged[agent].route = 'global';
  d.agents = merged;
  save();
  notify();
  return { agents: d.agents, overview: searchOverview() };
}

export function updateSearchBudget(patch) {
  const d = load();
  d.budget = normalizeBudget(patch, d.budget);
  save();
  notify();
  return { budget: d.budget, overview: searchOverview() };
}

// —— 各 Agent 判定辅助函数（供四端直接调用） ——
export function callerCanUseSearch(callerKind) {
  if (callerKind === 'admin' || !callerKind) return true;
  if (callerKind === 'user') return getSearchConfig().budget.shareMembers === true;
  return false;
}

export function claudeSearchPolicy({ isCustom = false, callerKind = 'admin' } = {}) {
  const { agents, budget } = getSearchConfig();
  const c = agents.claude;
  const active = callerCanUseSearch(callerKind) && (c.scope === 'all' || (c.scope === 'non_native' && isCustom));
  return { active, scope: c.scope, mode: c.mode, preferUpstream: c.preferUpstream, route: c.route, budget };
}

export function codexSearchPolicy({ viaHub = false, callerKind = 'admin' } = {}) {
  const { agents, budget } = getSearchConfig();
  const c = agents.codex;
  const active = callerCanUseSearch(callerKind) && (c.scope === 'all' || (c.scope === 'non_native' && viaHub));
  return { active, scope: c.scope, mode: c.mode, preferUpstream: c.preferUpstream, route: c.route, budget };
}

export function agySearchPolicy({ isCustom = false, callerKind = 'admin' } = {}) {
  const { agents, budget } = getSearchConfig();
  const c = agents.agy;
  const active = callerCanUseSearch(callerKind) && c.scope !== 'off' && (c.scope === 'all' || isCustom);
  const exposeMcp = callerCanUseSearch(callerKind) && c.scope !== 'off' && (c.mode === 'hybrid' || c.mode === 'hook');
  return { active, exposeMcp, scope: c.scope, mode: c.mode, preferUpstream: c.preferUpstream, route: c.route, budget };
}

export function dimensioSearchPolicy({ callerKind = 'admin' } = {}) {
  const { agents, budget } = getSearchConfig();
  const c = agents.dimensio;
  const active = callerCanUseSearch(callerKind) && c.enabled !== false;
  return { active, mode: c.mode, route: c.route, budget };
}

export function _resetSearchStoreForTests(dir = '') {
  dirOverride = dir || '';
  state = null;
  runtimeStats.clear();
  rev = 1;
}
