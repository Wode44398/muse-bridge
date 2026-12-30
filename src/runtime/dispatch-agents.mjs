// Codex 与 Antigravity 的子 agent 调用策略：候选怎么评分计价、四档落到哪。两家的扩展各自给出「此刻能派的模型」（modules/<家>/server/dispatch.mjs），
// 判定线、取舍和档位自定义与 Claude 用同一套（model-ratings.ladderOf），策略文件见 dispatch-policy.mjs。
//
// 扩展给的模型：{ model, label, provider?, efforts:[档位 id], rateAs?, vkey?, baseUrl?, local?, contextWindow?, vision? }
//   model    写进策略与档位自定义的 id；rateAs 是查评分用的型号名（缺省就用 model）
//   efforts  这个模型派子 agent 时能指定的档；空 = 不分档
//   vkey     用的是哪家的订阅额度（性价比图里的厂商键）：按这家各套餐的均值计价；图里没有这个型号，按同一家其余型号「套餐价 / API 价」的中位数折算。
//            没有就看 baseUrl 认不认得出套餐端点，再没有按官方 API 价
import { chartMeta, planCost, planOfBaseUrl } from './dispatch-chart.mjs';
import { TIERS, familyFor, ladderOf, loadRatings } from './model-ratings.mjs';
import { activeStrategy, policyFor } from './dispatch-policy.mjs';
import { RATING_LEVELS, bestByEffort } from '../model-knowledge/ratings.mjs';
import { TIER_EFFORT, fitEffort } from '../collab/models.mjs';

const strongest = (rows) => rows.reduce((a, b) => (b.ii > a.ii ? b : a));

function planRatio(R, vkey) {
  const xs = R.models.map((v) => { const c = v.cost > 0 ? planCost(R, vkey, v.slug) : null; return c == null ? 0 : c / v.cost; }).filter((x) => x > 0).sort((a, b) => a - b);
  return xs.length ? xs[xs.length >> 1] : 0;
}
function pricing(R) {
  const ratios = new Map();
  return (m, v) => {
    if (m.local) return { cost: 0, basis: 'local' };
    const vkey = m.vkey || (m.baseUrl ? planOfBaseUrl(m.baseUrl)?.vkey : '') || '';
    const own = vkey ? planCost(R, vkey, v.slug) : null;
    if (own != null) return { cost: own, basis: 'plan', vkey };
    if (m.vkey) {
      if (!ratios.has(vkey)) ratios.set(vkey, planRatio(R, vkey));
      if (ratios.get(vkey)) return { cost: +(v.cost * ratios.get(vkey)).toPrecision(3), basis: 'plan', vkey };
    }
    return { cost: v.cost, basis: 'api' };
  };
}

/** 模型清单 → { list: 候选格子（形状同 model-ratings.candidates）, unrated: 评分库里没有的 }。 */
export function rateModels(models, R = loadRatings()) {
  const list = [], unrated = [], price = R && pricing(R);
  for (const m of models) {
    const fam = R && familyFor(m.rateAs || m.model, m.label, R);
    const about = { label: m.label, provider: m.provider || '', contextWindow: m.contextWindow || 0, vision: m.vision !== false };
    if (!fam) { unrated.push({ name: m.model, efforts: m.efforts, local: !!m.local, ...about }); continue; }
    const all = bestByEffort(fam), on = all.filter((v) => v.effort !== 'off'), rows = on.length ? on : all;
    const fit = rows.filter((v) => RATING_LEVELS.includes(v.effort) && m.efforts.includes(v.effort));
    for (const v of fit.length ? fit : [{ ...strongest(rows), effort: '' }]) {
      list.push({
        write: m.model, model: m.model, label: m.label, effort: v.effort, ii: v.ii, ...price(m, v), channel: 'api',
        provider: about.provider, creator: v.creator || '', slug: v.slug, ctx: about.contextWindow, vision: about.vision, est: !!v.est,
      });
    }
  }
  return { list, unrated };
}

