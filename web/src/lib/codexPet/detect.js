// Codex 线程状态 → 吉祥物该演什么（纯计算，不碰 Svelte / DOM，方便单测）。
//
// 心情（底子，一直演着）：
//   idle 空闲、thinking 思考（托腮带三个点）、search 看文件 / 上网查（左右张望）、command 跑命令（敲电脑冒 >_）、
//   edit 改文件（敲电脑冒 + −）、reply 写回答（跟着吐字点头）、ask 等你批准 / 回答、compact 压缩上下文、limit 额度用完（打盹）
// 一下子的事（事件）：sent 你刚发出去、answered 你回答了、done 一轮跑完（long = 干完大活）、error 出错、stopped 停下、token 吐了字、
//   edited 这一轮的改动统计变多了（新版 Codex 在代码模式下打补丁常常只发统计、不发单独的改文件条目）

import { Tempo, follow, kitIn } from '../petTempo.js';

const RUNNING = new Set(['run', 'wait']);
const SKIP = new Set(['note', 'steer']);

const lastTurn = (thread) => (thread?.turns?.length ? thread.turns[thread.turns.length - 1] : null);

/** 一轮正在跑时在干什么：看最后一条工作记录（提醒、你插的话不算）。 */
export function liveMood(turn) {
  if (turn.status === 'ask') return 'ask';
  if (turn.status === 'write') return 'reply';
  const rows = turn.rows || [];
  let last = null;
  for (let i = rows.length - 1; i >= 0; i--) if (!SKIP.has(rows[i].kind)) { last = rows[i]; break; }
  if (last) {
    const running = RUNNING.has(last.status);
    switch (last.kind) {
      case 'compact': if (last.status !== 'ok') return 'compact'; break;
      // 打补丁是一瞬间的事：刚改完、下一步还没出来也算在改，不然 + − 还没冒出来就过去了
      case 'edit': return 'edit';
      case 'web': case 'explore': if (running) return 'search'; break;
      case 'cmd': case 'tool': case 'mcp': case 'agent': case 'image': if (running) return 'command'; break;
      case 'say': case 'mid': return 'reply';
      default: break;
    }
  }
  // 一步做完、下一步还没出来，或者正在出思考摘要：都算在想
  return 'thinking';
}

/** 额度用完等到什么时候（毫秒时间戳）；不知道就 0。limit.until 可能是秒、毫秒或日期串。 */
export function limitUntil(limit) {
  const u = limit?.until ?? limit?.resetsAt;
  if (u == null || u === '') return 0;
  if (typeof u === 'number') return u < 1e12 ? u * 1000 : u;
  const n = Number(u);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(u);
  return Number.isFinite(d) ? d : 0;
}

/** 线程 → 心情。 */
export function petMood(thread, now = Date.now()) {
  if (!thread) return 'idle';
  if (thread.ask) return 'ask';
  const t = lastTurn(thread);
  if (t?.live) return liveMood(t);
  if (thread.running) return 'thinking';
  if (t && t.status === 'error' && t.error?.limit) {
    const until = limitUntil(t.error.limit);
    if (!until || until > now) return 'limit';
  }
  return 'idle';
}

/** 这一轮算不算「大活」：跑了一分钟以上，或者命令和改动加起来六步以上。 */
export function isLongTurn(turn) {
  if (!turn) return false;
  const ms = turn.startedAt != null && turn.endedAt != null ? turn.endedAt - turn.startedAt : 0;
  let steps = 0;
  for (const r of turn.rows || []) if (r.kind === 'cmd' || r.kind === 'edit' || r.kind === 'explore') steps++;
  return ms >= 60000 || steps >= 6;
}

/** 给 petEvents 比较用的快照。tid 用 ''（新线程还没拿到 id）。 */
export function petSnap(thread) {
  const t = lastTurn(thread);
  return {
    tid: thread?.id || '',
    key: t?.key || '',
    live: !!t?.live,
    status: t?.status || '',
    limit: !!t?.error?.limit,
    ask: !!thread?.ask,
    text: t ? (t.shown >= 0 ? t.shown : (t.answer || '').length) : 0,
    adds: t?.diff?.a || 0,
    dels: t?.diff?.d || 0,
    long: t && !t.live ? isLongTurn(t) : false,
  };
}

/** 前后两个快照之间发生了哪些「一下子的事」。换了线程（不是新线程拿到 id）一律不算，免得切线程时乱演。 */
export function petEvents(prev, next) {
  if (!prev || !next) return [];
  const same = prev.tid === next.tid || (!prev.tid && prev.key && prev.key === next.key);
  if (!same) return [];
  const out = [];
  if (next.key && next.key !== prev.key) {
    if (next.live) out.push({ name: 'sent' });
    return out;
  }
  if (!next.key) return out;
  if (prev.live && !next.live) {
    if (next.status === 'done') out.push({ name: 'done', long: next.long });
    else if (next.status === 'stopped') out.push({ name: 'stopped' });
    else if (next.status === 'error' && !next.limit) out.push({ name: 'error' });
    return out;
  }
  if (prev.ask && !next.ask && next.live) out.push({ name: 'answered' });
  if (next.live && next.adds + next.dels > prev.adds + prev.dels) out.push({ name: 'edited', a: Math.max(0, next.adds - prev.adds), d: Math.max(0, next.dels - prev.dels) });
  if (next.live && next.text > prev.text) out.push({ name: 'token' });
  return out;
}

/** 节奏（和 Clawd 同一套，见 lib/petTempo.js）：Codex 一两秒换一步（想一下、看一眼文件、跑条命令、打个补丁、说一句）时，
    他不跟着每一下换脸、换头顶的小东西，跟的是「最近这一阵主要在干什么」。
    kit = 并成一件的：跑命令和改文件都是抱着电脑敲（只换冒出来的是 >_ 还是 + −）；
    w = 分量：步骤之间的想和说一句是过门，分量小，不把手上的活儿顶掉；dwell = 换上以后至少演多久（缺省 4 秒）；
    urgent = 马上换（等你、额度）。进出空闲也是马上换。 */
export const MOOD_TEMPO = {
  thinking: { w: 0.35, dwell: 1200 },
  search: {},
  command: { kit: 'computer' },
  edit: { kit: 'computer' },
  reply: { w: 0.6 },
  compact: {},
  ask: { urgent: true },
  limit: { urgent: true },
};
export const moodKit = (m) => kitIn(MOOD_TEMPO, m);

/** 心情的闸门：next(want, now) → { mood, wait }。mood = 现在该演的；wait > 0 时过这么久再来问一次（没有新状态也要问）。 */
export class MoodGate {
  constructor() { this.t = new Tempo(); this.asked = 'idle'; this.mood = 'idle'; this.since = 0; }
  next(want, now) {
    if (!MOOD_TEMPO[want] && want !== 'idle') want = 'idle';
    if (want !== this.asked) {
      this.asked = want;
      if (want === 'idle') this.t.reset(now);                                   // 一轮结束：下一轮从头攒
      else if (MOOD_TEMPO[want].urgent) this.t.rest(now);                       // 等你的那阵子不攒分，等完不会被它顶回去
      else this.t.request(moodKit(want), want, MOOD_TEMPO[want].w, now);
    }
    const g = follow(this.t, MOOD_TEMPO, want, this.mood, now - this.since, now);
    if (g.to !== this.mood) {
      if (moodKit(g.to) !== moodKit(this.mood)) this.since = now;             // 同一件（跑命令 ↔ 改文件）里换名字不算重新开始
      this.mood = g.to;
    }
    return { mood: this.mood, wait: g.wait };
  }
}
