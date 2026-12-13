// 共用记忆的归属判定（协作第 5 期；12-06 复核三换成新模型）：全是纯函数，journal.mjs 只做编排。
//
// 新模型一句话：「确定」只来自内容哈希对得上的即时回执；只有这种才改文件里的署名。别的证据（轮末回执、没带哈希的即时回执、候选）都只是参考。
//
//   readiness(p, now, busy)   这篇现在能不能定下
//   decide(m)                 定下时是谁写的最后一版、确不确定
//   canStamp(dec)             能不能替它改署名
//   inferFrom(cands)          没有可用回执时按候选推断
//
// 证据
//   即时回执（via hook / op / save / tool：Claude 钩子、bridge 操作、文件路由、别家扩展在工具完成那一刻报的）：收下那一刻当场算内容哈希。
//     哈希等于最终内容 → 最后一版就是它写的。事件时刻比收下时刻早 5 秒以上（迟到的投递）、或没算出来 → 不带哈希，降为参考。
//   轮末回执（via turn / event）：只证明「这一轮里改过这篇」，时刻是收工时刻——证明不了最后一版是它写的，只作参考。
//   候选：最后一次变化那一刻在这个空间里在跑的会话。
//   文件自称：最终内容里的 last_edited_by（claimed）与清单里上一版的自称（prevClaimed；新建为 ''，不知道为 undefined）。
//     claimed !== prevClaimed 说明这一段里有人特意写了这个署名，参考判定里它压过回执方。
//
// Claim = { agent: 四家之一 | 'user' | null（认不出是谁）, sid, sub?, at, via, origin?, hash?, dir? }
//   hash：即时回执收下那一刻的内容哈希（null = 那时文件不在；没有这个字段 = 参考：轮末回执、迟到投递、没算出来、文件夹级回执的后续变化）
//   dir：文件夹级展开出来的（不能拿来改判已定下的条目）
import { EDITORS } from './rules.mjs';

export const QUIET_MS = 2000;                 // 最后一次变化之后这么久没再变
export const CHURN_MAX_MS = 2 * 60_000;       // 一直在变：从第一次变起超过这么久就不再等「没再变」（只越过这一条，不越过等会话）
export const WAIT_CAP_MS = 30 * 60_000;       // 等会话收工的上限（从第一次变化算）
export const COVER_SLACK_MS = 1000;           // 参考回执的时刻比最后一次变化早这么点也算覆盖（事件比写入晚一拍到）
export const INSTANT_VIAS = Object.freeze(['hook', 'op', 'save', 'tool']);

const refOf = (agent, sid) => `${agent}:${sid || 'new'}`;
/** 一条回执的「谁」：'<agent>:<sid>' | 'user' | 'unknown'。 */
export const tagOf = (c) => (!c.agent ? 'unknown' : c.agent === 'user' ? 'user' : refOf(c.agent, c.sid));
const uniq = (a) => [...new Set(a)];
const latest = (list) => list.reduce((a, b) => (b.at >= a.at ? b : a));
const isInstant = (c) => INSTANT_VIAS.includes(c.via);
const hashed = (c) => c.hash !== undefined;

/** 时刻上「最后一版就是它」的有名有姓、带哈希的即时回执（定下之前还不知道最终哈希，按时刻：它之后文件没再变）。 */
function pinByTime(p) {
  const named = (p.instant || []).filter((c) => c.agent && hashed(c) && c.at >= p.lastAt - COVER_SLACK_MS);
  return named.length ? latest(named) : null;
}

/**
 * 这篇现在能不能定下。p = 待定项 { firstAt, lastAt, instant, turn, waitFor: Set|Array }；busy(ref) → 那个会话此刻在不在干活
 * （等用户点卡 / 回答的不算在干活，由 busy 自己判）。
 * → { ready: false, why: 'quiet' | 'busy', waitingFor? } | { ready: true, capped? }
 *   capped：等到上限才定下的（只用于日志；不再拿来当反证）。
 * 规则：最后一次变化之后 2 秒没再变（连续变超过 2 分钟就不再等这一条）；要等的人都收工了（上限 30 分钟）。
 *   要等的人 = 有回执的会话 + 最后一次变化那一刻在跑、还没给回执的候选；
 *   例外：已经被有名有姓、带哈希的即时回执按时刻钉住的，只等回执方自己（不在它这一轮中途盖章）；回执方是用户的谁都不等。
 *   没钉住时可能要等满 30 分钟（候选一直在干活）——已知代价，见设计记录。
 */
export function readiness(p, now, busy) {
  const churn = now - p.firstAt >= CHURN_MAX_MS;
  if (now - p.lastAt < QUIET_MS && !churn) return { ready: false, why: 'quiet' };
  const receiptTags = uniq([...(p.instant || []).filter((c) => c.agent && c.agent !== 'user' && c.sid), ...(p.turn || [])].map(tagOf));
  const pin = pinByTime(p);
  let waits;
  // 钉住的回执是用户的、或没有会话 id（问不了它在不在干活）：谁都不等，静默期过了就定（有意如此）
  if (pin) waits = pin.agent === 'user' || !pin.sid ? [] : [tagOf(pin)];
  else waits = uniq([...receiptTags, ...(p.waitFor || [])]);
  const busyNow = waits.filter((r) => { try { return !!busy(r); } catch { return false; } });
  if (!busyNow.length) return { ready: true };
  if (now - p.firstAt < WAIT_CAP_MS) return { ready: false, why: 'busy', waitingFor: busyNow };
  return { ready: true, capped: true };
}

