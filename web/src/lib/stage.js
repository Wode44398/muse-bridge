// 演出台（bridge build 工作区 design/演出台/接口.md §3）的前端部分：录制器出帧前要确认这个视口已经把服务端发来的
// 事件都应用并画完了。服务端在演出实例里给每条 SSE 连接编号、每个事件带 `id: <连接>:<序号>`；这里记下每条连接
// 「已应用到哪个序号」，Svelte 把这一批状态改动画进 DOM（tick）之后才更新，挂在 window.__stage 上给录制器读。
//
// 只在演出实例里生效：录制器开页前按 /api/stage/load 回的 preset 写入 localStorage 'bridge-stage'='1'。
// 普通实例没有 id 行，noteSseId 也不会被调用；即使有人手动设了这个键，也只是多挂一个只读对象。
// 时间、随机数、动画起点由录制器注入的虚拟时钟统一接管，这里不碰。

import { tick } from 'svelte';

const on = (() => { try { return localStorage.getItem('bridge-stage') === '1'; } catch { return false; } })();

const applied = Object.create(null);
const open = new Set();
let pending = null;

function flush() {
  const batch = pending;
  pending = null;
  tick().then(() => {
    for (const [c, s] of Object.entries(batch)) if (!(applied[c] >= s)) applied[c] = s;
  });
}

/**
 * 是否演出实例。跨窗口合并的 attach（chat/attachShare.js）要看它：跟随窗口的事件经 BroadcastChannel 转来、没有自己的
 * SSE 连接和 id 行，录制器就无从判断那个视口追平了没有，所以演出实例里每个视口各连各的。
 */
export const stageActive = () => on;

/** SSE 帧里的 id 行（'c3:17'）：这条连接的第 17 个事件已交给处理函数。 */
export function noteSseId(id) {
  if (!on || !id) return;
  const i = id.lastIndexOf(':');
  if (i <= 0) return;
  const c = id.slice(0, i), s = Number(id.slice(i + 1));
  if (!Number.isFinite(s)) return;
  open.add(c);
  if (!pending) { pending = Object.create(null); queueMicrotask(flush); }
  if (!(pending[c] >= s)) pending[c] = s;
}

/** 一条 SSE 连接读完 / 断了：不再算这个视口要等的连接。 */
export function noteSseClosed(ids) {
  if (!on) return;
  // 等最后一批事件也画完再摘掉：否则录制器会在最后几个事件还没进 DOM 时就当这条连接不用等了
  const list = [...ids];
  Promise.resolve().then(() => tick()).then(() => { for (const c of list) open.delete(c); });
}

if (on && typeof window !== 'undefined') {
  window.__stage = {
    get ready() { return document.readyState === 'complete'; },
    applied,
    conns: () => [...open],
    key(el) {
      const k = el && el.closest ? el.closest('[data-stage-key]') : null;
      return k ? k.getAttribute('data-stage-key') : null;
    },
  };
}

// 演出用的界面覆盖（只在演出模式里认，键由 /api/stage/load 回的 preset 写入；普通实例永远是 null = 用产品默认值）。
// 工作流主卡点阵的行数上限：产品默认 8 行（35×8=280 格，超过按比例压缩、黄格并进白格）；片子要「真的显示一千多个 agent」时
// 剧本写 stage.prefs.wfDotRows，0 = 不封顶。
function stageNum(key) {
  if (!on) return null;
  try { const v = localStorage.getItem(key); if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; } catch { return null; }
}
const wfRows = stageNum('bridge-stage-wf-rows');
/** 工作流主卡点阵的行数上限；dflt = 产品默认。 */
export function stageWfDotRows(dflt) { return wfRows == null ? dflt : wfRows === 0 ? 100_000 : Math.floor(wfRows); }

// 工作流计时按「拟真」速度快进：剧本工作流写了 timer（自然时长压进片子时长），/api/stage/load 回的 preset 带上
// bridge-stage-wf-scale = { <工作流工具行 id>: 倍数 }。显示时长的地方（工作流卡、详情、任务面板、主 agent 状态行）乘上它；
// 判卡住（90 秒没心跳）、首字延迟、回复节奏都还按演出时间，不受影响。普通实例永远是 1。
const wfScale = (() => {
  if (!on) return null;
  try { const v = JSON.parse(localStorage.getItem('bridge-stage-wf-scale') || 'null'); return v && typeof v === 'object' ? v : null; } catch { return null; }
})();
/** 这个工作流工具行的时长显示倍数（没有就是 1）。 */
export function stageTimeScale(toolId) {
  const k = wfScale && toolId ? Number(wfScale[toolId]) : 0;
  return k > 1 ? k : 1;
}
/** 有没有快进的工作流（状态行据此加快刷新）。 */
export const stageFastForward = () => !!wfScale;
/** 计时器刷新间隔：快进时每秒一跳会一次跳十几分钟，改成 50ms 一跳（帧率下看着是在滚）。 */
export function stageTickMs(ms, scale) { return scale > 1 ? 50 : ms; }
/**
 * 主 agent 状态行的用时：这一轮里有快进的工作流时，工作流在跑的那段按它的倍数加上去（工作流 4h、状态行 20s 对不上）。
 * m = 一条 assistant 消息（segments 里 kind:'tools' 的 tools 带 task）。
 */
export function stageElapsed(m, now = Date.now()) {
  if (!wfScale || !m || !Array.isArray(m.segments)) return (m && m.elapsed) || 0;
  // 自己按 now 算（m.elapsed 一秒才更新一次，快进时一跳就是好几分钟）
  const base = m.startedAt ? Math.max(0, now - m.startedAt) : (m.elapsed || 0);
  let extra = 0;
  for (const seg of m.segments) if (seg && seg.kind === 'tools' && Array.isArray(seg.tools)) extra += stageToolsBoost(seg.tools, now);
  return base + extra;
}
/** 一组工具行里快进的工作流在跑的那段，按倍数多出来的毫秒（工具组行尾的计时、状态行都加上它）。 */
export function stageToolsBoost(tools, now = Date.now()) {
  if (!wfScale || !Array.isArray(tools)) return 0;
  let extra = 0;
  for (const tl of tools) {
    const k = stageTimeScale(tl && tl.id);
    const task = tl && tl.task;
    if (k <= 1 || !task || !task.startedAt) continue;
    const end = task.endedAt || (task.usage && task.usage.ms ? task.startedAt + task.usage.ms : 0) || now;
    extra += (k - 1) * Math.max(0, Math.min(end, now) - task.startedAt);
  }
  return extra;
}
