// 共用记忆（协作第 5 期）对外的唯一入口：M1–M5 只从这里 import。设计见 design/全agent协作-第5期落地方案.md（第 15 节为准）。
//
// 前提：一切新行为只在「这个工作目录在某个协作空间里、且这个空间的记忆目录已经钉住」时发生；协作空间外：
//   memoryForSync → null、memoryBrief / memoryTurnNote → ''、memoryView → { on:false }、回执一概不收。
//
// 目录    checkMemoryDir / memoryForSync / memoryFor / ensureMemoryDir / dirOutside / onSpaceChanged / MEMORY_SOURCES
// 规矩    memoryRules / memoryBrief / EDITORS / editorLabel
// 快照    indexSnapshot
// 回执    noteWrites / noteUserWrite / noteUnknownWrite / noteSessionWorking（无头轮自己报在跑 / 收工）
// 读侧    memoryView / memoryEdits / memoryLog / memoryAudit / memorySummary / changesSince / memoryTurnNote
// 总线    MEMORY_EVENT（'collab.memory'，journal.mjs 在每批变化定下后按账号发布）
import path from 'node:path';
import { buildMemoryGraph } from '../../runtime/memory-graph.mjs';
import { collabPolicy } from '../spaces.mjs';
import * as D from './dir.mjs';
import { memoryRules, memoryBrief, EDITORS, KNOWN_EXTERNAL_EDITORS, editorLabel, SNAPSHOT_BUDGET } from './rules.mjs';
import { indexSnapshot } from './index-text.mjs';
import { isIndexName } from './stamp.mjs';
import { queryLog } from './ledger.mjs';
import * as J from './journal.mjs';
import { auditDir, auditCached, scheduleAudit, _resetAudit, _auditInflight } from './audit.mjs';
import { _resetLedgers, moveLedger } from './ledger.mjs';
import { _resetWatches } from './watch.mjs';
import { _resetSelfWrites } from './stamp.mjs';

export { memoryRules, memoryBrief, EDITORS, KNOWN_EXTERNAL_EDITORS, editorLabel, SNAPSHOT_BUDGET, indexSnapshot, isIndexName };
export const { checkMemoryDir, dirOutside, MEMORY_SOURCES, INDEX_SKELETON } = D;

// agent 给了：这一家不参与这个空间（空间的 agents 名单里没有它）就当空间外
const joins = (ctx, cwd, agent) => { if (!agent) return true; try { return collabPolicy(ctx, cwd, agent).on === true; } catch { return false; } };
export const { noteWrites, noteUserWrite, noteUnknownWrite, noteSessionWorking, MEMORY_EVENT } = J;

// 体检缓存按账号分开（结果里有这个账号的 Claude 目录路径）
const scopeOf = (ctx) => String((ctx && (ctx.dataDir || ctx.key)) || '');

// 体检的 opts：台账清单、Claude 自己显式设置的目录（只在来源不是默认时比）、旧插件开没开
function auditOpts(ctx, dir, spacePath) {
  return async () => {
    const led = J.ledgerForDir(ctx, dir);
    let claudeDir = '';
    try {
      const r = D.claudeMemoryOf(ctx, spacePath);
      if (r && r.dir && r.source && r.source !== 'default') claudeDir = r.dir;
    } catch {}
    let legacyPlugin = false;
    try {
      const { kernel, pluginOn } = await import('../../plugins/state.mjs');
      legacyPlugin = !!kernel.started && pluginOn('claude-collab');
    } catch {}
    return { ledgerFiles: led ? led.files : null, claudeDir, legacyPlugin };
  };
}

// 变化定下 → 10 秒后体检一次
function installAuditHook() {
  J._setJournalDeps({
    onSettled: (ctx, dir) => {
      try {
        const sp = J.pinnedDirs(ctx).find((p) => path.resolve(p.dir) === path.resolve(dir));
        scheduleAudit(dir, auditOpts(ctx, dir, sp ? sp.spacePath : dir), undefined, scopeOf(ctx));
      } catch {}
    },
  });
}
installAuditHook();

/**
 * 热路径（开轮时）：这个工作目录用哪个记忆目录。→ MemInfo { space: { path, since }, dir, source } | null。
 * agent（可省）：给了就同时要求这一家参与这个空间。只看空间条目；监听在旁路开起来（不拖住进程退出），没钉住的在旁路补算（这一轮回 null）。绝不抛。
 */
