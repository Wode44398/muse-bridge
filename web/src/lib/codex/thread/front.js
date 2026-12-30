// 一轮的「前沿」（components/codex/Front.svelte）和工作记录共用的判断：小球是什么样、旁边写什么、
// 最后一条思考摘要归谁画。纯函数（不碰 DOM / 文案），有单测。
//
// 前沿 = 这一轮最下面那一行：小球 + 「正在思考 · 0:12」。新的步骤都长在它上面；
// 正文开始出字时小球就近跳进正文末尾、这一行收起；跑完整行退场。

import { thinkTitle, lastSentence } from './thought.js';

export function tokenCount(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return String(n);
  const [unit, scale] = n >= 999500000 ? ['B', 1e9] : n >= 999500 ? ['M', 1e6] : ['k', 1e3];
  return Number((n / scale).toPrecision(3)) + unit;
}

// 分子和分母都截止到同一份回报，等待下一次调用时不拿旧的输出量除以不断走动的计时。
export function tokenSpeed(usage) {
  const { outputTokens, elapsedMs } = usage || {};
  if (!Number.isFinite(outputTokens) || outputTokens < 0 || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return '—';
  const rate = outputTokens * 1000 / elapsedMs;
  if (rate > 0 && rate < 0.1) return '<0.1';
  return rate >= 100 ? tokenCount(Math.round(rate)) : String(Number(rate.toFixed(1)));
}

/** 正在跑（或等你批准）的最后一条；没有给 null。 */
export function pendingRow(turn) {
  const rows = turn?.rows || [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.status === 'run' || r.status === 'wait') return r;
  }
  return null;
}

/** 正文已经开始出字：小球交给正文末尾那颗（.md.streaming::after），前沿收起。 */
export function answering(turn) {
  return !!turn?.live && turn.status === 'write' && !!turn.answer && turn.shown !== 0;
}

/** 最后一条是还在写的思考摘要：前沿替它写（小标题跟在球后面扫光），记录里先不放，写完再长进来。 */
export function liveThink(turn) {
  if (!turn?.live || answering(turn) || turn.status === 'ask') return null;
  const rows = turn.rows || [];
  const last = rows[rows.length - 1];
  return last?.kind === 'think' ? last : null;
}

const compacting = (r) => r.kind === 'compact' && r.status === 'run';

/** 工作记录里要画的行（还在写的那条思考、还在压的上下文由前沿画）。 */
export function logRows(turn) {
  const rows = liveThink(turn) ? turn.rows.slice(0, -1) : (turn?.rows || []);
  return rows.some(compacting) ? rows.filter((r) => !compacting(r)) : rows;
}

/** 小球的样子：wait 等你（停住）、exec 跑命令（压成闪烁的 `_`）、think 其余（呼吸）。 */
export function ballState(turn) {
  if (turn?.status === 'ask') return 'wait';
  const p = pendingRow(turn);
  return p?.kind === 'cmd' && p.status === 'run' ? 'exec' : 'think';
}

/**
 * 前沿旁边写什么：{ key, head }。key 交给组件翻成字（中性术语，不说「等你…」）：
 *   none 不写字（等批准的那一条命令就在正上方、自己写着，前沿只留停住的球和计时；刚接上别处开的一轮、还不知道在做什么时也是）
 *   perm 待批准 / ask 待回复 / work 正在工作 / compact 正在压缩上下文 / think 正在思考
 *   head 思考的小标题 / line 没有小标题的原文思考里最后写完的一句（来得很密，组件要让每句停够时间）；都还没有时退回 think
 * ask = 线程上挂着的审批或提问（{ kind:'perm'|'question' }）。
 */
export function frontLabel(turn, ask = null) {
  const p = pendingRow(turn);
  if (turn?.status === 'ask') {
    if (p?.status === 'wait') return { key: 'none', head: '' };
    return { key: ask?.kind === 'perm' ? 'perm' : 'ask', head: '' };
  }
  if (p && compacting(p)) return { key: 'compact', head: '' };
  const lt = liveThink(turn);
  if (lt) {
    const title = thinkTitle(lt.text);
    if (title) return { key: 'head', head: title };
    const line = lastSentence(lt.text);
    return line ? { key: 'line', head: line } : { key: 'think', head: '' };
  }
  return { key: p ? 'work' : turn?.joining ? 'none' : 'think', head: '' };
}
