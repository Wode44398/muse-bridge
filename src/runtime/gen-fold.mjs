// 重放缓冲里的任务进度折叠：同一个任务（taskId）的 task_progress 在 gen.events 里只留一条。
//
// 为什么：工作流的 task_progress 每条都带【整个工作流】的进度快照（所有 agent 的记录，每个 ~250 字节），
// agent 每动一下就来一条。一个跑了 7 小时、130 多个 agent 的工作流，缓冲里攒了 5000 多条快照、
// 270MB 以上（12-04 实测）。切回这个会话时 /api/attach 把缓冲整段重放，手机按网速一点点下，
// 工作流卡的 agent 数和点阵就跟着「从头播一遍」，长任务一进去被硬控几十秒；服务端内存也跟着涨。
//
// 怎么折：新的一条到达时，把它和缓冲里这个任务上一条的效果合成一条，删掉旧的、新的放在队尾
//（= 最新那条原来的位置，与 task_update / task_done 等其它事件的先后关系不变）。合成规则对齐前端
// chat/events.js 的 task_progress 分支，前端重放这一条与逐条重放所有旧条，得到的任务状态相同：
//   · progress：按 (type,index) 合并（新的原位覆盖、新键追加、新快照里没有的旧记录保留），并按
//     【每条原事件自己的 at】给 agent 补 startedAt——与 web/src/lib/taskModel.js 的 mergeProgress 同口径，
//     折叠后补好的 startedAt 前端会原样沿用；
//   · usage / lastTool / summary：前端只在有值时覆盖 → 取最近一条有值的；
//   · description：取最近一条有值的（前端把首条当标题、后续当当前步骤；task_start 已给标题，差别只在
//     task_start 没带描述的边角情况：当前步骤会显示成标题）。
// 直播订阅者不受影响：仍逐条实时收到原始事件。

const AGENT = 'workflow_agent';
const entryKey = (e) => `${e.type}:${e.index}`;

// 同 taskModel.js stampStart：agent 第一次离开排队态（state !== 'start'）时记开工时刻；已有的沿用。
function stampStart(e, old, at) {
  if (e.type !== AGENT || e.startedAt !== undefined) return e;
  if (old && old.type === AGENT && old.startedAt !== undefined) return { ...e, startedAt: old.startedAt };
  if (e.state === 'start') return e;
  return { ...e, startedAt: at };
}

// 同 taskModel.js mergeProgress（服务端不引前端模块，抄一份；gen-fold.test.mjs 拿两边对拍）。
export function mergeSnapshot(prev, incoming, at) {
  const fresh = Array.isArray(incoming) ? incoming.filter(Boolean) : [];
  if (!prev || !prev.length) return fresh.map((e) => stampStart(e, undefined, at));
  const table = new Map();
  for (const e of prev) if (e) table.set(entryKey(e), e);
  for (const e of fresh) { const k = entryKey(e); table.set(k, stampStart(e, table.get(k), at)); }
  return [...table.values()];
}

// prev = 缓冲里这个任务上一条（已折叠过的）task_progress，next = 刚到的原始事件 → 合成后的新事件（不改入参）。
export function foldProgressEvent(prev, next) {
  const at = next.at || Date.now();
  const out = { ...next };
  if (!prev) {
    if (Array.isArray(next.progress)) out.progress = mergeSnapshot(null, next.progress, at);
    return out;
  }
  if (!out.toolUseId && prev.toolUseId) out.toolUseId = prev.toolUseId;
  if (!out.description && prev.description) out.description = prev.description;
  if (!out.lastTool && prev.lastTool) out.lastTool = prev.lastTool;
  if (!out.summary && prev.summary) out.summary = prev.summary;
  if (!out.usage && prev.usage) out.usage = prev.usage;
  if (!out.rate && prev.rate) out.rate = prev.rate;   // 输出速度（tok-rate.mjs）：前端只在有值时覆盖 → 取最近一条有值的
  if (Array.isArray(next.progress)) out.progress = mergeSnapshot(prev.progress, next.progress, at);
  else if (Array.isArray(prev.progress)) out.progress = prev.progress;
  return out;
}