export function memoryForSync(ctx, cwd, agent = '') {
  if (!joins(ctx, cwd, agent)) return null;
  const info = D.memoryForSync(ctx, cwd);
  if (info) D.soon(() => J.touchDir(ctx, info.dir, info.space.path));
  return info;
}

/**
 * 非热路径：没钉住就当场判定（同步读几个设置文件与目录）。→ MemInfo + { exists, inGit } | null。
 * opts.agent 同 memoryForSync。
 */
export async function memoryFor(ctx, cwd, { agent = '' } = {}) {
  if (!joins(ctx, cwd, agent)) return null;
  return D.memoryFor(ctx, cwd);
}

/**
 * 建目录与骨架 MEMORY.md（这个空间里第一次有轮开工时，任何一家调）。→ { created }。之后开始监听。绝不抛。ctx 可省（省了不开监听）。
 * 成员身份先复核真实落点（出了边界就不建）；建出来的骨架直接写进清单（不记到在跑的会话头上）。
 */
export function ensureMemoryDir(info, ctx = null) {
  if (ctx && !D.verifyMemoryDir(ctx, info)) return { created: false };
  const r = D.ensureMemoryDir(info);
  if (ctx && info && info.dir) {
    if (r.created) J.adoptFile(ctx, info.dir, info.space?.path || info.dir, 'MEMORY.md');
    D.soon(() => J.touchDir(ctx, info.dir, info.space?.path || info.dir));
  }
  return r;
}

/**
 * service.setCollabSpace 改完空间之后调（r = setSpace 的返回）：还没钉住的当场判定并写回（同步），监听在旁路与登记对齐。绝不抛。
 */
export function onSpaceChanged(ctx, r) {
  try {
    const sp = r && r.space;
    if (sp && !sp.memorySource) D.pinSpaceMemory(ctx, sp, { quiet: true });   // 同步：读几个设置文件与目录，不起子进程；collab.space 由 service 发过了
    D.soon(() => J.syncWatches(ctx));
  } catch {}
}

/** 协作空间的目录从 from 挪到 to 之后，钉住的记忆目录该指到哪（见 dir.mjs movedMemoryDir）。 */
export const movedMemoryDir = (ctx, memoryDir, from, to) => D.movedMemoryDir(ctx, memoryDir, from, to);

/**
 * 记忆目录跟着挪了（collab/move.mjs 改完空间登记之后调）：dirs = [{ from, to }]（旧 / 新记忆目录）。
 * 先撤旧目录的监听状态、再把台账挪过去，监听在旁路按新登记对齐。返回挪了台账的条数。绝不抛。
 */
export function onMemoryDirsMoved(ctx, dirs) {
  let n = 0;
  try {
    for (const d of Array.isArray(dirs) ? dirs : []) {
      if (!d || !d.from || !d.to || path.resolve(d.from) === path.resolve(d.to)) continue;
      J.forgetDir(ctx, d.from);
      if (moveLedger(ctx, d.from, d.to)) n++;
    }
    D.soon(() => J.syncWatches(ctx));
  } catch {}
  return n;
}

/** 某个记忆目录每一篇的最后一次归属：{ [rel]: { by, at, session, sure, via, claimed } }（台账清单；没有 → {}）。 */
export function memoryEdits(ctx, dir) {
  const led = J.ledgerForDir(ctx, dir);
  const out = {};
  if (!led) return out;
  for (const [rel, m] of Object.entries(led.files)) {
    out[rel] = { by: m.by ?? null, at: m.at || 0, session: m.session || null, sure: !!m.sure, via: m.via || '', claimed: m.claimed || '' };
  }
  return out;
}

function latestOf(led) {
  if (!led || !led.log.length) return null;
  const e = led.log[led.log.length - 1];
  return { file: e.file, op: e.op, by: e.by ?? null, at: e.at, sure: !!e.sure };
}

// 接口（视图 / 台账 / 体检）：成员不用 10 秒缓存，当场复核一次记忆目录的真实落点（热路径照旧用缓存）；管理员恒过
const freshOk = (ctx, info) => !ctx || !ctx.sandbox || D.verifyMemoryDir(ctx, info, { fresh: true });

