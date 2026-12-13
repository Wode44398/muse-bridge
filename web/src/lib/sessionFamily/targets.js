// 会话协作工具的「目标」与链接查找（纯函数，无 rune，node:test 直接测）。
//
// send_message / read_session 的 to 在服务端（src/mcp/session-tools.mjs 的 resolveTarget）认这几种：
//   会话 id、name、"parent"、'<agent>:<会话 id>'（协作空间里找别家的会话）、'grp_xxxxxxxx'（发给工作组的规划者）、
//   'call_xxxxxxxx'（回某次调用的发起方）。前三种在 Claude 页按侧栏列表与本端记下的链接解析；后三种看字面就知道。
// 链接（links）是统一形状：{ child, parent, agent, title, name, toolUseId?, auto?, task? }——
//   本轮流里的 family_link 帧、总线 family 事件、GET /api/collab/family 的 links 都换成这个形状再查。
import { isAgent } from '../collab/agents.js';

const CALL_RE = /^call_[0-9a-f]{8}$/;
const GROUP_RE = /^grp_[0-9a-f]{8}$/;
const REF_RE = /^([a-z][a-z0-9-]{1,15}):(.+)$/;

/**
 * to → 它指的是什么（只看字面，不查列表）：
 *   { kind: 'session', agent, id } | { kind: 'group', id } | { kind: 'call', id } | { kind: 'parent' } | { kind: 'name', value } | null
 * 'agy:<id>' 这种只认四家的前缀；别的带冒号的按 name。
 */
export function parseTarget(to) {
  const v = String(to ?? '').trim();
  if (!v) return null;
  if (CALL_RE.test(v)) return { kind: 'call', id: v };
  if (GROUP_RE.test(v)) return { kind: 'group', id: v };
  const m = REF_RE.exec(v);
  if (m && isAgent(m[1])) return { kind: 'session', agent: m[1], id: m[2] };
  if (v === 'parent') return { kind: 'parent' };
  return { kind: 'name', value: v };
}

/**
 * GET /api/collab/family 的一条 → 统一形状。toolUseId / auto / task 是新服务端才带的（开它的那次 start_session 调用、
 * 是不是「直接开始」档自动开的、卡片台账号）：重开历史后「已开始」卡靠它们复原，没带就不带。
 */
export function linkOfFamily(l) {
  if (!l || !l.id) return null;
  return {
    child: String(l.id), parent: String(l.parent || ''), agent: l.agent || 'claude', parentAgent: l.parentAgent || 'claude', title: l.title || '', name: l.name || '', at: Number(l.at) || 0,
    ...(l.toolUseId ? { toolUseId: String(l.toolUseId) } : {}), ...(l.auto ? { auto: true } : {}), ...(l.task ? { task: String(l.task) } : {}),
  };
}

/**
 * 在链接里按 name 或标题找一条（最新记下的优先）。parent 给了：先找这个父会话名下的，找不到再放宽到全部。
 * agent 给了只认这一家的。找不到回 null。
 */
export function findLink(links, { name = '', title = '', parent = '', agent = '' } = {}) {
  if (!name && !title) return null;
  const all = (links || []).filter((l) => l && l.child && (!agent || (l.agent || 'claude') === agent)
    && (name ? l.name === name : l.title === title));
  if (!all.length) return null;
  const mine = parent ? all.filter((l) => l.parent === parent) : [];
  return (mine.length ? mine : all).at(-1);
}

/**
 * 这次 start_session 调用（toolUseId）开出来的会话：任何一家（Claude ⇄ Claude 的链接 agent 为空也算 Claude），只认已经拿到会话 id 的；
 * 同一次调用有几条时取最后记下的。没有卡片的 start_session（用户明说的那种）对得上它，就并进派出卡。
 */
export function spawnLinkForTool(links, toolUseId) {
  if (!toolUseId) return null;
  return (links || []).filter((l) => l && l.child && l.toolUseId === toolUseId).at(-1) || null;
}

/** 这次 start_session 调用（toolUseId）自动开的别家会话：只认没有卡片台账号（task）的那种。 */
export function autoLinkForTool(links, toolUseId) {
  if (!toolUseId) return null;
  return (links || []).filter((l) => l && l.toolUseId === toolUseId && l.auto && !l.task && l.agent && l.agent !== 'claude').at(-1) || null;
}
