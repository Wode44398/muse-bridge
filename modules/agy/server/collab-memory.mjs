// Antigravity 接共用记忆（协作第 5 期 M3，设计见 design/全agent协作-第5期落地方案.md 第 2.2、4.1、4.5、15 节）。
//
// 一切新行为只在「这个会话的工作目录在某个协作空间里、agy 参与这个空间、记忆目录已经钉住」时发生；
// 其余情况下这里的函数一律回「什么都不加」，挂载说明、工具指纹、附加目录、轮末行为与改动前逐字相同。
//
//   agyMemoryMount(ctx, cwd, dirs)  挂载 / 开轮时（mcp/config.mjs buildAgySessionTooling 调）：
//       → { brief, dirs }。brief = 规矩 + MEMORY.md 快照（memoryBrief，M0 已按 6000 字封顶）；
//         dirs = 记忆目录在工作目录之外时把它并进附加目录（新数组），否则原样返回传进来的那个数组。
//       顺带 ensureMemoryDir：目录不存在就建、写骨架，并在旁路开监听（同步的几次 fs 调用，出错吞掉）。
//       不进工具指纹：每改一次记忆就要重启 agy 常驻进程不划算；agy 的说明只在挂载时生效，规矩里写明「写之前先重读」。
//       不过 agyWording：规矩里没有 Claude 的工具名，快照是用户的记忆原文，不能被改写。
//   noteAgyToolWrite(ctx, gen, path)  即时回执（via:'tool'）：活的轮里一个编辑类工具调用完成、产生 { type:'fs', path } 的那一刻
//       （agents/agy.mjs runAgyChat 的 onEvent 调）交给内核 noteWrites，内核当场算这一刻的内容哈希——最终内容的哈希等于它才算 agy 写的
//       （「确定」只来自这种回执，能盖章改正署名）。fs 帧只在工具调用 completed 时出（events.mjs convertSessionUpdate），这时文件已在盘上。
//       只认活的事件：onEvent 只收这一轮在跑时 ACP 推来的更新（挂载 / 看历史时 session/load 重放的更新走 loadCollectors，那时这一轮还没登记，
//       到不了 onEvent）；轮结束后才到的更新不管。报过的路径记在 gen.memToolReported（Windows 上不分大小写）。
//   noteAgyTurnWrites(ctx, gen, { at })  轮末（onAgyTurnEnd / onAgyPassiveEnd）：只补报这一轮 fs 事件里没即时报过的路径（via:'turn'，
//       内核当参考、不确定、不盖章），正常情况下没有。后台监视挂的被动轮从磁盘文字记录补出来的工具事件不带 fs，不即时报，
//       它们的改动靠目录监听兜底。子代理会话的更新被 ACP 客户端丢掉、轮结束后才到的更新、run_command 改的也都由目录监听兜底。
//
// 钩子在本文件导入时登记（index.mjs 导入它）。钩子与挂载里的调用都包 try/catch，绝不影响这一轮。

import { memoryForSync, ensureMemoryDir, dirOutside, memoryBrief, noteWrites } from '@bridge/core/collab/memory/index.mjs';
import { onAgyTurnEnd, onAgyPassiveEnd } from './turn-hooks.mjs';

const MAX_FILES = 200;

/** 这个工作目录用哪个记忆目录（agy 参与、已钉住）；不在协作空间 / 没定下 → null。绝不抛。 */
export function agyMemoryInfo(ctx, cwd) {
  if (!ctx || !cwd) return null;
  try { return memoryForSync(ctx, cwd, 'agy') || null; } catch { return null; }
}

/**
 * 真开一轮时（agents/agy.mjs runAgyChat 挂载之前、subagent-monitor.mjs 建被动轮时）：这个空间第一次有轮开工 → 建记忆目录与骨架、开监听。
 * 只挂载 / 只看历史不调（审查：打开或回看一个会话不该在用户的文件夹里建 memory/）。空间外什么都不做。绝不抛。
 */
export function agyMemoryTurnStart(ctx, cwd) {
  try {
    const info = agyMemoryInfo(ctx, cwd);
    if (info) ensureMemoryDir(info, ctx);
  } catch {}
}

/**
 * 挂载时（开轮、改配置时的挂载、查看历史的回落都会调）：记忆说明与附加目录。只读，不建目录（目录还不存在时快照说「还没有索引」）。
 * dirs = 调用方原来的附加目录（不改它）。→ { brief: string, dirs: 数组 }；空间外 brief 为 ''、dirs 就是传进来的那个数组本身。
 */