/** 没有可用回执：候选恰好一个 → 那一家、不确定；多个 → 候选；没有 → 外部。 */
export function inferFrom(cands) {
  const list = uniq(cands || []);
  if (list.length === 1) {
    const i = list[0].indexOf(':');
    return { by: list[0].slice(0, i), session: list[0].endsWith(':new') ? null : list[0], via: 'watch', sure: false };
  }
  return { by: null, session: null, via: 'watch', sure: false, ...(list.length > 1 ? { candidates: list.slice(0, 8) } : {}) };
}

/**
 * m = { H（最终内容哈希；删除为 null）, lastAt, instant: [Claim], turn: [Claim], cands: [ref], claimed, prevClaimed（undefined = 不知道） }
 * → { by, session, sub?, via, sure, origin?, candidates?, contested?, pinned }
 * 1 有名有姓的即时回执按哈希钉住 → 那一家，确定，pinned（唯一能「确定」的一条）
 * 2 认不出是谁的即时回执按哈希钉住 → by 空、不确定
 * 3 覆盖最后一次变化的参考回执（轮末回执 + 没带哈希的即时回执，按时刻）→ 一律不确定：
 *   先排除「这一段对这篇报过带哈希的即时回执、却没有一条等于最终哈希」的会话（它的写入被后来的覆盖了），它们只进 contested；
 *   剩下恰好一个会话 S（那一家 A）→ by = A、session = S；但自称是别的值、而且是这一段新写的（claimed !== prevClaimed）
 *     → by = 自称（是四家之一时，否则空）、session 空；候选 = S + 别的候选；
 *   剩下多个 → by = 自称（在它们之内时）否则空，列候选。
 * 4 否则按候选推断（排除掉的会话不当候选；排除之后一个候选都不剩，就退回被排除的会话来推断——恰好一个 → 那一家、不确定）。
 * 没钉住 / 没覆盖最后一版 / 被排除的回执只记进 contested（也改过）。
 */
export function decide(m) {
  const instant = m.instant || [], turn = m.turn || [];
  const all = uniq([...instant, ...turn].map(tagOf));
  const others = (keep) => { const o = all.filter((t) => !keep.includes(t)); return o.length ? { contested: o.slice(0, 8) } : {}; };
  const byHash = (list) => list.filter((c) => hashed(c) && c.hash === m.H);
  const from = (w) => ({ ...(w.sub ? { sub: w.sub } : {}), via: w.via, ...(w.origin ? { origin: w.origin } : {}) });
  // 1
  const pins = byHash(instant.filter((c) => c.agent));
  if (pins.length) {
    const w = latest(pins);
    const session = w.agent === 'user' ? null : (w.sid ? refOf(w.agent, w.sid) : null);
    return { by: w.agent, session, ...from(w), sure: true, ...others([tagOf(w)]), pinned: true };
  }
  // 2
  const upins = byHash(instant.filter((c) => !c.agent));
  if (upins.length) return { by: null, session: null, via: latest(upins).via, sure: false, ...others(['unknown']), pinned: false };
  // 到这里有名有姓的带哈希即时回执一条都没对上：报过的会话都被排除
  const wrong = new Set(instant.filter((c) => c.agent && hashed(c)).map(tagOf));
  const cands = uniq(m.cands || []).filter((r) => !wrong.has(r));
  // 3
  const refs = [...turn, ...instant.filter((c) => !hashed(c))].filter((c) => c.agent && c.at >= m.lastAt - COVER_SLACK_MS && !wrong.has(tagOf(c)));
  const refTags = uniq(refs.map(tagOf));
  if (refTags.length === 1) {
    const w = latest(refs);
    const S = refTags[0], A = w.agent;
    const sessionOf = A === 'user' ? null : S;
    if (m.claimed && m.claimed !== A && m.claimed !== m.prevClaimed) {
      const by = EDITORS.includes(m.claimed) ? m.claimed : null;
      return { by, session: null, ...from(w), sure: false, candidates: uniq([S, ...cands]).slice(0, 8), ...others(refTags), pinned: false };
    }
    const more = uniq([S, ...cands]);
    return { by: A, session: sessionOf, ...from(w), sure: false, ...(more.length > 1 ? { candidates: more.slice(0, 8) } : {}), ...others(refTags), pinned: false };
  }
  if (refTags.length > 1) {
    const agents = new Set(refs.map((c) => c.agent));
    const by = m.claimed && agents.has(m.claimed) ? m.claimed : null;
    const mine = by ? uniq(refs.filter((c) => c.agent === by).map(tagOf)) : [];
    const w = latest(refs);
    return { by, session: mine.length === 1 && by !== 'user' ? mine[0] : null, via: w.via, sure: false, candidates: refTags.slice(0, 8), ...others(refTags), pinned: false };
  }
  // 4 排除之后一个候选都不剩：退回被排除的会话来推断（同一家先用工具写、再自己用命令行改，空间里只有它；钩子回执后被格式化工具重写）
  if (!cands.length && wrong.size) {
    const back = [...wrong].filter((t) => t.includes(':'));
    if (back.length) return { ...inferFrom(back), ...others(back), pinned: false };
  }
  return { ...inferFrom(cands), ...others([]), pinned: false };
}

/**
 * 能不能替它改署名：只有被有名有姓的即时回执按哈希钉住（pinned）、而且是四家之一（用户、认不出是谁的不盖）。
 * 第二个参数不再用（老调用方传了也无妨）。改名 / 移动不盖章由 journal 判（不是这一刻写的内容）。
 */
export function canStamp(dec) {
  return !!dec && dec.pinned === true && dec.sure === true && EDITORS.includes(dec.by);
}

export const _isInstant = isInstant;
