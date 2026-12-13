// 演出时钟。演出时间 t = 从开演（剧本 stage.at）起算的毫秒数。
//
//   real  ：还没装剧本，一切照真实时间。
//   wall  ：装好剧本后的默认模式（预览 / 排练）：t 跟着墙上时钟走。
//   frame ：逐帧录制。t 只由导演 POST /api/stage/clock 推进；进程里的 Date.now() / new Date() 也换成 stage.at + t，
//           于是工作流速率、运行时长、帧里带的时间戳、写进 transcript 的时间都和画面上的虚拟时钟对得上。
//           setTimeout / setInterval 不动：心跳、清扫这类不影响画面的计时照旧按真实时间走。
//
// 演员的每一次等待都走这里（sleepUntil / block），时钟因此知道「此刻还有没有演员在干活」：
// advance(t) 按到期先后逐个叫醒，每叫醒一个就等到所有演员重新停下（静止）再叫下一个——同一份剧本推进到同一个 t，
// 发出去的事件序列每次都一样，与真实时间、机器快慢无关。

const RealDate = Date;
const realNow = () => RealDate.now();

let mode = 'real';
let at = 0;         // 开演时刻（毫秒时间戳）
let wallBase = 0;   // wall 模式下 t=0 对应的真实时刻
let frameT = 0;

export const clockMode = () => mode;
export const stageAt = () => at;
/** 当前演出时间（毫秒，从开演起算）。real 模式下没有意义，回 0。 */
export function stageT() {
  if (mode === 'frame') return frameT;
  if (mode === 'wall') return realNow() - wallBase;
  return 0;
}
/** 进程里的「现在」。 */
export function stageNow() {
  return mode === 'real' ? realNow() : at + stageT();
}

function installDate() {
  if (globalThis.Date.__stage) return;
  function StageDate(...a) {
    if (!new.target) return new RealDate(stageNow()).toString();
    return a.length ? new RealDate(...a) : new RealDate(stageNow());
  }
  StageDate.prototype = RealDate.prototype;
  StageDate.now = stageNow;
  StageDate.parse = RealDate.parse;
  StageDate.UTC = RealDate.UTC;
  StageDate.__stage = true;
  globalThis.Date = StageDate;
}

// ── 等待者 ───────────────────────────────────────────────────────────────
// 到期等待：{ due, resolve, timer, seq }；wall 模式挂真实 setTimeout，切到 frame 时撤掉计时器、改由 advance 叫醒。
let waitSeq = 0;
const timed = new Set();

function armReal(w) {
  const ms = Math.max(0, w.due - stageT());
  w.timer = setTimeout(() => fire(w), ms);
}
function fire(w) {
  if (!timed.has(w)) return;
  timed.delete(w);
  if (w.timer) clearTimeout(w.timer);
  w.resolve();
}

/** 等到演出时间 ≥ due。 */
export function sleepUntil(due) {
  if (mode === 'real') return Promise.resolve();
  if (stageT() >= due) return Promise.resolve();
  return new Promise((resolve) => {
    const w = { due, resolve, timer: null, seq: ++waitSeq };
    timed.add(w);
    if (mode === 'wall') armReal(w);
  });
}

/** 按演出时钟延时调用（frame 模式下随 advance 到期）。 */
export function later(fn, ms) {
  sleepUntil(stageT() + ms).then(fn);
}

// ── 演员的忙闲 ───────────────────────────────────────────────────────────
// 每个演员（一个假 CLI 进程）登记一个 actor：running = 正在吐消息或等宿主处理它吐出的消息；
// 停在 sleepUntil / block 上 = 闲。advance 只在全部闲下来之后才继续。
const actors = new Set();
export function registerActor(name) {
  const a = { name, running: true, at: '' };
  actors.add(a);
  return {
    /** 在演出时钟上等到 due（期间算闲）。 */
    async sleep(due, what = 'sleep') {
      a.running = false; a.at = what;
      try { await sleepUntil(due); } finally { a.running = true; a.at = ''; }
    },
    /** 等一个外部事件（用户消息、审批作答、导演放行），期间算闲。 */
    async block(promise, what = 'block') {
      a.running = false; a.at = what;
      try { return await promise; } finally { a.running = true; a.at = ''; }
    },
    /** 手动标闲 / 标忙：yield 最后一条 result 之前标闲——宿主收完一轮后要等下一条消息才会再拉，那段等待不算演员在干活。 */
    idle(what) { a.running = false; a.at = what; },
    busy() { a.running = true; a.at = ''; },
    done() { actors.delete(a); },
    get state() { return a; },
  };
}
export const actorStates = () => [...actors].map((a) => ({ name: a.name, running: a.running, at: a.at, ...(a.last ? { last: a.last } : {}) }));

