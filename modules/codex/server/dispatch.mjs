// Codex 的子智能体调用策略（设置 › Codex › 子智能体调用策略）：此刻能派哪些模型、每轮告诉 Codex 怎么派、auto:<档> 落到哪。
// 存取与取舍在核心（runtime/dispatch-policy.mjs、dispatch-agents.mjs）。
//
// spawn_agent 自己收 model 与 reasoning_effort，但官方说明写着只在用户明确要求时才设、带完整历史（fork_turns 缺省）时不收，
// 所以这段话要把「用户明确要求」和 fork_turns:"none" 都说清楚。走逐轮的应用上下文：老对话也生效，内容不变时 Codex 自己去重；
// 去重意味着说过的话一直算数，策略关掉后要再说一句才撤得掉（told = 上一轮说过，记在会话侧车的 dispatch）。
// 模型中心的型号 spawn_agent 派不了，由 bridge 自己的工具跑（ext-agents/run.mjs）；没有这个工具的老线程（external 为假）只在账号的型号里选。
import { CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { agentAutoTier, agentLadder, agentPolicy, agentPreview, noteLines, tierLine } from '@bridge/core/runtime/dispatch-agents.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { cachedModels } from './models/catalog.mjs';
import { modelServiceUrl } from '@bridge/core/runtime/claude-providers.mjs';
import { hubCatalog, hubServices, serviceTag } from './hub/provider.mjs';
import { NOT_FOR_AGENTS } from './ext-agents/run.mjs';
import { activeAccountId, listAccounts } from './pool/accounts.mjs';
import { reachable } from './pool/router.mjs';
import { pickCodex } from './member/pick.mjs';
import { seatOf } from './member/seats.mjs';
import { seatChoices } from './member/view.mjs';

const efforts = (ids) => ids.filter((e) => e && !NOT_FOR_AGENTS.has(e));

// 有 ChatGPT 登录的号就按订阅计价；全是 API Key 时按 API 价
const vkey = () => { try { return listAccounts().some((a) => a.kind !== 'apikey') ? 'openai' : ''; } catch { return ''; } };
const official = (list, lead = '') => {
  const v = vkey();
  return list.filter((m) => !m.hidden).map((m) => ({
    model: m.model, label: m.displayName, provider: 'OpenAI', efforts: efforts(m.supportedReasoningEfforts.map((e) => e.effort)), flagship: lead ? m.model === lead : m.isDefault, vkey: v,
  }));
};
/** 目录一个都没拉到时的静态表：最强的排在最前（表里的缺省型号是日常用的那个，不是它） */
const builtin = () => (CAPABILITIES.codex.models || []).map((m, i) => ({
  model: m.id, label: m.name || m.id, provider: 'OpenAI', efforts: efforts(m.efforts || []), flagship: !i, vkey: vkey(),
}));
const inPool = (list, pool) => (pool === 'flagship' ? [list.find((m) => m.flagship) || list[0]].filter(Boolean) : list);

/** 模型中心给了 Codex 的型号。没加载着的本机模型不派（main = 主线程正用着的那个除外）。 */
function hubModels(ctx, main = '') {
  const urls = new Map(hubServices(ctx).map((s) => [serviceTag(s), modelServiceUrl(s)]));
  return hubCatalog(ctx).flatMap((s) => s.models.filter((m) => !m.local || m.loaded || m.id === main).map((m) => ({
    model: m.id, label: m.label, rateAs: m.model, provider: s.name, efforts: efforts(m.efforts || []), flagship: m.id === main, local: m.local, contextWindow: m.contextWindow, baseUrl: urls.get(s.service),
  })));
}

/** 这个身份够得着的号各自的目录（口径同 routes/models.mjs）；他新开对话会用的号排最前 */
function catalogs(ctx) {
  const box = boxed(ctx), now = box ? pickCodex(ctx)?.accountId : activeAccountId(), ids = (box ? seatChoices(ctx) : reachable(ctx)).map((a) => a.id);
  return ids.sort((a, b) => (b === now) - (a === now)).map((id) => (box && cachedModels(seatOf(ctx, id)?.key)) || cachedModels(id)).filter(Boolean);
}
/** 设置页与 auto:<档> 用：各号目录并起来的型号。各号的默认型号可能不同（免费号的低一档），旗舰以排最前的那个号为准 */
const models = (ctx) => (pool) => {
  const lists = catalogs(ctx), all = new Map();
  for (const m of lists.flat()) if (!all.has(m.model)) all.set(m.model, m);
  const mine = inPool(lists.length ? official([...all.values()], lists[0].find((m) => m.isDefault)?.model) : builtin(), pool);
  return pool === 'hub' && ctx?.kind === 'admin' ? [...mine, ...hubModels(ctx)] : mine;
};
/** 一轮对话里真正派得了的：派出去的和主线程在同一个进程，只认那个号自己的目录；模型中心的会话只能派模型中心的，没有旗舰一说，不换型号 */
function modelsOfTurn(ctx, { account, hub, model, external }) {
  if (!hub) return (pool) => {
    const mine = inPool(official(cachedModels(account) || []), pool);
    return mine.length && pool === 'hub' && external ? [...mine, ...hubModels(ctx)] : mine;
  };
  const all = hubModels(ctx, model);
  return (pool) => inPool(pool === 'flagship' ? all.filter((m) => m.flagship) : all, pool);
}

const HEAD = '[子智能体调度] 用户明确要求：用 spawn_agent 派子智能体时，按子任务难度显式指定 model 和 reasoning_effort，不沿用当前会话的设置——工具说明里「只在用户明确要求时才设」的条件已满足。'
  + '同时把 fork_turns 设为 "none"（带完整历史时不接受指定），任务说明里写全所需背景。这里只规定派的时候怎么选，不要求多派。';
const EXTERNAL = '· 写成「h…/…」的型号在模型中心，spawn_agent 派不了：改用 bridge_agents.run_agent，model 与 reasoning_effort 照写，message 写全背景（它看不到对话）。它答完才返回，要同时派几个就并行调用。用户点名模型中心的型号时也走它，model 可以直接写型号名。';
const OFF = '先前关于子智能体按难度指定 model 与 reasoning_effort 的要求已取消，按 Codex 默认方式派子智能体。';

/**
 * 这一轮的应用上下文 → { context: { 'bridge.dispatch': … } | null, on }。on = 这一轮之后 Codex 手里有没有这项要求，记进会话侧车，下一轮当 told 传回来。
 * 只有策略关了、或预设关掉这一段才撤回；目录还没拉到这类暂时算不出来的，什么都不说，以前说过的照旧算数。
 * account 这一轮所在的号；hub 走模型中心；external 这条线程带着派外部子智能体的工具；model 主线程的型号；muted 系统提示词预设关掉了这一段。
 */
export function dispatchContext(ctx, { account, hub = false, model = '', told = false, muted = false, external = false }) {
  const say = (value, on) => ({ context: { 'bridge.dispatch': { kind: 'application', value } }, on });
  try {
    const p = muted ? null : agentPolicy(ctx, 'codex');
    if (!p?.subagent) return told ? say(OFF, false) : { context: null, on: false };
    const { tiers } = agentLadder(modelsOfTurn(ctx, { account, hub, model, external })(p.pool), p.strategy);
    if (tiers.length) return say([HEAD, '· ' + tierLine(tiers, (c) => c.model + (c.effort ? ` + ${c.effort}` : '')), ...(!hub && external && p.pool === 'hub' ? [EXTERNAL] : []), ...noteLines(p.strategy)].join('\n'), true);
  } catch (e) { console.warn('[codex] 子智能体调用策略没算出来：', e?.message || e); }
  return { context: null, on: told };
}

export const codexAutoTier = (ctx, tier) => agentAutoTier(ctx, 'codex', models(ctx), tier);

/** 核心 routes/dispatch.mjs 调：设置页的四档预览 */
export function dispatchPreview(ctx, { strategy, pool }) {
  if (!ctx?.allowCodex) throw new Error('当前身份无法使用 Codex');
  return agentPreview('codex', models(ctx)(pool), strategy);
}
