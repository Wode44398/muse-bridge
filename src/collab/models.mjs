// 各家 agent 可选的模型与思考档位、跨家的 auto:<档>（12-09，全 agent 协作反馈：规划者给别家开会话时没法按难度指定模型与档位——
// model 只认那一家自己的型号名，规划者不知道有哪些；调度规则要求「派活按难度写 auto:<档>」，对跨家会话落不了地）。
//
// 两件事：
//   ① agentModels(ctx, driver)：collab.agents 每家多给的 models / efforts / auto（这一家的 auto:<档> 怎么落）；
//   ② resolveAutoFor(ctx, agent, { model, effort })：开别家会话时 model 写 auto:<档> 的解析——在驱动的 normalize 之前调
//     （内核 openForeign ⑥；Claude 驱动的 normalize 自己调）。绝不因为 auto:<档> 报错：
//       · 那一家有阶梯（驱动的 autoTier 给了落点）→ 换成具体型号与档位；
//       · 那一家自己会解析 auto:<档>（autoTier 回 { native: true }，dimensio：harness 按它自己的子 agent 调用策略换）→ 原样交过去；
//       · 都没有 → 不给型号（= 那一家的默认模型），思考档按难度取（top→xhigh / hard→high / normal→medium / light→low，
//         夹到这一家有的档位里；同 harness 一个评分都没有时的退路），在结果的 note 里写明「没有生效的档位阶梯，按默认模型开的」。
//     调用方自己写了 effort 的，压过按档位算出来的（同 Claude start_session：协调者给的 effort 压过档位）。
//
// 驱动的两个可选钩子（同步、只读内存，见 drivers.mjs 文件头）：
//   models?(ctx) → { models?: [{ id, label, efforts?: string[], default?: true }], efforts?: [{ id, label }] } | null
//   autoTier?(ctx, tier) → { model, effort?, label? }（阶梯落点）| { native: true } | null（这一家没有阶梯）
//
// Claude 自己的阶梯（设置 › Claude › 子 agent 调用策略，「发起新会话」范围）也在这里：claudeAutoPick，session-tools 的 start_session
// 与 Claude 驱动的 autoTier 共用一份。

import { CLAUDE_MODELS, CLAUDE_EFFORTS, CAPABILITIES } from '../config/capabilities.mjs';
import { customOwner, customModelId, isCustomModelId, customEffortOk } from '../runtime/claude-providers.mjs';
import { resolveAuto } from '../runtime/model-ratings.mjs';
import { policyFor, notePolicyOwner } from '../runtime/dispatch-policy.mjs';
import { getDriver, labelOf } from './drivers.mjs';

export const TIER_KEYS = Object.freeze(['top', 'hard', 'normal', 'light']);
const AUTO_RE = /^auto:(top|hard|normal|light)$/i;
/** 没有阶梯时按难度取的思考档（同 harness dispatch-ladder 的退路）。 */
export const TIER_EFFORT = Object.freeze({ top: 'xhigh', hard: 'high', normal: 'medium', light: 'low' });
// 各家档位名的强弱次序（夹档用；不在表里的名字不参与夹）
const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const MODELS_MAX = 60;

/** model 是 auto:<档> 就回档名（top / hard / normal / light），否则 ''。 */
export function tierOf(model) {
  const m = AUTO_RE.exec(String(model ?? '').trim());
  return m ? m[1].toLowerCase() : '';
}

/**
 * 想要的档位夹到这一家有的档位里：有就用它；没有就取比它弱的里最强的，再没有取最弱的那个。
 * ids 为空（这一家的档位表拿不到）→ 原样给（交给那一家的 normalize 再认）。
 */
export function fitEffort(want, ids = []) {
  const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
  if (!want) return '';
  if (!list.length || list.includes(want)) return want;
  const rank = (x) => EFFORT_ORDER.indexOf(x);
  const w = rank(want);
  const known = list.filter((x) => rank(x) >= 0).sort((a, b) => rank(a) - rank(b));
  if (w < 0 || !known.length) return '';
  const below = known.filter((x) => rank(x) <= w);
  return below.length ? below[below.length - 1] : known[0];
}

// —— Claude 自己的阶梯 ——

/** Claude 调用策略的总开关与「发起新会话」范围都开着（读不到策略按没开算）。 */
export function claudeSessionAutoOn(ctx) {
  try {
    const pol = policyFor(ctx);
    return !!pol && pol.enabled === true && !!pol.scope && pol.scope.session === true;
  } catch { return false; }
}

const claudeLabel = (id) => (CAPABILITIES.claude.models.find((m) => m.id === id) || {}).name || id;

/**
 * Claude 的 auto:<档> → { model, effort, label }：Claude 落 claude-* 全 id、第三方落 custom:<服务>:<型号>；
 * effort 只收 /api/chat 认的值（官方五档；自定义模型再加它自己档位表里的），没写或认不出 → ''（= 按落到的模型自己的默认）。
 * 范围没开 / 解析不出 → null。不抛错；只解析不记账（record:false）。
 */
export function claudeAutoPick(ctx, name) {
  if (!tierOf(name)) return null;
  try {
    if (!claudeSessionAutoOn(ctx)) return null;
    const owner = customOwner(ctx);
    if (!owner) return null;
    notePolicyOwner(owner, ctx);
    const t = resolveAuto(name, owner, { official: true, record: false });
    if (!t) return null;
    const model = t.kind === 'claude' ? t.model : customModelId(t.provider.id, t.model.id);
    if (t.kind === 'claude' ? !CLAUDE_MODELS.has(model) : !isCustomModelId(model)) return null;
    const e = typeof t.effort === 'string' ? t.effort : '';
    const effortOk = !!e && e !== 'ultracode' && (CLAUDE_EFFORTS.has(e) || (t.kind !== 'claude' && customEffortOk(model, e, owner)));
    const label = t.kind === 'claude' ? claudeLabel(model) : String(t.model.label || t.model.name || t.model.id || model);
    return { model, effort: effortOk ? e : '', label };
  } catch (err) {
    console.error('[collab] Claude 的 auto 档解析失败，按没给 model 开：', err?.message || err);
    return null;
  }
}