// 一个都没评上分（刚发布的旗舰）：不挑模型，用清单里的第一个，强度按难度取
function byDifficulty(models, overrides) {
  const at = (id) => models.find((m) => m.model === id);
  return TIERS.map((t) => {
    const ov = overrides?.[t.key], m = (ov && at(ov.model)) || models[0];
    const pick = {
      model: m.model, label: m.label, provider: m.provider || '', ii: null, cost: m.local ? 0 : null, basis: m.local ? 'local' : 'api', unrated: true,
      effort: m === at(ov?.model) ? ov.effort : m.efforts.length ? fitEffort(TIER_EFFORT[t.key], m.efforts) : '',
    };
    return { ...t, floor: 0, floorDefault: 0, pick, source: ov && at(ov.model) ? 'override' : 'chart', short: false, overrideSkipped: !!ov && !at(ov.model) };
  });
}

/** 一套策略在这些模型上的四档 → { tiers, list, unrated }；没有模型 → tiers 空。落点的强度一定是那个模型真有的（'' = 不指定）。 */
export function agentLadder(models, strategy) {
  if (!models.length) return { tiers: [], list: [], unrated: [] };
  const { floors, overrides } = strategy || {};
  const { list, unrated } = rateModels(models);
  const tiers = list.length ? ladderOf(list, { floors, overrides, unrated }) : byDifficulty(models, overrides);
  for (const t of tiers) {
    const efforts = models.find((m) => m.model === t.pick.model).efforts;
    if (t.pick.effort && !efforts.includes(t.pick.effort)) t.pick = { ...t.pick, effort: efforts.length ? fitEffort(t.pick.effort, efforts) : '' };
  }
  return { tiers, list, unrated };
}

const cellView = (c) => ({
  model: c.model, label: c.label, effort: c.effort || '', ii: c.ii, cost: c.cost, basis: c.basis, provider: c.provider,
  ...(c.vkey ? { vkey: c.vkey } : {}), ...(c.est ? { est: true } : {}), ...(c.unrated ? { unrated: true } : {}),
});
/** 设置页用的预览（形状同 model-ratings.ladderPreview） */
export function agentPreview(scope, models, strategy) {
  const { tiers, list, unrated } = agentLadder(models, strategy);
  return {
    basis: scope,
    tiers: tiers.map((t) => ({
      key: t.key, title: t.title, use: t.use, floor: t.floor, floorDefault: t.floorDefault, source: t.source, short: t.short,
      overrideSkipped: t.overrideSkipped, pick: cellView(t.pick), agentTool: null,
    })),
    candidates: list.map((c) => ({ ...cellView(c), creator: c.creator })),
    unrated: unrated.map((m) => ({ model: m.name, label: m.label, provider: m.provider, efforts: m.efforts })),
    poolPlans: [], chart: chartMeta(),
  };
}

/** 这个身份在这一家的调用策略：{ subagent, session: 这两项此刻管不管, pool, strategy } */
export function agentPolicy(ctx, scope) {
  const p = policyFor(ctx, { scope });
  return { subagent: p.enabled && p.scope.subagent, session: p.enabled && p.scope.session, pool: p.pool, strategy: activeStrategy(p) };
}

/** 四档写成一行：「最难（最难的裁决、最终验证）gpt-6.3-astra + max；…」。write(pick) 给出那一家工具里的写法。 */
export const tierLine = (tiers, write) => tiers.map((t) => `${t.title}（${t.use}）${write(t.pick)}`).join('；') + '。';
/** 口述备注那几行。共用的预设里可能点了别家的模型，写明这里没有时怎么办。 */
export function noteLines(strategy) {
  const text = String(strategy?.note || '').trim();
  if (!text) return [];
  return [`[用户的调度偏好，与上面的分档冲突时以这里为准${strategy.shared ? '；点到的模型这里没有时按上面的分档' : ''}]`, text];
}

/** 驱动的 autoTier（start_session 的 auto:<档>）：「发起新会话」范围没开、或排不出落点 → null（按那一家的默认模型开） */
export function agentAutoTier(ctx, scope, models, tier) {
  const p = agentPolicy(ctx, scope);
  if (!p.session) return null;
  const hit = agentLadder(models(p.pool), p.strategy).tiers.find((t) => t.key === tier);
  return hit ? { model: hit.pick.model, effort: hit.pick.effort || '', label: hit.pick.label } : null;
}
