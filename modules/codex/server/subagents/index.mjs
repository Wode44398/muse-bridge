// 子智能体（Codex 自己派生的子线程）：列表、转录、实时流，都是只读。
// 派到模型中心的（ext-agents/）是另一个进程里的线程，名册照台账给，转录同一套。
// 子线程不在会话台账里：沿 Codex 记的父线程一路往上，到得了调用者拥有的会话才算他的（descends）。

import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { sseWrite, startHeartbeat, writeSseHeaders } from '@bridge/core/runtime/sse.mjs';
import { threadOf } from '../threads/ops.mjs';
import { ownsThread } from '../ownership.mjs';
import { touch } from '../pool/hosts.mjs';
import { HUB_ID, hubThreadRoute } from '../hub/provider.mjs';
import { agentPath, extAgent, extAgentsOf } from '../ext-agents/ledger.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { pastRoutes } from './homes.mjs';
import { slimTurn } from './slim.mjs';

const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const LIST_PAGE = 100;
const LIST_MAX = 500;
const MAX_DEPTH = 12;
const TURN_PAGE = 10;
// 一轮结束后先别断：主智能体常常马上又派下一件事
const LINGER_MS = 8_000;

const spawnOf = (thread) => {
  const sub = thread?.source?.subAgent || thread?.source?.subagent;
  return (sub && typeof sub === 'object' && sub.thread_spawn) || null;
};
const ms = (sec) => (Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0);

// 停下来的子智能体是做完、被中断还是失败，要看它最后一轮。结束了的轮不会再变，按最后活动时间记住（只记结束了的）
const ENDS = { completed: 'done', failed: 'error', interrupted: 'stopped' };
// 刚派出、还没开轮，或读名册的这一刻正好开轮：先算在跑，界面过几秒会再读一次。真是没做完就断了的，过了这一会儿才下结论
const SETTLE_MS = 15_000;
const KEEP_MAX = 1000;
const ends = new Map();
const keep = (map, key, value) => { map.set(key, value); if (map.size > KEEP_MAX) map.delete(map.keys().next().value); return value; };

async function endOf(server, thread) {
  const key = `${server.id}|${thread.id}|${thread.updatedAt}`;
  if (ends.has(key)) return ends.get(key);
  const r = await server.request('thread/turns/list', { threadId: thread.id, limit: 1, itemsView: 'notLoaded', sortDirection: 'desc' }, 15_000).catch(() => null);
  if (!r) return 'done';
  const end = ENDS[r.data?.[0]?.status];
  if (end) return keep(ends, key, end);
  return server.runningThreads.has(thread.id) || Date.now() - ms(thread.updatedAt) < SETTLE_MS ? 'running' : 'stopped';
}

/** running | waiting（等批准或回答）| done | stopped | error */
async function statusOf(server, thread) {
  const st = thread.status || {};
  if (st.type === 'active' && (st.activeFlags || []).length) return 'waiting';
  if (st.type === 'active' || server.runningThreads.has(thread.id)) return 'running';
  return st.type === 'systemError' ? 'error' : endOf(server, thread);
}

/** 一个进程里某线程的全部后代。老版本 Codex 不认 ancestorThreadId、会把普通会话也列出来，所以按父线程再核一遍。 */
async function descendants(server, rootId) {
  const all = new Map();
  let cursor = null;
  do {
    const r = await server.request('thread/list', { ancestorThreadId: rootId, limit: LIST_PAGE, sortKey: 'created_at', sortDirection: 'asc', ...(cursor ? { cursor } : {}) }, 20_000);
    for (const t of r?.data || []) if (t?.id) all.set(t.id, t);
    cursor = r?.nextCursor || null;
  } while (cursor && all.size < LIST_MAX);
  const depthOf = (t) => {
    let cur = t;
    for (let d = 1; cur && d <= MAX_DEPTH; d++) {
      if (cur.parentThreadId === rootId) return d;
      cur = all.get(cur.parentThreadId);
    }
    return 0;
  };
  return [...all.values()].map((t) => ({ t, depth: depthOf(t) })).filter((x) => x.depth);
}

async function agentRow(server, { t, depth }) {
  const spawn = spawnOf(t);
  const live = server.agentLive?.current(t.id);
  return {
    id: t.id, parentId: t.parentThreadId, depth,
    path: spawn?.agent_path || '', nick: t.agentNickname || spawn?.agent_nickname || '', role: t.agentRole || spawn?.agent_role || '',
    model: t.model || '', effort: t.reasoningEffort || '',
    status: await statusOf(server, t),
    createdAt: ms(t.createdAt), updatedAt: ms(t.updatedAt), startedAt: live?.startedAt || 0,
    step: live ? server.agentLive.step(t.id) : null,
  };
}

const active = (rows) => rows.some((a) => a.status === 'running' || a.status === 'waiting');
const lastRows = new Map();   // `进程|会话` -> 上次读到的

export async function rowsIn(server, sessionId) {
  const rows = await Promise.all((await descendants(server, sessionId)).map((x) => agentRow(server, x)));
  // 有人看着它们跑，这个进程就不算闲置
  if (active(rows)) touch(server.id);
  return keep(lastRows, `${server.id}|${sessionId}`, rows);
}

/** 以前待过的号：进程停着、上次读到时又都停下来了，就用那一份，不为隔几秒一次的刷新把它反复拉起来。 */
export async function rowsInPast(server, sessionId) {
  const last = lastRows.get(`${server.id}|${sessionId}`);
  return last && !server.ready && !active(last) ? last : rowsIn(server, sessionId);
}

