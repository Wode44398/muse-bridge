// 每个号的模型目录（model/list 按号不同：免费号只见几个、未登录的 home 见内置的一组）。
// 进程起来后拉一次、30 分钟刷新；不为拉目录去启动停着的进程（停着就回上次的）。
// 发送时按所选号的目录夹紧：模型不在目录里换成那个号的默认模型，effort 不在 supportedReasoningEfforts 里换成模型默认的，
// Fast（priority）只在模型的 serviceTiers 里有它时才给。目录还没拿到时退回 capabilities.mjs 的静态表。

import {
  CODEX_MODELS, CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT, codexEffortAllowed, codexServiceTierAllowed,
} from '@bridge/core/config/capabilities.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { setModelSupport } from '../pool/router.mjs';
import { learnEfforts } from '../runtime/efforts.mjs';
import { attachUltraBases } from './ultra.mjs';

const TTL_MS = 30 * 60_000;
const cache = new Map();     // accountId -> { models, at }
const pending = new Map();
const listeners = new Set();

/** 某个号的目录变了（第一次拉到，或型号有增减）：fn(accountId)。界面据此重拉选择器。 */
export function onCatalogChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const sig = (list) => JSON.stringify((list || []).map(m => [m.id, m.ultraBase, m.supportedReasoningEfforts.map(e => e.effort)]));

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
      await attachUltraBases(out, server.home);
      for (const m of out) learnEfforts(m.supportedReasoningEfforts);
      const changed = !hit || sig(hit.models) !== sig(out);
      cache.set(accountId, { models: out, at: Date.now() });
      if (changed) for (const fn of listeners) { try { fn(accountId); } catch {} }
      return out;
    })().catch(() => hit?.models || null).finally(() => pending.delete(accountId)));
  }
  return pending.get(accountId);
}

// 成员沙箱里的进程报的目录只给他本人看：owner = 成员 id。服主那边各号的目录没有主人，谁都算
const owners = new Map();
export function ownCatalog(id, member) { owners.set(id, member); }
export function forgetCatalog(id) { cache.delete(id); pending.delete(id); owners.delete(id); }
const seenBy = (ctx) => [...cache].filter(([id]) => !owners.has(id) || owners.get(id) === ctx?.user).map(([, v]) => v);

/** 任一号已拉到的目录里有没有这个模型（会话协作开 Codex 会话时认模型名用；没拉到过目录的号不算）。 */
export function knownModel(model, ctx = null) {
  const m = String(model || '');
  if (!m) return false;
  for (const { models } of seenBy(ctx)) if ((models || []).some((x) => x.model === m || x.id === m)) return true;
  return false;
}

/** 各号已拉到的目录并成一张（按型号去重，先拉到的在前；隐藏的不算）。一个都没拉到 → null。协作的 collab.agents 列可选模型用。 */
export function mergedModels(ctx = null) {
  const seen = new Map();
  for (const { models } of seenBy(ctx)) {
    for (const m of models || []) if (m && !m.hidden && !seen.has(m.model)) seen.set(m.model, m);
  }
  return seen.size ? [...seen.values()] : null;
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
    // 目录还没拉到：兜底表认得的照表夹紧；不认得但像 Codex 型号名的（兜底表之后出的新模型）原样交给 Codex，
    // 强度也原样给——换成兜底表里的旧型号反而是悄悄换模型
    if (!CODEX_MODELS.has(model) && /^gpt-[a-z0-9][\w.-]{0,80}$/i.test(String(model || ''))) {
      return { model, effort: effort || CODEX_EFFORT_DEFAULT, serviceTier: serviceTier === 'priority' ? serviceTier : null, source: 'static' };
    }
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

export function _resetCatalogForTest() { cache.clear(); pending.clear(); owners.clear(); }
export function _setCatalogForTest(accountId, models) {
  const list = models.map(normalizeModel).filter(Boolean);
  for (const m of list) learnEfforts(m.supportedReasoningEfforts);
  cache.set(accountId, { models: list, at: Date.now() });
}