// —— 驱动的两个钩子：安全地问 ——

/** 驱动的 models(ctx)，规整成 { models, efforts }（拿不到的字段省略）。不抛。 */
export function modelsOf(ctx, d) {
  let raw = null;
  try { raw = d && typeof d.models === 'function' ? d.models(ctx) : null; } catch { raw = null; }
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  const seen = new Set();
  const models = [];
  for (const m of Array.isArray(raw.models) ? raw.models : []) {
    const id = m && typeof m.id === 'string' ? m.id.trim() : '';
    if (!id || seen.has(id) || models.length >= MODELS_MAX) continue;
    seen.add(id);
    const efforts = Array.isArray(m.efforts) ? m.efforts.map(String).filter(Boolean) : null;
    models.push({ id, label: String(m.label || id), ...(efforts && efforts.length ? { efforts } : {}), ...(m.default ? { default: true } : {}) });
  }
  if (models.length) out.models = models;
  const efforts = (Array.isArray(raw.efforts) ? raw.efforts : [])
    .map((e) => (e && typeof e === 'object' ? { id: String(e.id || ''), label: String(e.label || e.id || '') } : { id: String(e || ''), label: String(e || '') }))
    .filter((e) => e.id);
  if (efforts.length) out.efforts = efforts;
  return out;
}

function tierPick(ctx, d, tier) {
  try {
    const r = d && typeof d.autoTier === 'function' ? d.autoTier(ctx, tier) : null;
    if (r && r.native === true) return { native: true };
    if (r && typeof r.model === 'string' && r.model.trim()) {
      return { model: r.model.trim(), effort: typeof r.effort === 'string' ? r.effort : '', label: String(r.label || r.model) };
    }
  } catch (e) { console.warn('[collab] 问驱动的 auto 档出错：', e?.message || e); }
  return null;
}

// 没有阶梯时这一档的思考档（夹到这一家有的档位里）
function fallbackEffort(ctx, d, tier) {
  const efforts = (modelsOf(ctx, d).efforts || []).map((e) => e.id);
  return fitEffort(TIER_EFFORT[tier], efforts);
}

/**
 * collab.agents 的模型一栏：{ models?, efforts?, auto: { mode, note, tiers? } }。
 *   mode：ladder = 按调用策略的阶梯落到具体模型与档位（tiers 给四档落点）；native = 交给那一家自己按它的调用策略换算；
 *         default = 没有阶梯，按那一家的默认模型开、思考档按难度取（tiers 给四档的档位）。
 * 三种都能写 auto:<档>，不会因此开不成。
 */
export function agentModels(ctx, d) {
  const out = { ...modelsOf(ctx, d) };
  const label = labelOf(d?.agent);
  const picks = {};
  let native = false;
  for (const k of TIER_KEYS) {
    const p = tierPick(ctx, d, k);
    if (p && p.native) { native = true; break; }
    if (p) picks[k] = p;
  }
  if (native) {
    out.auto = { mode: 'native', note: `${label} 按它自己的子 agent 调用策略换算 auto:<档>` };
  } else if (Object.keys(picks).length) {
    const tiers = {};
    for (const k of TIER_KEYS) {
      const p = picks[k];
      tiers[k] = p ? { model: p.model, label: p.label, ...(p.effort ? { effort: p.effort } : {}) } : { effort: fallbackEffort(ctx, d, k) };
    }
    out.auto = { mode: 'ladder', note: `按调用策略的阶梯落到 ${label} 的具体模型与档位`, tiers };
  } else {
    const tiers = {};
    for (const k of TIER_KEYS) { const e = fallbackEffort(ctx, d, k); tiers[k] = e ? { effort: e } : {}; }
    out.auto = { mode: 'default', note: `${label} 没有生效的档位阶梯：auto:<档> 按它的默认模型开，思考档按难度取`, tiers };
  }
  return out;
}

/**
 * 开 agent 那一家的会话前解析 auto:<档>（不是 auto 写法就原样回）。
 * 返回 { model, effort, note?, auto?: { tier, mode } }：model / effort 交给那一家的 normalize 再认；note 进开会话结果的说明。
 */
export function resolveAutoFor(ctx, agent, { model, effort } = {}, d = getDriver(agent)) {
  const tier = tierOf(model);
  if (!tier) return { model, effort };
  const label = labelOf(agent);
  const own = typeof effort === 'string' && effort.trim() ? effort.trim() : '';
  const p = tierPick(ctx, d, tier);
  if (p && p.native) return { model: 'auto:' + tier, effort: own || undefined, auto: { tier, mode: 'native' } };
  if (p) {
    const e = own || p.effort || '';
    return {
      model: p.model, effort: e || undefined,
      note: `auto:${tier} 按调用策略落到 ${label} 的 ${p.label}${e ? ` · ${e}` : ''}。`,
      auto: { tier, mode: 'ladder' },
    };
  }
  const e = own || fallbackEffort(ctx, d, tier);
  return {
    model: undefined, effort: e || undefined,
    note: `${label} 没有生效的档位阶梯，auto:${tier} 按它的默认模型开的${e ? `（思考档 ${e}）` : ''}。`,
    auto: { tier, mode: 'default' },
  };
}