const auditBrief = (a) => (a ? { at: a.at, errors: a.errors, warnings: a.warnings } : null);

/**
 * 记忆卡 / 路由用的整份视图（ws = 任一家会话的工作目录）。
 * → { on:false, reason: 'none' | 'pending' | 'conflict' | 'boundary', space? }（boundary：成员的记忆目录真实落点出了他的边界）
 *   | { on:true, space:{path,since}, dir, source, exists, inGit, graph, latest, audit, rev }
 * graph = runtime/memory-graph.mjs 的 buildMemoryGraph(dir) 原样，graph.files[rel] 多一个 edit（同 memoryEdits）；目录不存在时 null。
 * audit 只给条数（{ at, errors, warnings }），还没跑过就旁路跑一次、这次回 null。
 */
export async function memoryView(ctx, ws) {
  const st = D.memoryStateOf(ctx, ws);
  if (st.reason === 'none') return { on: false, reason: 'none' };
  if (st.reason === 'conflict' || st.reason === 'boundary') return { on: false, reason: st.reason, space: { path: st.space.path } };
  const info = await D.memoryFor(ctx, ws);
  if (!info) return { on: false, reason: 'pending', space: { path: st.space.path } };
  if (!freshOk(ctx, info)) return { on: false, reason: 'boundary', space: { path: info.space.path } };
  J.touchDir(ctx, info.dir, info.space.path);
  let graph = null;
  if (info.exists) {
    try { graph = await buildMemoryGraph(info.dir); } catch { graph = null; }
    if (graph && graph.files) {
      const edits = memoryEdits(ctx, info.dir);
      for (const [rel, meta] of Object.entries(graph.files)) if (edits[rel]) meta.edit = edits[rel];
    }
  }
  const led = J.ledgerForDir(ctx, info.dir);
  let audit = auditCached(info.dir, scopeOf(ctx));
  if (!audit && info.exists) auditDir(info.dir, auditOpts(ctx, info.dir, info.space.path), { scope: scopeOf(ctx) }).catch(() => {});
  return {
    on: true, space: info.space, dir: info.dir, source: info.source, exists: info.exists, inGit: info.inGit,
    graph, latest: latestOf(led), audit: auditBrief(audit), rev: led ? led.seq : 0,
  };
}

/**
 * 台账查询。→ { on:false, reason } | { on:true, dir, entries: [Entry]（新的在前）, more }。
 * opts：file（只看这一篇，rel）、limit（1–500，默认 50）、before（只看 seq 小于它的）。
 */
export async function memoryLog(ctx, ws, { file = '', limit = 50, before = 0 } = {}) {
  const info = await D.memoryFor(ctx, ws);
  if (!info) return { on: false, reason: D.memoryStateOf(ctx, ws).reason };
  if (!freshOk(ctx, info)) return { on: false, reason: 'boundary' };
  const led = J.ledgerForDir(ctx, info.dir);
  if (!led) return { on: true, dir: info.dir, entries: [], more: false };
  return { on: true, dir: info.dir, ...queryLog(led, { file: String(file || ''), limit, before: Number(before) || 0 }) };
}

/** 体检。→ { on:false, reason } | { on:true, ...AuditResult }。缓存 60 秒，fresh 强制重跑。 */
export async function memoryAudit(ctx, ws, { fresh = false } = {}) {
  const info = await D.memoryFor(ctx, ws);
  if (!info) return { on: false, reason: D.memoryStateOf(ctx, ws).reason };
  if (!freshOk(ctx, info)) return { on: false, reason: 'boundary' };
  const r = await auditDir(info.dir, auditOpts(ctx, info.dir, info.space.path), { fresh, scope: scopeOf(ctx) });
  return { on: true, ...r };
}

/** 总览用的一行（同步、不跑体检）：空间条目 → { dir, source, latest, errors } | null（没钉住 / 冲突）。 */
export function memorySummary(ctx, space) {
  try {
    if (!space || !space.memoryDir || !space.memorySource || space.memorySource === 'conflict') return null;
    const led = J.ledgerForDir(ctx, space.memoryDir);
    const a = auditCached(space.memoryDir, scopeOf(ctx));
    return { dir: space.memoryDir, source: space.memorySource, latest: latestOf(led), errors: a ? a.errors : null };
  } catch { return null; }
}