// 额外的「还有事没落地」探针：演员经宿主的工具开了子会话、给别的会话发了消息，宿主要过一会儿才替对方起一轮，
// 那个演员这时还没登记——不算进去，静止判定就会早一步成立，对方的第一批事件落到哪一帧就看机器快慢了。
const probes = new Set();
export function addBusyProbe(fn) { probes.add(fn); return () => probes.delete(fn); }
const probing = () => { for (const fn of probes) { try { if (fn()) return true; } catch { /* 探针出错当没事 */ } } return false; };

const tickOnce = () => new Promise((r) => setImmediate(r));
/** 等到所有演员都停在等待上（最多 maxMs 真实毫秒）。回 true = 静止，false = 超时（有演员一直在跑）。 */
export async function settle(maxMs = 5000) {
  const end = realNow() + maxMs;
  let calm = 0;
  // 连续几轮 setImmediate 都没有演员在跑才算静止：宿主处理一条消息里的 await（写盘、钩子）会跨好几轮事件循环
  while (realNow() < end) {
    await tickOnce();
    if ([...actors].some((a) => a.running) || probing()) { calm = 0; continue; }
    if (++calm >= 4) return true;
  }
  return false;
}

// ── 模式切换 ─────────────────────────────────────────────────────────────
export function startShow(atMs) {
  at = atMs;
  wallBase = realNow();
  frameT = 0;
  mode = 'wall';
  installDate();
}

/** 切到逐帧模式并推进到 t。回 { t, stalled: [...] }。 */
export async function advance(t, { maxMs = 5000 } = {}) {
  if (mode === 'real') throw Object.assign(new Error('还没装剧本'), { status: 409 });
  if (mode === 'wall') {
    // 第一次进逐帧：导演通常装完剧本立刻调 t=0，这时墙上时钟已经走了几十毫秒——直接对齐到导演给的 t
    // （预卷期间演员都停在等用户消息上，往回拨这一点不会让已经发生的事重演）。已挂的真实计时器全部撤掉。
    frameT = Math.max(0, Math.min(realNow() - wallBase, t));
    mode = 'frame';
    for (const w of timed) if (w.timer) { clearTimeout(w.timer); w.timer = null; }
  }
  if (!(t >= frameT)) throw Object.assign(new Error(`演出时间只能往前走（当前 ${frameT}，请求 ${t}）`), { status: 400 });
  let ok = await settle(maxMs);
  for (;;) {
    let next = null;
    for (const w of timed) if (w.due <= t && (!next || w.due < next.due || (w.due === next.due && w.seq < next.seq))) next = w;
    if (!next) break;
    frameT = Math.max(frameT, next.due);
    fire(next);
    ok = (await settle(maxMs)) && ok;
  }
  frameT = t;
  return { t, stalled: ok ? [] : actorStates().filter((a) => a.running) };
}

/** 回到墙上时钟（逐帧录完后想接着实时预览）：从当前演出时间接着走。 */
export function toWall() {
  if (mode !== 'frame') return;
  wallBase = realNow() - frameT;
  mode = 'wall';
  for (const w of timed) armReal(w);
}

// 给宿主计时器用的「演出时钟版 setTimeout」（会话协作的唤醒判定、协作在跑表的去抖与限频……，见 runtime/host-timer.mjs）：
// 到期跟着演出时间走，逐帧时随 advance 按先后叫醒，同一份剧本每次落在同一时刻。句柄是普通对象，clear 认它也认真的 Timeout。
// 挂着的宿主计时器数：导演台据此判断「宿主答应的事是不是还要等演出时间到点」（那时候干等送达没有意义）。
let hostTimers = 0;
export const hostTimersPending = () => hostTimers;
export const stageTimer = {
  set(fn, ms) {
    const h = { cancelled: false, done: false };
    hostTimers++;
    sleepUntil(stageT() + Math.max(0, Number(ms) || 0)).then(() => {
      if (h.done) return;
      h.done = true; hostTimers--;
      if (!h.cancelled) fn();
    });
    return h;
  },
  clear(h) {
    if (h && typeof h === 'object' && 'cancelled' in h) { if (!h.done) { h.done = true; hostTimers--; } h.cancelled = true; }
    else clearTimeout(h);
  },
};
