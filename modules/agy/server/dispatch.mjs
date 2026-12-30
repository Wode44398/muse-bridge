// Antigravity 的子代理调用策略（设置 › Antigravity › 子代理调用策略）：能派哪些模型、挂载会话时告诉 agy 怎么派、auto:<档> 落到哪。
// 存取与取舍在核心（runtime/dispatch-policy.mjs、dispatch-agents.mjs），可选的模型见 subagent-models.mjs。
import { agentAutoTier, agentLadder, agentPolicy, agentPreview, noteLines, tierLine } from '@bridge/core/runtime/dispatch-agents.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { subagentServiceUrl } from '@bridge/core/runtime/claude-providers.mjs';
import { acpClientsOf, allAcpClients } from './acp/index.mjs';
import { allTenantClients } from './tenants.mjs';
import { resolveByok } from './byok/catalog.mjs';
import { subagentModels } from './subagent-models.mjs';

const KINDS = { gemini: ['gemini'], native: ['gemini', 'native'], all: ['gemini', 'native', 'byok'] };
const scopeOf = (ctx) => (ctx?.kind === 'admin' ? 'host' : 'member');

function models(ctx) {
  const scope = scopeOf(ctx);
  // 进沙箱的成员用自己的账号直连 Google，不经上游代理：能派什么不知道，不能拿服主账号的清单去要求他
  if (boxed(ctx)) return () => [];
  // 外接模型撤掉以后，agy 重新拉目录之前清单里还留着
  return (pool) => subagentModels(scope).filter((m) => (KINDS[pool] || KINDS.gemini).includes(m.kind) && (m.kind !== 'byok' || resolveByok(m.model, scope))).map((m) => {
    const base = { model: m.model, label: m.label, efforts: Object.keys(m.names).filter(Boolean), names: m.names };
    // 内置模型都算 Google 套餐里的；目录里的 id 带着「-thinking」这类后缀，评分库里没有
    if (m.kind !== 'byok') return { ...base, provider: 'Antigravity', vkey: 'gemini', rateAs: m.model.replace(/-(?:thinking|tiered)$/, '') };
    const { entry: e } = resolveByok(m.model, scope);
    return { ...base, provider: e.service.name, rateAs: e.model.id, baseUrl: subagentServiceUrl(e.provider.id), local: !!e.model.local, contextWindow: e.contextWindow, vision: e.vision };
  });
}

const HEAD = '- 【子代理调度】用户明确要求：用 invoke_subagent 派子代理时，按子任务难度显式指定 Model（下面的名字照抄，含括号里的档位），不一律用 inherit。image-generator 除外；swarm 的 add 需要指定 model 时同样按此选。这里只规定派的时候怎么选，不要求多派。';

/** 挂载会话时带的那一段（mcp/config.mjs）；不管、或还不知道能派什么 → '' */
export function agyDispatchText(ctx) {
  if (!ctx) return '';
  try {
    const p = agentPolicy(ctx, 'agy');
    if (!p.subagent) return '';
    const list = models(ctx)(p.pool), { tiers } = agentLadder(list, p.strategy);
    if (!tiers.length) return '';
    const nameOf = (c) => { const { names } = list.find((m) => m.model === c.model); return `"${names[c.effort] || Object.values(names)[0]}"`; };
    return [HEAD, '  · ' + tierLine(tiers, nameOf), ...noteLines(p.strategy).map((l) => '  ' + l)].join('\n');
  } catch (e) { console.warn('[agy] 子代理调用策略没算出来：', e?.message || e); return ''; }
}

export const agyAutoTier = (ctx, tier) => agentAutoTier(ctx, 'agy', models(ctx), tier);

/** 核心 routes/dispatch.mjs 调：设置页的四档预览 */
export function dispatchPreview(ctx, { strategy, pool }) {
  if (ctx?.kind === 'admin' ? ctx.allowAgy === false : !ctx?.allowAgy) throw new Error('当前身份无法使用 Antigravity');
  if (boxed(ctx)) throw new Error('使用自己的 Antigravity 账号时，调用策略不生效');
  const list = models(ctx)(pool);
  if (!list.length) throw new Error(subagentModels(scopeOf(ctx)).length ? '所选范围内没有可用的模型' : '尚未取得 Antigravity 的模型清单，首次启动后显示');
  return agentPreview('agy', list, strategy);
}
/** 策略改了（ctx 是谁的），或性价比图换了（不给 ctx，所有人都算）：说明只在挂载时收，已挂着的会话下一轮和现在带的不一样就重挂 */
export function dispatchChanged(ctx) { for (const c of ctx ? acpClientsOf(ctx) : [...allAcpClients(), ...allTenantClients()]) c.notePromptChanged?.(); }
