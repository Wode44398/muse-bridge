// 桌宠的节奏（Claude 分页的 Clawd、Codex 分页的吉祥物共用）：agent 快手快脚连着干好几步时（读一下、搜一下、改一下、跑一下，
// 中间夹着一两秒的想和写），桌宠要是跟着每一下换道具、换脸，看着就像在抽搐。所以不跟每一下，跟「最近这一阵主要在干什么」：
//   每件道具（kit）攒一个分：agent 正在干的那件随时间往上涨，所有的分按半衰期往下落；
//   放下手上这件、换成分最高的那件，要同时满足三条——
//     ① 那件攒够了（FLOOR，一两百毫秒就过去的小步骤攒不够）；
//     ② 明显压过手上这件（LEAD 倍，两件来回穿插时不来回换）；
//     ③ 手上这件已经拿出来够久了（dwell，状态表里可以按道具另给）。
// 于是：真换了一种活儿干上一阵，他才换道具；一串碎步里他挑占时间最多的那件一直干着；工具之间想一想、写一句，他手上的活儿不停。
// 纯计算，不碰 DOM，时间由调用方给。单测在两边各一份（用各自的状态表）：clawdPet/tempo.test.js、codexPet/detect.test.js
export const TEMPO = {
  half: 3500,       // 分的半衰期（毫秒）：多久以前的活儿还算数
  lead: 1.5,        // 新那件的分要到手上这件的几倍才换
  floor: 900,       // 新那件至少攒到多少分才换（单位是毫秒：分量 1 的活儿一直干，起初差不多一毫秒涨一分）
  poll: 300,        // 还在比的时候，隔多久再看一眼
  dwell: 4000,      // 一件道具拿出来以后至少用多久才肯换（毫秒）
};

export class Tempo {
  constructor(o = {}) { this.o = { ...TEMPO, ...o }; this.reset(0); }
  // 一轮结束：分全清掉，下一轮从头攒
  reset(now) { this.s = new Map(); this.req = null; this.w = 0; this.at = now; }
  // 把分算到 now：所有分按半衰期落；这段时间一直在干的那件涨上去（涨多少 = 这段时间按同一条衰减曲线积出来的量）
  advance(now) {
    const dt = now - this.at;
    if (!(dt > 0)) return;
    this.at = now;
    const tau = this.o.half / Math.LN2, k = Math.exp(-dt / tau);
    for (const [key, v] of this.s) { v.score *= k; if (v.score < 1 && key !== this.req) this.s.delete(key); }
    if (this.req) this.s.get(this.req).score += this.w * tau * (1 - k);
  }
  // agent 现在改干 key 这件了。name = 具体的状态名（同一件道具可能对着好几个状态，换过去时用最近的那个）；
  // w = 分量：工具之间的想和写是过门，分量给小一点，它们就不容易把手上的活儿顶掉
  request(key, name, w, now) {
    this.advance(now);
    const v = this.s.get(key);
    if (v) v.name = name; else this.s.set(key, { score: 0, name });
    this.req = key; this.w = w ?? 1;
  }
  // agent 停下来等人（审批、提问、额度）：谁都不涨，只往下落
  rest(now) { this.advance(now); this.req = null; }
  score(key, now) { if (now != null) this.advance(now); const v = this.s.get(key); return v ? v.score : 0; }
  /**
   * 手上拿着 cur 这件、已经拿了 shown 毫秒、至少要拿 dwell 毫秒：现在换不换？
   * 回 { key, name, wait }：key 不等于 cur 就是该换了，name 是换过去演哪个状态；
   * wait > 0 = 还在比，过这么久再问一次；0 = 稳了，等 agent 换活儿再说。
   */
  pick(cur, shown, dwell, now) {
    this.advance(now);
    let best = null, bs = -1;
    for (const [key, v] of this.s) if (v.score > bs) { best = key; bs = v.score; }
    const stay = (wait) => ({ key: cur, name: null, wait });
    if (best == null || best === cur) return stay(this.req && this.req !== cur ? this.o.poll : 0);
    const cs = this.score(cur);
    if (bs < this.o.floor || bs < cs * this.o.lead) return stay(this.o.poll);
    if (shown < dwell) return stay(Math.max(1, dwell - shown));
    return { key: best, name: this.s.get(best).name, wait: 0 };
  }
}

/**
 * 他手上该干哪个状态。S = 状态表（Clawd：scenes.js 的 SCENES；Codex：detect.js 的 MOOD_TEMPO。用到 kit / act / w / dwell / urgent），want = agent 此刻在做什么，
 * was = 他手上正在干的，held = 手上这件拿出来多久了（没拿着、正在往回收 = Infinity）。'idle' = 没在干活。
 * 回 { to, wait, urgent }：to 等于 was 就是不换；wait > 0 = 过这么久再问一次；urgent = 马上换（收的时候也不用放慢）。
 */
export const kitIn = (S, name) => (S[name] ? S[name].kit || S[name].act || name : name);
export function follow(t, S, want, was, held, now) {
  // 开工、收工、停下来等你的那阵子（以及它一过，你答了、批了）：马上换，不看节奏
  if (want === 'idle' || was === 'idle' || S[want].urgent || S[was].urgent) return { to: want, wait: 0, urgent: true };
  const kw = kitIn(S, want), r = t.pick(kitIn(S, was), held, S[was].dwell ?? t.o.dwell, now);
  let to = r.name == null ? was : r.name;
  if (kitIn(S, to) === kw) to = want;                    // 换到（或留在）agent 正在干的这件上：用它最新的那个状态名（本子上读 ↔ 写）
  // 换到的是最近这一阵的主活儿、不是 agent 此刻在干的：接着盯着，agent 这件干久了再跟过去
  const wait = r.wait || (kitIn(S, to) !== kw ? t.o.poll : 0);
  return { to, wait, urgent: false };
}
