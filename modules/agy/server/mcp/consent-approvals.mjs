// 管会话里要用户点头的调用（彻底删除、改权限类设置，规则见核心 mcp/session-tools/consent.mjs）：用户在审批卡上真点了「允许」才算同意。
// 只看参数长得像要问的不够——agy 记住过「始终允许」、或别的路子把卡放过去时，根本没有卡到用户面前。
// 所以 ACP 客户端在用户亲手答应一张这样的卡时记一笔（acp/client.mjs answerPermission），工具里的 confirm 来取（mcp/groups/sessions.mjs）：
// 同一个身份（ACP 进程：每个身份各有自己的进程，主进程与桌面版存储进程都算这个身份的）、同一个会话、同一个原工具、同样的参数，
// 一笔只能用一次，过一会儿就作废。取不到 = 没有同意，内核照实拒。
// 不 import 任何模块：ACP 客户端与工具组都引它。

const TTL_MS = 2 * 60_000;
// 参与比对的参数（原工具参数表里的那些）：agy 的审批请求带的是合并工具的全部参数，工具拿到的是按自己的参数表收下的，只比这些
const FIELDS = Object.freeze({
  manage_session: ['to', 'action', 'title', 'turns', 'id', 'decision', 'answers', 'feedback'],
  configure_session: ['to', 'model', 'effort', 'settings'],
});

const approvals = new Map();   // 键 → 到期时刻
const ownerIds = new WeakMap();
let seq = 0;

function ownerId(owner) {
  if (!owner || (typeof owner !== 'object' && typeof owner !== 'function')) return '';
  let id = ownerIds.get(owner);
  if (!id) { id = `o${++seq}`; ownerIds.set(owner, id); }
  return id;
}

// 键顺序无关、去掉 undefined 的 JSON
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return v === undefined ? 'null' : JSON.stringify(v);
}

function keyOf(owner, sessionId, tool, args) {
  const o = ownerId(owner);
  const sid = String(sessionId || '');
  const t = String(tool || '');
  if (!o || !sid || !FIELDS[t]) return '';
  const a = args && typeof args === 'object' ? args : {};
  const picked = {};
  for (const k of FIELDS[t]) if (a[k] !== undefined) picked[k] = a[k];
  return `${o}|${sid}|${t}|${stable(picked)}`;
}

function sweep(now) {
  for (const [k, at] of approvals) if (at <= now) approvals.delete(k);
}

/** 用户亲手答应了一张要点头的卡：owner = 那张卡所在的 ACP 进程，sessionId = 卡所属的会话，tool / args = 原工具与它的参数。 */
export function noteConsentApproval(owner, sessionId, tool, args) {
  const k = keyOf(owner, sessionId, tool, args);
  if (!k) return false;
  const now = Date.now();
  sweep(now);
  approvals.set(k, now + TTL_MS);
  return true;
}

/** 取一笔同意（取到就作废）。owners = 这个身份名下的 ACP 进程（acp/index.mjs acpClientsOf）。 */
export function takeConsentApproval(owners, sessionId, tool, args) {
  const now = Date.now();
  sweep(now);
  for (const owner of (Array.isArray(owners) ? owners : [owners])) {
    const k = keyOf(owner, sessionId, tool, args);
    if (k && approvals.has(k)) { approvals.delete(k); return true; }
  }
  return false;
}

export function _resetConsentApprovalsForTest() { approvals.clear(); }