export function agyMemoryMount(ctx, cwd, dirs = []) {
  const same = { brief: '', dirs };
  const info = agyMemoryInfo(ctx, cwd);
  if (!info) return same;
  let brief = '';
  try { brief = memoryBrief(ctx, { agent: 'agy', cwd }) || ''; } catch { brief = ''; }
  let out = dirs;
  try {
    const list = Array.isArray(dirs) ? dirs : [];
    if (dirOutside(info, cwd) && !list.some((d) => sameDir(d, info.dir))) out = [...list, info.dir];
  } catch { out = dirs; }
  return { brief, dirs: out };
}

const fold = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
const sameDir = (a, b) => (process.platform === 'win32' ? fold(a) === fold(b) : String(a || '').replace(/\/+$/, '') === String(b || '').replace(/\/+$/, ''));

// 这一轮是谁发起的：内核发起的（开会话 / 收件箱 / 发消息）= 'session'；没有 gen.family = 用户自己的轮 = 'user'；
// 后台自动续跑（origin.kind === 'auto'）= 'auto'（台账的 origin 认这三种）。后台监视挂的被动轮（subagent-monitor.mjs createPassiveGen）
// 没有 family、只有 backgroundWake:true，同样是自动续跑（runAgyChat 的后台兜底唤醒两样都有：family = auto）
function originOf(gen) {
  const fam = gen && gen.family;
  if (!fam) return gen && gen.backgroundWake ? 'auto' : 'user';
  const k = fam.origin && fam.origin.kind;
  return k === 'auto' ? 'auto' : 'session';
}

// 路径比较用的键：Windows 上不分大小写、斜杠统一
const pathKey = (p) => (process.platform === 'win32' ? String(p || '').replace(/\//g, '\\').toLowerCase() : String(p || ''));

/**
 * 即时回执：活的轮里编辑类工具调用完成、产生 fs 帧的那一刻调。同步、不抛。→ noteWrites 收下的条数。
 * 没有会话 id 的不报（新会话拿到 id 之前；轮末会补）。
 * 不带事件时刻：和内核在同一个进程里，收下的那一刻就是事件的那一刻，时刻由内核按它自己的钟记（另带一个时刻反而会和内核的钟对不上）。
 */
export function noteAgyToolWrite(ctx, gen, p) {
  try {
    if (!ctx || !gen || !gen.sessionId || typeof p !== 'string' || !p) return 0;
    (gen.memToolReported ||= new Set()).add(pathKey(p));
    const origin = originOf(gen);
    return noteWrites(ctx, { agent: 'agy', sid: String(gen.sessionId), files: [{ path: p }], via: 'tool', ...(origin ? { origin } : {}) }) || 0;
  } catch { return 0; }
}

/** 这一轮 gen.events 里改过的文件（{ type:'fs', path }，去重，最多 MAX_FILES 个）。 */
export function fsPathsOf(gen) {
  const evs = Array.isArray(gen?.events) ? gen.events : [];
  const seen = new Set();
  const out = [];
  for (const e of evs) {
    if (!e || e.type !== 'fs' || typeof e.path !== 'string' || !e.path) continue;
    if (seen.has(e.path)) continue;
    seen.add(e.path);
    out.push(e.path);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

/** 轮末写入回执：只补报没即时报过的路径。→ noteWrites 收下的条数（没有要补的 / 出错 → 0）。绝不抛。 */
export function noteAgyTurnWrites(ctx, gen, { at = Date.now() } = {}) {
  try {
    if (!ctx || !gen || !gen.sessionId) return 0;
    const done = gen.memToolReported instanceof Set ? gen.memToolReported : null;
    const files = fsPathsOf(gen).filter((p) => !done || !done.has(pathKey(p)));
    if (!files.length) return 0;
    const origin = originOf(gen);
    return noteWrites(ctx, { agent: 'agy', sid: String(gen.sessionId), files, via: 'turn', at, ...(origin ? { origin } : {}) }) || 0;
  } catch { return 0; }
}

onAgyTurnEnd((ctx, gen) => { noteAgyTurnWrites(ctx, gen, { at: Date.now() }); });
onAgyPassiveEnd((ctx, gen) => { noteAgyTurnWrites(ctx, gen, { at: Date.now() }); });
