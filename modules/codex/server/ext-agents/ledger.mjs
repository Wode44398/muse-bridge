// 外部子智能体的台账 <号池目录>/ext-agents.json：ChatGPT 账号的会话派到模型中心去跑的那些（run.mjs）。
// 它们是模型中心那个进程里的普通线程，Codex 不知道是谁派的，父会话、名字、状态都记在这里；属主只认这份，不看成员写得到的侧车。
import path from 'node:path';
import { readGuarded, writeGuarded } from '../pool/guarded-json.mjs';
import { registryDir } from '../pool/accounts.mjs';

const MAX = 5000;
const ledgerFile = () => path.join(registryDir(), 'ext-agents.json');
const running = new Set();   // 只在本进程里：重启后还写着在跑的，其实已经断了
let cache = null, cacheFile = '', broken = false;

function load() {
  const f = ledgerFile();
  if (!cache || cacheFile !== f) {
    const r = readGuarded(f);
    broken = r.broken;
    cache = r.data?.agents && typeof r.data.agents === 'object' ? r.data : { v: 1, agents: {} };
    cacheFile = f;
  }
  return cache.agents;
}
function save() {
  const all = cache.agents, ids = Object.keys(all);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX))) if (!running.has(id)) delete all[id];
  if (!broken) writeGuarded(cacheFile, cache);
}
const view = (id, r) => ({ id, ...r, status: r.status === 'running' && !running.has(id) ? 'stopped' : r.status });

/** 开跑：新派的登记，接着用的改成在跑。about = { owner, parent, name, model, effort }；callId = 派它的那次工具调用 */
export function agentStarted(id, about, callId = '') {
  const all = load(), now = Date.now();
  all[id] = { at: now, ...all[id], ...about, calls: [...(all[id]?.calls || []), callId].filter(Boolean).slice(-200), status: 'running', startedAt: now, updatedAt: now };
  running.add(id);
  save();
}
/** status：done | error | stopped */
export function agentEnded(id, status) {
  running.delete(id);
  const r = load()[id];
  if (!r) return;
  Object.assign(r, { status, updatedAt: Date.now() });
  save();
}

/** 是他派的才给，否则 null。 */
export function extAgent(ctx, id) {
  const all = load(), key = String(id || '');
  return Object.hasOwn(all, key) && all[key].owner === ctx?.key ? view(key, all[key]) : null;
}
export const extAgentsOf = (ctx, parent) => Object.entries(load()).filter(([, r]) => r.parent === parent && r.owner === ctx?.key).map(([id, r]) => view(id, r));

/**
 * 主对话的历史条目里，派外部子智能体的那几次调用标上是哪一个（item.agent）：界面据此画成子智能体。
 * 不从结果文字里认：派出后被停下的，Codex 记的结果是空的。
 */
export function markAgentCalls(ctx, items) {
  const mine = items.filter((x) => x?.type === 'dynamicToolCall' && x.namespace === 'bridge_agents');
  if (!mine.length) return;
  const byCall = new Map(Object.entries(load()).flatMap(([id, r]) => (r.owner === ctx?.key ? (r.calls || []).map((c, i) => [c, { id, path: agentPath(r.name), again: i > 0 }]) : [])));
  for (const x of mine) if (byCall.has(x.id)) x.agent = byCall.get(x.id);
}
export const agentPath = (name) => '/root/' + name;

/** 父会话删了：划掉它派的，返回这些线程号。 */
export function forgetAgentsOf(ctx, parent) {
  const ids = extAgentsOf(ctx, parent).map((r) => r.id);
  for (const id of ids) { delete load()[id]; running.delete(id); }
  if (ids.length) save();
  return ids;
}
export function _resetExtAgentsForTest() { cache = null; cacheFile = ''; broken = false; running.clear(); }