/** 派到模型中心的那几个，形状同 agentRow。状态在台账里，不为看名册把那个进程拉起来。 */
function externalRows(ctx, sessionId) {
  const list = extAgentsOf(ctx, sessionId);
  const server = list.length ? listAppServers().find((s) => s.id === HUB_ID) : null, asks = new Set([...(server?.serverRequests?.values() || [])].map((r) => r.threadId));
  return list.map((a) => {
    const on = a.status === 'running';
    return {
      id: a.id, parentId: sessionId, depth: 1, path: agentPath(a.name), nick: '', role: '', model: a.model, effort: a.effort,
      status: on && asks.has(a.id) ? 'waiting' : a.status,
      createdAt: a.at, updatedAt: a.updatedAt, startedAt: on ? a.startedAt : 0, step: on ? server?.agentLive?.step(a.id) || null : null,
    };
  });
}

/** 一个会话派出的全部子智能体（含子智能体再派出的），按建立先后。 */
export async function listAgents(ctx, { session } = {}) {
  const t = threadOf(ctx, session);
  const [here, ...past] = await Promise.all([rowsIn(t.server, t.sessionId), ...pastRoutes(ctx, t).map((r) => rowsInPast(r.server, t.sessionId).catch(() => []))]);
  const agents = new Map();
  for (const a of [...here, ...past.flat(), ...externalRows(ctx, t.sessionId)]) if (!agents.has(a.id)) agents.set(a.id, a);
  return { agents: [...agents.values()].sort((a, b) => a.createdAt - b.createdAt) };
}

/** agent 是不是调用者某个会话的后代。 */
async function descends(ctx, server, agent) {
  let cur = agent;
  for (let i = 0; i < MAX_DEPTH; i++) {
    const r = await server.request('thread/read', { threadId: cur, includeTurns: false }, 15_000).catch(() => null);
    const parent = r?.thread?.parentThreadId;
    if (!parent) return false;
    if (ownsThread(ctx, parent)) return true;
    cur = parent;
  }
  return false;
}

/** 会话 + 子智能体 → 记录所在的进程；不是他的、找不到都回 404。 */
async function serverOfAgent(ctx, { session, agent }) {
  const t = threadOf(ctx, session);
  const id = String(agent || '');
  if (extAgent(ctx, id)) {
    const server = hubThreadRoute(ctx)?.server;
    if (server) return { id, server };
  }
  for (const { server } of ID_RE.test(id) ? [t, ...pastRoutes(ctx, t)] : []) {
    touch(server.id);
    if (await descends(ctx, server, id)) return { id, server };
  }
  throw err(404, '没有这个子智能体');
}

async function turnsPage(server, id, cursor = null) {
  const r = await server.request('thread/turns/list', { threadId: id, limit: TURN_PAGE, itemsView: 'full', sortDirection: 'desc', ...(cursor ? { cursor: String(cursor) } : {}) }, 30_000);
  return { turns: (r?.data || []).map(slimTurn), nextCursor: r?.nextCursor || null };
}

/** 更早的轮（最新的在前，cursor 原样回传）。 */
export async function agentTurns(ctx, { session, agent, cursor = null } = {}) {
  const { id, server } = await serverOfAgent(ctx, { session, agent });
  return turnsPage(server, id, cursor);
}

/**
 * 转录的实时流：先发一份最近几轮的快照，再接着发新的条目与文字；没在跑就发完快照结束。事件：
 *   snapshot { turns, nextCursor, running, turnId, startedAt }
 *   turn { turnId, startedAt } / item { turnId, done, item } / delta { itemId, field:'text'|'summary'|'output', part, delta }
 *   turn-end { turnId, status, error, completedAt, durationMs } / idle（正常结束，断线没有这一条）
 */
export async function streamAgent(ctx, { session, agent } = {}, res) {
  const { id, server } = await serverOfAgent(ctx, { session, agent });
  const live = server.agentLive;
  // 先登记再读历史：读的这一会儿里来的事件攒着，不漏
  const early = [];
  let push = (ev) => early.push(ev);
  const off = live.watch(id, (ev) => push(ev));
  let page;
  try { page = await turnsPage(server, id); } catch (e) { off(); throw e; }
  if (res.destroyed || res.writableEnded) { off(); return; }

  writeSseHeaders(res);
  const hb = startHeartbeat(res);
  let linger = null;
  const close = () => { clearInterval(hb); clearTimeout(linger); off(); };
  res.on('close', close);
  const idle = () => { sseWrite(res, { type: 'idle' }); close(); res.end(); };
  const settle = (wait = LINGER_MS) => { clearTimeout(linger); linger = setTimeout(idle, wait); linger.unref?.(); };

  const now = live.current(id);
  sseWrite(res, { type: 'snapshot', ...page, running: !!now, turnId: now?.turnId || '', startedAt: now?.startedAt || 0 });
  // 攒着的只补已完成的条目与轮的边界；进行中的按此刻的完整内容各发一份，增量已经并在里面
  for (const ev of early) if (ev.type === 'turn' || ev.type === 'turn-end' || (ev.type === 'item' && ev.done)) sseWrite(res, ev);
  for (const item of now?.items || []) sseWrite(res, { type: 'item', turnId: now.turnId, done: false, item });
  push = (ev) => {
    sseWrite(res, ev);
    if (ev.type === 'turn-end') settle();
    else if (ev.type === 'turn') clearTimeout(linger);
  };
  if (!now) settle(early.length ? LINGER_MS : 0);
}
