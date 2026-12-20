// Codex 接上协作空间的共用记忆（协作第 5 期 M4，设计见 design/全agent协作-第5期落地方案.md 第 2.3、4.1、4.5、15 节）。
// 记忆内核只经 @bridge/core/collab/memory/index.mjs；这里只做 Codex 这一侧的接线：
//   codexMemorySection(ctx, cwd)   新线程（以及进程重启后首次 resume）developerInstructions 末尾那一段：规矩（过 codexWording）+ MEMORY.md 快照（原样）
//   codexMemoryTurnNote(ctx, gen)  每轮 additionalContext 的 bridge.memory（≤600 字：目录一句 + 自这个会话上一轮以来别家改了哪几篇）
//   codexMemoryRoots(ctx, cwd)     记忆目录在工作目录之外时要并进 workspaceWrite 可写根的那一个目录（runtime/turn.mjs 合并）
//   fileChangeWrites(t, cwd)       一个改文件条目改了哪些文件 → [{ path, op }]
//   memoryWritesOf(gen)            这一轮改了哪些文件（completed 的 file_change 条目，没有就退到 fs 事件）→ [{ path, op }]
// 另在轮边界上登记三个钩子（bridge 开的轮与认领的续跑轮都走 tools/turn-hooks.mjs）：
//   开工：建目录与骨架（旁路、不拖慢开轮）；
//   改文件条目完成的那一刻（stream.mjs 调 onCodexFileChange）：即时回执 noteWrites(via:'tool')——内核当场算内容哈希，最终内容对得上
//     才记成 codex 写的、才改正署名（轮末回执只能证明「这一轮改过」，证明不了最后一版是谁写的，内核只当参考）；
//   收尾：这一轮里没即时报过的补报一次（via:'turn'，正常情况下没有）。
// 内核只收落在已钉住记忆目录里的 .md。shell 命令改的拿不到，由 bridge 的目录监听兜底。
// 协作空间外（或这一家不参与、目录没钉住）：上面几个都回空，钩子什么都不做——developerInstructions、additionalContext、
// sandboxPolicy、轮末行为与改动前逐字相同。全部绝不抛。

import { PROJECTLESS } from './projectless.mjs';
import path from 'node:path';
import {
  memoryForSync, ensureMemoryDir, dirOutside, memoryBrief, memoryTurnNote, noteWrites,
} from '@bridge/core/collab/memory/index.mjs';
import { codexWording } from './tools/wording.mjs';
import { onCodexTurnStart, onCodexTurnEnd, onCodexFileChange } from './tools/turn-hooks.mjs';

// memoryBrief 的结构：规矩 + 空行 + 这一行标题 + 快照正文（src/collab/memory/rules.mjs）。只改写规矩那部分：
// 快照是用户的记忆原文（里面的 AskUserQuestion、Read / Write / Edit 之类照原样给，agy 那边同样不改写）
const SNAPSHOT_HEAD = '\n\n【记忆索引快照（会话开始时的 MEMORY.md）】\n';

/** 开场段（随线程冻结）：不在协作空间 / 没钉住 → ''。规矩按 Codex 的工具名改写，索引快照原样。 */
export function codexMemorySection(ctx, cwd) {
  try {
    if (!ctx || !cwd) return '';
    const s = memoryBrief(ctx, { agent: 'codex', cwd });
    if (!s) return '';
    const i = s.indexOf(SNAPSHOT_HEAD);
    return i < 0 ? codexWording(s) : codexWording(s.slice(0, i)) + s.slice(i);
  } catch { return ''; }
}

/** 每轮那一句（bridge.memory）：不在协作空间 / 没钉住 → ''。新线程首轮还没有线程 id：按这一轮记一个临时的，第一次只报目录。 */
export function codexMemoryTurnNote(ctx, gen) {
  if (gen?.projectId === PROJECTLESS) return '';
  try {
    const cwd = gen?.cwd || '';
    if (!ctx || !cwd) return '';
    const sid = gen.sessionId || `new-${gen.startedAt || 0}`;
    return memoryTurnNote(ctx, { agent: 'codex', cwd, sid });
  } catch { return ''; }
}

/** 记忆目录在工作目录之外时要加进可写根的目录（就这一个）；否则 []。 */
export function codexMemoryRoots(ctx, cwd) {
  try {
    if (!ctx || !cwd) return [];
    const info = memoryForSync(ctx, cwd, 'codex');
    return info && dirOutside(info, cwd) ? [info.dir] : [];
  } catch { return []; }
}

// file_change 条目的 kind：{ type: 'add' | 'delete' | 'update', move_path? }（老写法可能直接是字符串）
const OPS = { add: 'create', delete: 'delete', update: 'modify' };
const absOf = (p, cwd) => {
  const s = typeof p === 'string' ? p : '';
  if (!s) return '';
  return path.isAbsolute(s) ? path.resolve(s) : (cwd ? path.resolve(cwd, s) : '');
};