// 输出速度帧只看最新一条：主线程的 rate（整个缓冲一条）、子 agent 的 task_rate（每个 taskId 一条）。
// 一轮几分钟就是几百条，重放时逐条播没有意义；删旧的、新的放队尾（前端对这两种帧只做覆盖写）。
export function bufferLatestRate(gen, obj) {
  if (!obj || (obj.type !== 'rate' && obj.type !== 'task_rate')) return false;
  const key = obj.type === 'rate' ? 'rate' : 'task_rate:' + (obj.taskId || '');
  let last = gen.__latestRate;
  if (!last) {
    last = new Map();
    Object.defineProperty(gen, '__latestRate', { value: last, enumerable: false, writable: true });
  }
  const prev = last.get(key);
  const i = prev ? gen.events.lastIndexOf(prev) : -1;
  if (i >= 0) gen.events.splice(i, 1);
  gen.events.push(obj);
  last.set(key, obj);
  return true;
}

// genEmit 用：把 task_progress 折进 gen.events。返回 true = 已处理（调用方别再 push）。
// 「上一条」按 taskId 记在 gen 上（不可枚举，listGens 等快照不会带出去）；找不到（被别处 filter 掉了）就当第一条。
export function bufferTaskProgress(gen, obj) {
  if (!obj || obj.type !== 'task_progress' || !obj.taskId) return false;
  let last = gen.__progressByTask;
  if (!last) {
    last = new Map();
    Object.defineProperty(gen, '__progressByTask', { value: last, enumerable: false, writable: true });
  }
  const prev = last.get(obj.taskId) || null;
  const i = prev ? gen.events.lastIndexOf(prev) : -1;
  const folded = foldProgressEvent(i >= 0 ? prev : null, obj);
  if (i >= 0) gen.events.splice(i, 1);
  gen.events.push(folded);
  last.set(obj.taskId, folded);
  return true;
}

// Codex 的命令输出一行一条（单独一个换行也占一帧），命令跑完还会再带一份完整输出；整轮 diff 每改一次文件重发一遍。
// 逐条留着，跑半小时就上万条、几 MB，手机在慢网上重连要从头播好几分钟：画面停在很久以前，插的话也看不到。
//   · command-output：同一条命令合成一条；命令完成时带的输出不比它短就整条丢掉；
//   · diff / context-usage / queue：前端只做覆盖写（queue 是「去重读队列」的信号），留最新一条。
// 只管 Codex 的缓冲：Antigravity 有同名但逐条有意义的事件。直播订阅者照收原始事件。
const CODEX_LATEST = new Set(['diff', 'context-usage', 'queue']);
export function bufferCodexEvent(gen, obj) {
  if (gen.agent !== 'codex' || !obj) return false;
  let kept = gen.__codexFold;
  if (!kept) {
    kept = new Map();
    Object.defineProperty(gen, '__codexFold', { value: kept, enumerable: false, writable: true });
  }
  const drop = (key) => {
    const i = gen.events.lastIndexOf(kept.get(key));
    if (i >= 0) gen.events.splice(i, 1);
    kept.delete(key);
  };
  if (CODEX_LATEST.has(obj.type)) {
    if (kept.has(obj.type)) drop(obj.type);
    gen.events.push(obj);
    kept.set(obj.type, obj);
    return true;
  }
  if (obj.type === 'command-output') {
    const key = 'out:' + obj.itemId;
    const prev = kept.get(key);
    if (prev) { prev.delta += obj.delta || ''; return true; }
    const own = { ...obj, delta: obj.delta || '' };   // 之后要往里接，不能动直播正在发的那个对象
    gen.events.push(own);
    kept.set(key, own);
    return true;
  }
  if (obj.type === 'tool' && obj.tool?.kind === 'command') {
    const key = 'out:' + obj.tool.id;
    const prev = kept.get(key);
    if (prev && String(obj.tool.output ?? '').length >= prev.delta.length) drop(key);
  }
  return false;
}
