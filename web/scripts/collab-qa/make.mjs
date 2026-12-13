// 回放台与单测共用的造数据小工具：按服务端的真实形状（src/collab/presence.mjs 的在跑 / 最近结局、
// groups/derive.mjs 的 GroupView、workspaces.mjs 的工作空间表）造对象。只造形状，不含任何界面逻辑。

export const KEY = { bb: 'D:/Notes/bridge build', mr: 'D:/Notes/model ratings', tmp: 'c:/users/u/.bridge-quickchat', docs: 'D:/Notes/docs', lab: 'D:/Notes/lab', site: 'D:/Notes/site' };
export const T0 = 1_780_000_000_000;   // 夹具里的「此刻」起点（固定值，回放结果可复现）

/** 会话 id：sid('a1') → 'a1000000-0000-4000-8000-000000000000'（形状合服务端的 REF_RE）；已经是完整 id 的原样返回。 */
export const sid = (n) => { const s = String(n); return s.includes('-') ? s : (s + '00000000').slice(0, 8) + '-0000-4000-8000-000000000000'; };
/** 会话引用：ref('codex', 'a1') → 'codex:a1000000-0000-4000-8000-000000000000'。 */
export const ref = (agent, n) => `${agent}:${sid(n)}`;

export function ws(key, name, o = {}) {
  return { key, path: key.replace(/\//g, '\\'), name, temp: false, collab: null, projects: {}, ...o };
}
export function collabWs(key, name, o = {}) {
  const { collab, ...rest } = o;
  return ws(key, name, { collab: { since: T0 - 86_400_000, askFirst: false, agents: null, memory: null, ...(collab || {}) }, ...rest });
}

/** 一条在跑记录。id 传 null = 新会话还没拿到 id（ref 是 '<agent>:new:<startedAt>'）。 */
export function run(agent, id, o = {}) {
  const sessionId = id == null ? null : sid(id);
  const startedAt = o.startedAt ?? T0 - 60_000;
  const need = o.need || null;
  return {
    ref: sessionId ? `${agent}:${sessionId}` : `${agent}:new:${startedAt}`, agent, sessionId,
    title: o.title ?? '', userText: o.userText ?? o.title ?? '', cwd: o.cwd ?? '', ws: o.ws ?? '', startedAt,
    state: need ? 'needs-you' : o.state || 'running', need, step: o.step || null,
    bg: o.bg || 0, subagents: o.subagents || 0, source: o.source || null, model: o.model || null,
  };
}
export const step = (kind, text = '', at = T0, extra = {}) => ({ kind, text, at, ...extra });

/** 一条最近结局。 */
export function recent(agent, id, o = {}) {
  return {
    ref: ref(agent, id), agent, sessionId: sid(id), title: o.title ?? '', cwd: o.cwd ?? '', ws: o.ws ?? '',
    at: o.at ?? T0 - 30_000, outcome: o.outcome || 'done', unread: o.unread !== false, text: o.text ?? '',
  };
}

/** 一个组成员（GroupView.members[i]）。 */
export function member(agent, id, o = {}) {
  return {
    ref: ref(agent, id), agent, sessionId: sid(id), title: o.title ?? '', name: o.name ?? '', parent: o.parent ?? null,
    depth: o.depth ?? 2, via: o.via || 'spawn', callId: o.callId || '', call: o.call ?? null, live: o.live || 'idle', reported: !!o.reported,
  };
}

/** 一个工作组（GroupView）。planner = { agent, id, title?, live?, waiting? }，传 null = 规划者空缺。counts 按成员现算。 */
export function group(id, wsKey, planner, members = [], o = {}) {
  const working = (l) => l === 'working' || l === 'background';
  const direct = members.filter((m) => m.depth === 2);
  const pref = planner ? ref(planner.agent, planner.id) : '';
  for (const m of members) if (m.parent == null) m.parent = pref || null;
  return {
    id, kind: 'goal', ws: wsKey, cwd: o.cwd ?? wsKey, space: wsKey,
    goal: o.goal ?? '', goalBy: o.goalBy ?? 'user', strict: !!o.strict, strictEnforced: true, archived: false, active: true,
    createdAt: o.createdAt ?? T0 - 600_000, lastAt: o.lastAt ?? T0 - 60_000,
    planner: planner
      ? { ref: pref, agent: planner.agent, sessionId: sid(planner.id), title: planner.title ?? o.goal ?? '', live: planner.live || 'idle',
          waiting: planner.waiting ?? direct.filter((m) => working(m.live)).length, idleMs: 0, stale: false }
      : { ref: '', agent: '', sessionId: '', title: '', vacant: true, live: 'gone', waiting: direct.filter((m) => working(m.live)).length, idleMs: 0, stale: false },
    members,
    counts: {
      sent: direct.length, reported: direct.filter((m) => m.reported).length, all: members.length,
      working: members.filter((m) => working(m.live)).length,
      failed: members.filter((m) => !working(m.live) && m.call && (m.call.state === 'failed' || m.call.state === 'stopped')).length,
    },
    board: { rev: 0, updatedAt: 0, hasPlan: false, decisions: 0, suggestions: 0 },
  };
}

export const AGENTS = [
  { id: 'claude', label: 'Claude Code', hint: '' }, { id: 'codex', label: 'Codex', hint: '' },
  { id: 'agy', label: 'Antigravity', hint: '' }, { id: 'dimensio', label: 'dimensio', hint: '' },
];

/** GET /api/collab/overview 的一份返回。 */
export function overview(o = {}) {
  return { rev: o.rev ?? 1, agents: o.agents || AGENTS, workspaces: o.workspaces || [], runs: o.runs || [], recent: o.recent || [], groups: o.groups || [] };
}
