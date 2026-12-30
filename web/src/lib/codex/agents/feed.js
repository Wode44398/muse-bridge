// 子智能体转录的归约（纯函数，有单测）：实时流的事件（服务端 modules/codex/server/subagents/index.mjs 的 streamAgent）
// 归进和主对话同一种「一轮」视图模型（lib/codex/turns.js），界面因此能用同一套步骤行与回答。
// 条目事件带的是此刻的完整内容，重复收到只是原样盖一遍；文字增量只往已经有的条目后面接。

import { newTurn, applyTool, applyCommentary, applyMidMessage, applyReasoning, archiveAnswer, finishTurn, joinTurns, toolFromItem, turnFromHistory } from '../turns.js';

/** 历史接口的一页（最新的在前）→ 按先后排好的轮。 */
export const pageTurns = (raw) => joinTurns([...(raw || [])].reverse().map(turnFromHistory));

const isMid = (item) => item.phase === 'partial_answer' || item.delivery === 'async' || !!item.questions?.length;

function goLive(turn, startedAt) {
  Object.assign(turn, { live: true, shown: -1, endedAt: null, startedAt: startedAt || turn.startedAt || Date.now() });
  if (turn.status !== 'write') turn.status = turn.rows.length ? 'exec' : 'think';
  return turn;
}

/** 收到快照：换成最近这几轮；older = 之前翻出来的更早的轮，留在前面。 */
export function applySnapshot(prev, ev) {
  const turns = pageTurns(ev.turns);
  const ids = new Set(turns.map((x) => x.id));
  const first = prev.findIndex((x) => ids.has(x.id));
  const older = first > 0 ? prev.slice(0, first) : [];
  // 同一轮沿用原来的 key：断线重连时界面原地更新，不整段重画
  for (const x of turns) { const was = prev.find((p) => p.id && p.id === x.id); if (was) x.key = was.key; }
  const out = [...older, ...turns];
  if (ev.running) openTurn(out, ev.turnId, ev.startedAt);
  return out;
}

function openTurn(turns, id, startedAt) {
  const last = turns[turns.length - 1];
  if (last && (last.live || (id && last.id === id))) return last.live && (!id || !last.id || last.id === id) ? last : goLive(last, startedAt);
  const turn = newTurn({ id: id || null, live: true });
  turn.adopted = true;
  turns.push(turn);
  return goLive(turns[turns.length - 1], startedAt);
}

function applyMessage(turn, item) {
  const text = item.text || '';
  const own = turn.answerId === item.id;
  // 已经归进记录的（后面又接了新的步骤）：就地更新，别再当成回答画一遍
  const kept = turn.rows.find((r) => r.id === 'mid:' + item.id || r.id === 'say:' + item.id);
  if (kept && !own && !isMid(item)) { kept.text = text || kept.text; return; }
  // 历史里连着几段回答会接成一份，重放其中最后一段时别把前面的冲掉
  if (own && text && turn.answer.endsWith(text) && item.phase !== 'commentary' && !isMid(item)) return;
  if (item.phase === 'commentary' || isMid(item)) {
    // 开头没标阶段、当成回答写了一半的：撤回来，归到它该在的那一行
    if (own) { turn.answer = ''; turn.answerId = ''; }
    if (isMid(item)) { applyMidMessage(turn, { itemId: item.id, text, delivery: item.delivery || null, questions: item.questions || null, replace: true }); return; }
    applyCommentary(turn, item.id, text);
    return;
  }
  if (!own && turn.answer) archiveAnswer(turn);
  turn.answerId = item.id;
  turn.answer = text;
  if (turn.live) turn.status = 'write';
}

function applyThought(turn, item) {
  const parts = (Array.isArray(item.summary) ? item.summary : []).filter(Boolean);
  if (!parts.length) return;
  const row = turn.rows.find((r) => r.id === 'think:' + item.id) || applyReasoning(turn, item.id, parts[0]);
  row.text = parts.join('\n\n');
  row.part = parts.length - 1;
}

function applyItem(turn, item, done) {
  if (item.type === 'agentMessage') applyMessage(turn, item);
  else if (item.type === 'reasoning') applyThought(turn, item);
  else if (item.type === 'plan') turn.planText = item.text || '';
  else {
    const tool = toolFromItem(item);
    // 压缩条目自己不带状态，压没压完看这条事件
    if (tool?.kind === 'compaction') tool.status = done ? 'completed' : 'inProgress';
    if (tool) applyTool(turn, tool);
  }
}

function applyDelta(turn, { itemId, field, part, delta }) {
  if (field === 'summary') { applyReasoning(turn, itemId, delta, part); return; }
  if (field === 'text' && turn.answerId === itemId) { turn.answer += delta; return; }
  const row = turn.rows.find((r) => r.id === itemId || r.id === 'say:' + itemId || r.id === 'mid:' + itemId);
  if (!row) return;
  if (field === 'text') row.text += delta;
  else if (row.kind === 'cmd') row.out = (row.out || '') + delta;
}

/** 归进一条事件（就地改 turns）。快照走 applySnapshot。 */
export function applyFeed(turns, ev) {
  switch (ev?.type) {
    case 'turn':
      openTurn(turns, ev.turnId, ev.startedAt);
      return;
    case 'item':
    case 'delta': {
      const last = turns[turns.length - 1];
      // 补发的已完成条目可能属于前面的轮，也可能属于这一页之外更早的轮（那就不要了），不能都落到最后一轮上
      const own = ev.turnId ? turns.findLast((x) => x.id === ev.turnId) : last;
      const turn = own || (ev.type === 'item' && !ev.done ? openTurn(turns, ev.turnId) : null);
      if (!turn) return;
      if (ev.type === 'item') applyItem(turn, ev.item || {}, ev.done); else if (turn.live) applyDelta(turn, ev);
      // 主对话按帧放字，归档一段回答后从头数；这里到了就画
      turn.shown = -1;
      return;
    }
    case 'turn-end': {
      const turn = ev.turnId ? turns.findLast((x) => x.id === ev.turnId) : turns[turns.length - 1];
      // exec 而不 live：读历史时它还在跑，读完已经结束了
      if (!turn?.live && turn?.status !== 'exec') return;
      finishTurn(turn, { type: ev.status === 'failed' ? 'error' : ev.status === 'interrupted' ? 'interrupted' : 'done', message: ev.error || '' });
      if (ev.completedAt) turn.endedAt = ev.completedAt;
      return;
    }
    default:
  }
}
