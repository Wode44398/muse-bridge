// 会话停在等人处理的卡片：归一形状与查询。在跑表、看板、list_sessions、发消息的回执、给派活方的通知共用这一份。
//   normNeed(raw)              驱动给的 need → { kind, text, obj?, tool?, id?, userOnly? }（认不出的字段丢掉）
//   blocked(need)              这张卡是不是要用户批准 / 回答才能往下走（offer、跨会话消息确认不算：那一轮没停）
//   needsOf(ctx, agent)        那一家此刻停在卡上的会话 Map sid → need（另带 id：卡片编号，没有编号的用内容当编号）
//   needOf(ctx, agent, sid)    同上，只问一个会话；没有回 null
//   needLine(need)             一行话：「等待批准：…」。卡片正文出自那个会话，信封标签在这里改写掉，调用方直接拼进结果
//   needForSession(need)       整张卡给助手看之前过一遍（只能用户本人答的不写内容与编号）；rowForSession(行) 同上，管一整行
//   needHow(need, manage)      接在后面的半句：那张卡怎么处理（manage = 会话管理工具在调用方那里的名字）
import { getDriver, driverAvailable } from './drivers.mjs';
import { defuseEnvelopes } from '../runtime/session-family/envelopes.mjs';

const NEED_KINDS = new Set(['permission', 'question', 'plan', 'offer', 'peer']);
const clip = (s, n) => {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n - 1) + '…' : v;
};

// obj = 待批准的命令或路径原文，tool = 工具名；id = 审批卡的编号，命令面板据它认准行上写的是哪张卡；
// userOnly = 只能用户本人答的卡（runtime/user-only.mjs），不带编号。驱动没给就不带这几个字段
export function normNeed(n) {
  if (!n || typeof n !== 'object') return null;
  const out = { kind: NEED_KINDS.has(n.kind) ? n.kind : 'question', text: clip(n.text, 200) };
  const obj = clip(n.obj, 120);
  const tool = clip(n.tool, 80);
  if (obj) out.obj = obj;
  if (tool) out.tool = tool;
  if (n.userOnly === true) out.userOnly = true;
  else if (out.kind === 'permission' && n.id) out.id = clip(n.id, 200);
  return out;
}

const BLOCKING = { permission: '等待批准', plan: '等待确认计划', question: '等待回答' };
export const blocked = (need) => !!need && Object.hasOwn(BLOCKING, need.kind);

export function needsOf(ctx, agent) {
  const out = new Map();
  try {
    const d = getDriver(agent);
    if (typeof d?.live !== 'function' || !driverAvailable(ctx, d)) return out;
    for (const r of d.live(ctx) || []) {
      const need = r?.sessionId ? normNeed(r.need) : null;
      if (blocked(need)) out.set(String(r.sessionId), { ...need, id: String(r.need.id || '') || [need.kind, need.text, need.tool, need.obj].join('|') });
    }
  } catch {}
  return out;
}
export const needOf = (ctx, agent, sid) => needsOf(ctx, agent || 'claude').get(sid) || null;

// 卡片标题里多半已经写着命令原文，写过的不再重复。
// 只能用户本人答的卡不写内容：这一行是给助手看的，写了等于请它替用户点头（同各处待答清单，见 runtime/user-only.mjs）
export function needLine(need, max = 160) {
  if (need.userOnly) return '等待用户本人处理（助手无法代答）';
  const more = [need.tool, need.obj].filter((x) => x && !need.text.includes(x)).join('：');
  const what = [need.text, more].filter(Boolean).join(' — ');
  return BLOCKING[need.kind] + (what ? '：' + defuseEnvelopes(clip(what, max)) : '');
}

// 整张卡（结构化）交给助手之前：来自那个会话的文字改写掉信封标签；只能用户本人答的只留种类，不写内容、工具与编号
export const needForSession = (n) => (n.userOnly ? { kind: n.kind, text: '', userOnly: true }
  : { ...n, text: defuseEnvelopes(n.text), ...(n.obj ? { obj: defuseEnvelopes(n.obj) } : {}), ...(n.tool ? { tool: defuseEnvelopes(n.tool) } : {}) });
/** 带 need 的一行（在跑表的一条、工作组的一个组员）交给助手之前。只能用户本人答的，「最近一步」也不给：它就是那次等批的调用。 */
export const rowForSession = (r) => (r?.need ? { ...r, need: needForSession(r.need), ...(r.need.userOnly && r.step ? { step: null } : {}) } : r);

export const needHow = (need, manage) => (need.userOnly ? '请提醒用户打开该会话处理' : `看完整的卡片或替它作答用 ${manage}`);