/**
 * 「自 afterSeq 以来别人改了哪几篇」。excludeRef = '<agent>:<会话 id>'（那个会话自己的不算）。
 * → { seq（台账当前序号，下次传回来）, changes: [{ seq, file, op, by, session, at, sure, from? }]（旧的在前，最多 limit 条） } | null（协作空间外）
 */
export function changesSince(ctx, cwd, { afterSeq = 0, excludeRef = '', limit = 5 } = {}) {
  const info = D.memoryForSync(ctx, cwd);
  if (!info) return null;
  return J.changesAfter(ctx, info.dir, { afterSeq, excludeRef, limit });
}

const NOTE_MAX = 600;
const lastSeen = new Map();   // 数据目录|agent:sid → 上一轮看到的台账序号
const OP_TEXT = { create: '新建', modify: '改', delete: '删了', rename: '重命名' };

/**
 * 每轮附加的一句（Codex 的 additionalContext「bridge.memory」用，≤600 字）：记忆目录在哪 + 自这个会话上一轮以来别家改了哪几篇。
 * 不在协作空间 / 这一家不参与 / 没钉住：''。第一次调只报目录（并记下当前序号）。绝不抛。
 */
export function memoryTurnNote(ctx, { agent = 'codex', cwd = '', sid = '' } = {}) {
  try {
    const pol = collabPolicy(ctx, cwd, agent);
    if (!pol || !pol.on) return '';
    const info = D.memoryForSync(ctx, cwd);
    if (!info) return '';
    const head = `共用记忆在 ${info.dir}（规矩见开场说明；没有的话先读 MEMORY.md 顶部）。`;
    const ref = sid ? `${agent}:${sid}` : '';
    const k = `${ctx.dataDir || ''}|${ref || agent}`;
    const prev = lastSeen.get(k);
    const { seq, changes } = J.changesAfter(ctx, info.dir, { afterSeq: prev ?? Number.MAX_SAFE_INTEGER, excludeRef: ref, limit: 5 });
    lastSeen.set(k, seq);
    if (lastSeen.size > 2000) lastSeen.delete(lastSeen.keys().next().value);
    if (prev === undefined || !changes.length) return head;
    const list = changes.map((c) => `${c.file}（${c.by ? editorLabel(c.by) : '外部'}${OP_TEXT[c.op] || '改'}）`).join('、');
    const s = `${head}自你上一轮以来：${list}；用到之前先重读。`;
    return s.length > NOTE_MAX ? s.slice(0, NOTE_MAX - 1) + '…' : s;
  } catch { return ''; }
}

/** 测试用：换依赖（journal 的 now / liveRuns / sessionState / sessionCwd / stamp / watch；dir 的 claudeResolve）。 */
export function _setMemoryDeps({ claudeResolve, ...journal } = {}) {
  if (claudeResolve !== undefined) D._setClaudeResolver(claudeResolve);
  if (Object.keys(journal).length) J._setJournalDeps(journal);
}

/**
 * 测试用：等记忆内核此刻在途的异步活（对账、重扫、定下、体检）都跑完再返回。在途的活里有 await 之后继续跑的段落，
 * 重置之后它们会发现自己已作废、什么都不写就退出——等到这一步，再删临时目录就不会撞上「目录被删时还有异步读盘在途」。
 */
export async function _settleMemory() {
  for (let i = 0; i < 50; i++) {
    const ps = [...J._journalInflight(), ..._auditInflight()];
    if (!ps.length) return;
    await Promise.allSettled(ps);
  }
}

/**
 * 测试用：清掉全部内存状态、停掉监听与定时器（不删文件）。之前排下、还没跑的旁路任务一律作废（dir.mjs 的 soon 按代号判）；
 * 监听保持关着——测试要监听就显式 _setMemoryDeps({ watch: true })。返回 _settleMemory()：await 它再删临时目录。
 */
export function _resetMemory() {
  J._resetJournal();
  installAuditHook();
  D._resetDir();
  _resetLedgers();
  _resetWatches();
  _resetSelfWrites();
  _resetAudit();
  lastSeen.clear();
  return _settleMemory();
}
export { _tickJournal } from './journal.mjs';
export { flushLedgersNow } from './ledger.mjs';
