// 每个号的模型目录（model/list 按号不同：免费号只见几个、未登录的 home 见内置的一组）。
// 进程起来后拉一次、30 分钟刷新；不为拉目录去启动停着的进程（停着就回上次的）。
// 发送时按所选号的目录夹紧：模型不在目录里换成那个号的默认模型，effort 不在 supportedReasoningEfforts 里换成模型默认的，
// Fast（priority）只在模型的 serviceTiers 里有它时才给。目录还没拿到时退回 capabilities.mjs 的静态表。

import {
  CODEX_MODELS, CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT, codexEffortAllowed, codexServiceTierAllowed,
} from '@bridge/core/config/capabilities.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { setModelSupport } from '../pool/router.mjs';

const TTL_MS = 30 * 60_000;
const cache = new Map();     // accountId -> { models, at }
const pending = new Map();
const listeners = new Set();

/** 某个号的目录变了（第一次拉到，或型号有增减）：fn(accountId)。界面据此重拉选择器。 */
export function onCatalogChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const sig = (list) => (list || []).map((m) => m.id).join('|');

export function normalizeModel(m) {
  if (!m || typeof m !== 'object' || !m.model) return null;
  return {
    id: String(m.id || m.model),
    model: String(m.model),
    displayName: String(m.displayName || m.model),
    description: String(m.description || ''),
    isDefault: m.isDefault === true,
    hidden: m.hidden === true,
    defaultReasoningEffort: m.defaultReasoningEffort || null,
    supportedReasoningEfforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
      .map((e) => ({ effort: String(e?.reasoningEffort || ''), description: String(e?.description || '') })).filter((e) => e.effort),
    serviceTiers: (Array.isArray(m.serviceTiers) ? m.serviceTiers : []).map((t) => ({ id: String(t?.id || ''), name: String(t?.name || t?.id || '') })).filter((t) => t.id),
    defaultServiceTier: m.defaultServiceTier || null,
    inputModalities: Array.isArray(m.inputModalities) ? m.inputModalities.map(String) : ['text', 'image'],
  };
}

export function cachedModels(accountId) { return cache.get(accountId)?.models || null; }

/** 某个号的模型目录。force：忽略缓存。进程没在跑就回缓存（可能为 null）。 */
export async function modelsFor(accountId, { force = false } = {}) {
  const hit = cache.get(accountId);
  if (hit && !force && Date.now() - hit.at < TTL_MS) return hit.models;
  const server = listAppServers().find((s) => s.id === accountId);
  if (!server || !server.ready) return hit?.models || null;
  if (!pending.has(accountId)) {
    pending.set(accountId, (async () => {
      const out = [];
      let cursor = null;
      for (let page = 0; page < 5; page++) {
        const r = await server.request('model/list', { includeHidden: false, ...(cursor ? { cursor } : {}) }, 15_000);
        for (const m of (r?.data || [])) { const n = normalizeModel(m); if (n) out.push(n); }
        cursor = r?.nextCursor || null;
        if (!cursor) break;
      }
      const changed = !hit || sig(hit.models) !== sig(out);
      cache.set(accountId, { models: out, at: Date.now() });
      if (changed) for (const fn of listeners) { try { fn(accountId); } catch {} }
      return out;
    })().catch(() => hit?.models || null).finally(() => pending.delete(accountId)));
  }
  return pending.get(accountId);
}

export function supports(accountId, model) {
  const list = cachedModels(accountId);
  return !list || list.some((m) => m.model === model || m.id === model);
}
setModelSupport(supports);

/**
 * 夹紧这一轮的模型 / 强度 / 服务档。
 * @returns {{ model:string, effort:string|null, serviceTier:string|null, source:'catalog'|'static' }}
 */
export function clampTurn(accountId, { model, effort, serviceTier }) {
  const list = cachedModels(accountId);
  if (!list || !list.length) {
    const m = CODEX_MODELS.has(model) ? model : CODEX_MODEL_DEFAULT;
    return {
      model: m,
      effort: codexEffortAllowed(m, effort) ? effort : CODEX_EFFORT_DEFAULT,
      serviceTier: codexServiceTierAllowed(m, serviceTier) ? serviceTier : null,
      source: 'static',
    };
  }
  const pick = list.find((x) => x.model === model || x.id === model) || list.find((x) => x.isDefault) || list[0];
  const efforts = pick.supportedReasoningEfforts.map((e) => e.effort);
  const eff = efforts.includes(effort) ? effort : (pick.defaultReasoningEffort || efforts[0] || null);
  const tier = serviceTier && pick.serviceTiers.some((t) => t.id === serviceTier) ? serviceTier : null;
  return { model: pick.model, effort: eff, serviceTier: tier, source: 'catalog' };
}

export function _resetCatalogForTest() { cache.clear(); pending.clear(); }
export function _setCatalogForTest(accountId, models) { cache.set(accountId, { models: models.map(normalizeModel).filter(Boolean), at: Date.now() }); }
