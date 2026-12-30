// 和服务端对账：哪些线程此刻在跑、哪些线程缓存的内容落后了。
//
// 总线的 codex.run 只在开跑、收尾那一刻各推一次。这台设备那时断着线、页面在后台、或上一轮还没收口，这一下就过去了，
// 界面会一直停在上一轮的「已完成」。所以凡是可能漏过事件的时候（总线连上、回到前台、点开线程、一轮收口）都来这里
// 问一次服务端，按它说的补上，不靠每个事件都收到。

import { codexApi } from '../api.js';
import { codex, lastTurn } from './state.svelte.js';
import { attach, isRunning } from './run.svelte.js';   // 互相引用：只在调用时取，加载顺序无碍
import { loadThread, refreshSessions } from './sessions.svelte.js';

const RETRY = [1500, 4000, 10_000, 30_000];   // 再连不上就等总线重连那一下
let timer = 0, due = 0, flight = null, queued = false, rev = 0, tries = 0;

/** 在跑的轮变了（总线的 codex.run）：此刻正在路上的对账结果可能已经旧了。 */
export function noteRunEvent() { rev++; }

/** 稍后对一次账；挨在一起的几次合成一次，按最早的那次来。 */
export function requestSync(delay = 300) {
  const at = Date.now() + delay;
  if (timer && at >= due) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(syncRuns, delay);
}

/** 对账。all：没打开过的线程也接上（进页时）。返回时该接的都已经开始接。 */
export async function syncRuns({ all = false } = {}) {
  clearTimeout(timer);
  timer = 0;
  while (flight) { if (!all) { queued = true; return flight; } await flight; }
  flight = once(all);
  try { await flight; } finally { flight = null; }
  if (queued) { queued = false; requestSync(0); }
}

async function once(all) {
  let runs = null;
  try {
    for (let n = 0; n < 3; n++) {
      const at = rev, a = await codexApi.active();
      runs = Array.isArray(a?.runs) ? a.runs : a?.active && a.sessionId ? [a] : [];
      if (at === rev) break;
    }
  } catch {
    if (tries < RETRY.length) requestSync(RETRY[tries++]);
    return;
  }
  tries = 0;
  runs = runs.filter((x) => x.sessionId);
  codex.liveRuns = Object.fromEntries(runs.map((x) => [x.sessionId, { startedAt: x.startedAt || 0, userText: x.userText || '' }]));
  for (const run of runs) {
    const th = codex.threads[run.sessionId];
    if (isRunning(th) || !(th || all || codex.view === 'inbox')) continue;
    if (finished(th, run)) requestSync(3000);
    else attach(run.sessionId, run.userText || '', run.startedAt || 0);
  }
}

// 终态已经收到、服务端那边还在收尾（落记录、交代协作）的一小会儿，在跑表里仍有它：同一轮不再接一遍，稍后再看。
// 还没拿到编号就停了的认不出是不是同一轮，刚停的那一会儿先当它是；开跑前就被拒的不算（多半正是别的设备在跑）
const CLOSING_MS = 10_000;
function finished(th, run) {
  const turn = lastTurn(th);
  if (!turn?.settled || turn.live) return false;
  if (turn.lastId) return turn.lastId === run.turnId;
  return (turn.status === 'stopped' || !run.turnId) && Date.now() - turn.endedAt < CLOSING_MS;
}

const has = (turn, id) => !turn.lost && (turn.id === id || turn.lastId === id || turn.root === id || !!turn.parts?.includes(id)
  || turn.rows.some((r) => r.kind === 'steer' && r.id === 'queued:' + id));

/**
 * 会话列表刚拉回来：缓存过的线程里没有列表记着的最后那一轮，就是有一整轮没看到。正开着的当场重读，其余的下次打开时重读。
 * 后面又有一轮在跑也照补（补在它前面）：等它跑完，列表记的最后一轮就是它了，漏的那轮再也看不出来。
 * 同一轮只补一次：Codex 的历史里可能就是没有它（回退过）。没读成的不算。
 */
export function catchUp() {
  for (const s of codex.sessions) {
    const id = s.latest?.turnId, th = codex.threads[s.id];
    if (!id || !th?.turns.length || th.loading || th.missed === id || th.turns.some((x) => has(x, id))) continue;
    th.missed = id;
    if (codex.sessionId === s.id) loadThread(s.id).then(() => { if (th.error) th.missed = ''; });
    else th.loaded = false;
  }
}

/** 断过线之后：在跑的和漏掉的都对一遍。列表还没拉过的（正在进页）由进页那一趟拉。 */
export function resync() {
  requestSync(0);
  if (codex.booted) refreshSessions();
}
