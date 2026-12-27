// 回放台的播放器：按剧本里的时刻把一个场景喂给「调试口」（web/src/lib/collab/hub.svelte.js 的 collabDebugApi()，
// 或真实页面上的 window.__bridgeCollab）。不依赖 node：页面里（打包进回放页、或端到端里注入）与脚本里都能用。
//
//   import { SCENES } from './fixtures.mjs';
//   import { playScene } from './player.mjs';
//   const dbg = collabDebugApi();            // 页面里；真实实例上是 window.__bridgeCollab（先开 localStorage['bridge-collab-debug']='1'）
//   const p = playScene(SCENES.play.steps, dbg, { speed: 1, onBeat: (text) => …, onUi: (ui) => … });
//   p.stop();
//
// 夹具里的时刻以 make.mjs 的 T0 为「此刻」；真实页面上的表是真实时间，所以喂之前把事件里的时刻整体平移到现在（rebase）。
import { T0 } from './make.mjs';

const TIME_KEYS = new Set(['at', 'startedAt', 'bgSince', 'endedAt', 'createdAt', 'lastAt', 'updatedAt', 'since', 'pausedAt']);
/** 把对象里所有时刻字段平移 delta 毫秒（深拷贝；0 与非数字不动——0 是「没有」）。 */
export function rebase(v, delta) {
  if (Array.isArray(v)) return v.map((x) => rebase(x, delta));
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    // rev 是版本号、ref 里的 new:<startedAt> 要跟着 startedAt 走
    if (TIME_KEYS.has(k) && typeof x === 'number' && x > 1e11) out[k] = x + delta;
    else if (k === 'ref' && typeof x === 'string' && /:new:\d+$/.test(x)) out[k] = x.replace(/(\d+)$/, (n) => String(Number(n) + delta));
    else out[k] = rebase(x, delta);
  }
  return out;
}

/** 一个场景的步骤 → 调试口认的指令序列 [{ at, say, load? | feed? | ui? | viewed? }]，时刻平移到 now。 */
export function toCommands(steps, now = Date.now()) {
  const d = now - T0;
  const out = [];
  for (const s of steps) {
    const base = { at: s.at, say: s.say || '' };
    if (s.overview) out.push({ ...base, load: rebase(s.overview, d) });
    else if (s.ev) out.push({ ...base, feed: rebase(s.ev, d) });
    else if (s.ui || s.viewed) out.push({ ...base, ...(s.ui ? { ui: s.ui } : {}), ...(s.viewed ? { viewed: s.viewed } : {}) });
  }
  return out;
}

/**
 * 播放。dbg = 调试口 { load, feed, freeze, noteViewed }；speed = 倍速（0.25 = 慢放四倍）；
 * onBeat(text, at) = 每一拍的说明；onUi(ui) = 剧本里「用户换了页」的那几拍（回放页自己决定怎么演，不给就跳过）。
 * 先冻结 store（真的总线事件与重拉都不进来），回 { stop, done: Promise }。
 */
export function playScene(steps, dbg, { speed = 1, onBeat = null, onUi = null, now = Date.now() } = {}) {
  const cmds = toCommands(steps, now);
  const timers = [];
  let stopped = false;
  try { dbg.freeze(true); } catch {}
  const run = (c) => {
    if (stopped) return;
    try {
      if (c.load) dbg.load(c.load);
      if (c.feed) dbg.feed(c.feed);
      if (c.viewed) dbg.noteViewed(c.viewed);
      if (c.ui && onUi) onUi(c.ui);
      if (c.say && onBeat) onBeat(c.say, c.at);
    } catch (e) { console.error('[collab-qa]', e); }
  };
  const done = new Promise((res) => {
    const last = cmds.length ? cmds[cmds.length - 1].at : 0;
    for (const c of cmds) timers.push(setTimeout(() => run(c), c.at / speed));
    timers.push(setTimeout(res, last / speed + 50));
  });
  return { stop() { stopped = true; for (const x of timers) clearTimeout(x); }, done, commands: cmds };
}