/** 一个改文件条目 → [{ path, op }]：add → create、update → modify、delete → delete；带 move_path 的 update = 改名，报旧路径 delete 加新路径 create（和内核监听看到的一致，内核按同哈希并成 rename）。 */
export function fileChangeWrites(t, cwd) {
  const out = [];
  try {
    for (const ch of (Array.isArray(t?.changes) ? t.changes : [])) {
      const from = absOf(ch?.path, cwd);
      const kind = ch?.kind;
      const type = typeof kind === 'string' ? kind : kind?.type;
      const to = absOf(kind && typeof kind === 'object' ? (kind.move_path ?? kind.movePath) : '', cwd);
      if (type === 'update' && to && to !== from) { if (from) out.push({ path: from, op: 'delete' }); out.push({ path: to, op: 'create' }); continue; }
      if (from) out.push({ path: from, op: OPS[type] || 'modify' });
    }
  } catch {}
  return out;
}

/**
 * 这一轮改了哪些文件 → [{ path, op }]（各条目按 fileChangeWrites 拆）。来源：completed 的 file_change 条目；一条都没有时退到 { type:'fs', path }（op 不给）。
 * 轮末补报用：正常情况下这些在条目完成的那一刻已经即时报过（见下面的 onCodexFileChange）。
 */
export function memoryWritesOf(gen) {
  const out = [];
  const seen = new Set();
  const add = (p, op) => {
    if (!p) return;
    const k = `${p}\0${op || ''}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(op ? { path: p, op } : { path: p });
  };
  try {
    const cwd = gen?.cwd || '';
    const evs = Array.isArray(gen?.events) ? gen.events : [];
    let sawChange = false;
    for (const e of evs) {
      const t = e && e.type === 'tool' ? e.tool : null;
      if (!t || t.kind !== 'file_change' || t.status !== 'completed') continue;
      sawChange = true;
      for (const w of fileChangeWrites(t, cwd)) add(w.path, w.op);
    }
    if (!sawChange) for (const e of evs) if (e && e.type === 'fs') add(absOf(e.path, cwd), '');
  } catch {}
  return out;
}

// 开工：这个空间里的 Codex 线程开轮时建目录与骨架（旁路，不拖慢开轮；出错不影响这一轮）
onCodexTurnStart((ctx, gen) => {
  if (gen?.projectId === PROJECTLESS) return;
  try {
    const cwd = gen?.cwd || '';
    if (!ctx || !ctx.dataDir || !cwd) return;
    const t = setImmediate(() => {
      try {
        const info = memoryForSync(ctx, cwd, 'codex');
        if (info) ensureMemoryDir(info, ctx);
      } catch {}
    });
    t.unref?.();
  } catch {}
});

// 这一轮是谁发起的：会话间发起的轮（有 gen.family）= session，其中被认领的自动续跑轮（origin.kind 'auto'）= auto；否则 user
const originOf = (gen) => (!gen?.family ? 'user' : gen.family.origin && gen.family.origin.kind === 'auto' ? 'auto' : 'session');
const isMd = (p) => /\.md$/i.test(String(p || ''));
const foldPath = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
// 这一轮已经即时报过的路径（规整后；Windows 不分大小写）记在轮上，轮末只补报没报过的
const reportedOf = (gen) => (gen.memoryReported instanceof Set ? gen.memoryReported : (gen.memoryReported = new Set()));

// 即时回执：活的轮里一个改文件条目完成（补丁已经落盘）的那一刻，改到的 .md 交给内核（via:'tool'，内核收下时当场算这一刻的内容哈希，
// 最终内容的哈希对得上才算 codex 写的、才盖章）。stream.mjs 只对完成的条目调；被拒绝 / 失败的条目、恢复线程时的历史都不经过这里。
// 同一个条目只报一次（按条目 id）。同步、不抛
onCodexFileChange((ctx, gen, t) => {
  if (gen?.projectId === PROJECTLESS) return;
  try {
    if (!ctx || !ctx.dataDir || !gen || t?.kind !== 'file_change' || t.status !== 'completed') return;
    if (t.id) {
      const items = gen.memoryItems instanceof Set ? gen.memoryItems : (gen.memoryItems = new Set());
      if (items.has(t.id)) return;
      items.add(t.id);
    }
    // 不带事件时刻：和内核在同一个进程里，收下的那一刻就是事件的那一刻，时刻由内核按它自己的钟记
    const files = fileChangeWrites(t, gen.cwd || '').filter((f) => isMd(f.path));
    if (!files.length) return;
    const seen = reportedOf(gen);
    for (const f of files) seen.add(foldPath(f.path));
    noteWrites(ctx, { agent: 'codex', sid: gen.sessionId || null, files, via: 'tool', origin: originOf(gen) });
  } catch {}
});

// 收尾：这一轮里没即时报过的 .md 补报一次（via:'turn'，内核只当参考、不据此盖章）；正常情况下全都即时报过、这里什么都不发。
// 内核只收落在已钉住记忆目录里的
onCodexTurnEnd((ctx, gen) => {
  if (gen?.projectId === PROJECTLESS) return;
  try {
    if (!ctx || !ctx.dataDir || !gen?.sessionId) return;
    const seen = gen.memoryReported instanceof Set ? gen.memoryReported : null;
    const files = memoryWritesOf(gen).filter((f) => isMd(f.path) && !(seen && seen.has(foldPath(f.path))));
    if (!files.length) return;
    noteWrites(ctx, { agent: 'codex', sid: gen.sessionId, files, via: 'turn', at: Date.now(), origin: originOf(gen) });
  } catch {}
});
