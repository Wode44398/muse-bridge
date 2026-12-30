// Antigravity 侧边工作区纯逻辑层：工作空间文件路径定位换算、非 git 目录本会话变更汇总、
// 以及工具调用与权限审批的本会话活动时间线聚合。

import { t } from '../i18n.js';
import { classifyToolKind, computeDiffLines, diffStatOf, resolveAgyLocalLink, stripWorkspaceCdPrefix, toolDiffLines } from './logic.js';

function normSlashes(p = '') {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function foldForCompare(normPath = '') {
  return /^[A-Za-z]:(\/|$)/.test(normPath) ? normPath.toLowerCase() : normPath;
}

export function relativeToWorkspace(filePath = '', sessionCwd = '') {
  const nf = normSlashes(filePath);
  const nw = normSlashes(sessionCwd);
  if (!nf || !nw) return null;
  const ff = foldForCompare(nf);
  const fw = foldForCompare(nw);
  if (ff === fw) return '';
  if (ff.startsWith(fw + '/')) return nf.slice(nw.length + 1);
  return null;
}

// 把工具卡或 diff 卡里的文件路径换算为侧边「文件」面板所需的 { ws, rel, fileRel, fileName, open }
export function computeWorkspaceFileTarget(filePath = '', sessionCwd = '', { openFile = false } = {}) {
  const abs = resolveAgyLocalLink(filePath, sessionCwd) || String(filePath || '').trim();
  const nf = normSlashes(abs);
  if (!nf) return null;

  const lastSlash = nf.lastIndexOf('/');
  const dirNorm = lastSlash >= 0 ? nf.slice(0, lastSlash) : '';
  const fileName = lastSlash >= 0 ? nf.slice(lastSlash + 1) : nf;
  const sep = abs.includes('\\') ? '\\' : '/';

  const inWsRel = relativeToWorkspace(nf, sessionCwd);
  if (inWsRel !== null && sessionCwd) {
    const dirRelIdx = inWsRel.lastIndexOf('/');
    const dirRel = dirRelIdx >= 0 ? inWsRel.slice(0, dirRelIdx) : '';
    return {
      ws: sessionCwd,
      rel: dirRel,
      fileRel: inWsRel,
      fileName,
      open: openFile ? fileName : '',
      absPath: abs,
    };
  }

  const fallbackWs = dirNorm ? dirNorm.replace(/\//g, sep) : (sessionCwd || '');
  return {
    ws: fallbackWs,
    rel: '',
    fileRel: fileName,
    fileName,
    open: openFile ? fileName : '',
    absPath: abs,
  };
}

// agy 的 ui_open 打开文件 / 文件夹（服务端 modules/agy/server/routes/agy-ui-open.mjs 在 ui.cmd 里带 from）：人在 agy 页上时
// lib/agentUi.js 用它换算成 agy 右侧工作区文件卡的定位目标（openAgyDockFiles 的参数）。rel 已由服务端按那个会话的目录
// 解析好、相对 ws；'.' 表示 ws 本身。→ { ws, rel, open }（文件夹 = 定位到那个目录；文件 = 定位到所在目录并卡内预览），无从定位返回 null。
export function agyUiTargetOf({ kind, rel, ws } = {}) {
  const root = String(ws || '').trim();
  if (!root) return null;
  let r = String(rel ?? '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+|\/+$/g, '');
  if (r === '.') r = '';
  if (kind === 'folder') return { ws: root, rel: r, open: '' };
  if (!r) return null;
  const hit = computeWorkspaceFileTarget(r, root, { openFile: true });
  return hit ? { ws: hit.ws, rel: hit.rel, open: hit.open } : null;
}

export function formatActivityDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

// 聚合本会话所有轮次的工具调用与权限审批，供侧边工作区「活动」面板展示与点击跳转
export function buildActivityTimeline(messages = [], sessionCwd = '') {
  const items = [];
  const counts = { total: 0, running: 0, edit: 0, execute: 0, read: 0, permission: 0 };
  const list = Array.isArray(messages) ? messages : [];

  // 位置用消息在整条会话里的下标：分页时列表第一条不是整条会话的第一条。本机刚跑的那轮没有下标，接着上一条往后数
  let mi = -1;

  for (const msg of list) {
    mi = Number.isInteger(msg?.hi) ? msg.hi : mi + 1;
    if (!msg || msg.role !== 'assistant') continue;

    for (let bi = 0; bi < (msg.blocks || []).length; bi++) {
      const blk = msg.blocks[bi];
      if (!blk || blk.type !== 'tool') continue;
      const tool = msg.toolsById?.[blk.toolCallId] || blk.tool;
      if (!tool) continue;

      const meta = classifyToolKind(tool, { sessionCwd });
      const rawSt = String(tool.status || 'completed');
      const isFailedExit = tool.exitCode !== null && tool.exitCode !== undefined && Number(tool.exitCode) !== 0;
      let status = 'completed';
      if (rawSt === 'in_progress' || rawSt === 'pending') status = 'running';
      else if (rawSt === 'cancelled') status = 'cancelled';
      else if (rawSt === 'failed' || rawSt === 'error' || isFailedExit) status = 'failed';

      const { added, removed } = diffStatOf(tool);
      const targetId = String(tool.toolCallId || blk.toolCallId || `tool-${mi}-${bi}`);
      items.push({
        id: `act-tool-${mi}-${bi}-${targetId}`,
        entryType: 'tool',
        targetId,
        turnIndex: mi,
        category: meta.category,
        icon: meta.icon,
        verb: meta.verb,
        summary: meta.summary,
        status,
        exitCode: tool.exitCode ?? null,
        durationMs: typeof tool.durationMs === 'number' ? tool.durationMs : null,
        added,
        removed,
      });

      counts.total++;
      if (status === 'running') counts.running++;
      if (meta.category === 'edit') counts.edit++;
      else if (meta.category === 'execute') counts.execute++;
      else if (meta.category === 'read' || meta.category === 'search') counts.read++;
    }

    for (let pi = 0; pi < (msg.permissions || []).length; pi++) {
      const perm = msg.permissions[pi];
      if (!perm) continue;
      const meta = classifyToolKind({
        name: perm.toolName,
        kind: perm.kind,
        title: perm.title,
        command: perm.command,
        locations: perm.locations,
        args: perm.args,
      }, { sessionCwd });
      const status = perm.status === 'pending'
        ? 'pending'
        : (perm.status === 'cancelled' ? 'cancelled' : 'resolved');
      const reqId = String(perm.requestId || `perm-${mi}-${pi}`);
      const cleanPermCmd = stripWorkspaceCdPrefix(perm.command || '', sessionCwd);
      // 审批卡处理后已合并进对应工具卡收起，点击时间线直接跳到该工具卡
      const jumpToTool = status !== 'pending' && Boolean(perm.toolCallId);

      items.push({
        id: `act-perm-${mi}-${pi}-${reqId}`,
        entryType: jumpToTool ? 'tool' : 'permission',
        targetId: jumpToTool ? String(perm.toolCallId) : reqId,
        turnIndex: mi,
        category: 'permission',
        icon: 'shield',
        verb: t('权限审批'),
        summary: cleanPermCmd || (meta.bridge ? [meta.verb, meta.detail || meta.summary].filter(Boolean).join(' · ') : '') || perm.title || meta.summary,
        status,
        bypassSandbox: Boolean(perm.bypassSandbox),
        durationMs: null,
        added: 0,
        removed: 0,
      });

      counts.total++;
      counts.permission++;
      if (status === 'pending') counts.running++;
    }
  }

  return { items, counts };
}

/** 把没载入那一段（活动概要）与已载入消息的时间线接起来。流式期间只有后一段在变，分开算就不必每次重过整条会话。 */
export function joinTimelines(older, loaded) {
  if (!older.items.length) return loaded;
  if (!loaded.items.length) return older;
  const counts = { ...older.counts };
  for (const [k, n] of Object.entries(loaded.counts)) counts[k] = (counts[k] || 0) + n;
  return { items: [...older.items, ...loaded.items], counts };
}

// ── 会话改动 ──────────────────────────────────────────────────────────────────
// 非 git 目录没有 git diff 可看，按文件合并会话里的编辑：首次改动前的旧文对最后一次改动后的新文。

const pathKey = (absPath) => foldForCompare(normSlashes(absPath));

function changeEntry(absPath, sessionCwd, rest) {
  return {
    absPath,
    path: relativeToWorkspace(absPath, sessionCwd) || normSlashes(absPath).split('/').slice(-2).join('/') || absPath,
    ...rest,
  };
}

// 逐个给出做成了的编辑
function* editsOf(messages, sessionCwd) {
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || msg.role !== 'assistant') continue;
    for (const blk of (msg.blocks || [])) {
      if (!blk || blk.type !== 'tool') continue;
      const tool = msg.toolsById?.[blk.toolCallId] || blk.tool;
      if (!tool || tool.status === 'cancelled' || tool.status === 'failed' || tool.status === 'error') continue;

      const fallbackLoc = Array.isArray(tool.locations) && tool.locations[0]
        ? (typeof tool.locations[0] === 'string' ? tool.locations[0] : tool.locations[0].path || '')
        : '';

      for (const d of (tool.diffs || [])) {
        const rawPath = String(d?.path || fallbackLoc || '').trim();
        if (!rawPath) continue;
        const absPath = resolveAgyLocalLink(rawPath, sessionCwd) || rawPath;
        const key = pathKey(absPath);
        if (key) yield { key, absPath, d, toolCallId: tool.toolCallId || '' };
      }
    }
  }
}

function sumChanges(files) {
  const total = { add: 0, del: 0 };
  for (const f of files) { total.add += f.added; total.del += f.removed; }
  return { files, total };
}

const isPart = (d) => Boolean(d.trimmed || d.cut);

/** 只凭手里的消息汇总。旧服务端没有改动清单接口、或那边取不到时用它，只涵盖已载入的消息。 */
export function extractSessionModifiedFiles(messages = [], sessionCwd = '') {
  const byKey = new Map();
  for (const { key, absPath, d, toolCallId } of editsOf(messages, sessionCwd)) {
    let f = byKey.get(key);
    if (!f) {
      f = changeEntry(absPath, sessionCwd, { firstOldText: String(d.oldText ?? ''), lastNewText: '', editCount: 0, lastToolCallId: '', edits: [] });
      byKey.set(key, f);
    }
    f.lastNewText = String(d.newText ?? '');
    f.editCount++;
    if (toolCallId) f.lastToolCallId = toolCallId;
    f.edits.push(d);
  }
  return sumChanges([...byKey.values()].map(({ edits, ...f }) => {
    // 剥过公共行、截过内容的只是片段，首尾两个片段直接相比没有意义：逐处列出，行数相加
    if (edits.some(isPart)) return { ...f, parts: edits, ...diffStatOf({ diffs: edits }) };
    return { ...f, ...diffStatOf({ diffs: [{ oldText: f.firstOldText, newText: f.lastNewText }] }) };
  }));
}

/**
 * 服务端的改动清单（/api/agy/session-changes 的 files）加上它还没算进去的消息里的编辑。
 * 清单里 cut 的文件没有完整正文，之后的编辑只把行数加上去。
 */
export function sessionChangesView(serverFiles = [], messages = [], sessionCwd = '') {
  const byKey = new Map();
  for (const f of serverFiles) {
    byKey.set(pathKey(f.path), changeEntry(f.path, sessionCwd, {
      firstOldText: f.firstOldText, lastNewText: f.lastNewText,
      editCount: f.editCount, lastToolCallId: f.lastToolCallId,
      added: f.added, removed: f.removed, ...(f.cut ? { cut: true } : {}),
    }));
  }
  const edits = [...editsOf(messages, sessionCwd)];
  // 取清单时这一轮可能已经跑了一段：每个文件从清单记到的那次编辑之后接着算
  const seen = new Map();
  edits.forEach((e, i) => { if (e.toolCallId && byKey.get(e.key)?.lastToolCallId === e.toolCallId) seen.set(e.key, i); });
  const changed = new Set();
  edits.forEach(({ key, absPath, d, toolCallId }, i) => {
    if (i <= (seen.get(key) ?? -1)) return;
    let f = byKey.get(key);
    if (!f) {
      f = changeEntry(absPath, sessionCwd, { firstOldText: String(d.oldText ?? ''), editCount: 0, lastToolCallId: '', added: 0, removed: 0 });
      byKey.set(key, f);
    }
    f.editCount++;
    if (toolCallId) f.lastToolCallId = toolCallId;
    if (f.cut) {
      const s = diffStatOf({ diffs: [d] });
      f.added += s.added;
      f.removed += s.removed;
    } else {
      f.lastNewText = String(d.newText ?? '');
      changed.add(f);
    }
  });
  for (const f of changed) Object.assign(f, diffStatOf({ diffs: [{ oldText: f.firstOldText, newText: f.lastNewText }] }));
  return sumChanges([...byKey.values()]);
}

/** 改动清单里一个文件展开后的行。行数多时较慢，展开时才算。 */
export function changeLines(file, maxLines = 360) {
  if (!file.parts) return computeDiffLines(file.firstOldText ?? '', file.lastNewText ?? '', maxLines);
  const lines = [];
  let totalLines = 0;
  for (const d of file.parts) {
    const r = toolDiffLines(d, maxLines);
    totalLines += r.totalLines;
    lines.push(...r.lines.slice(0, Math.max(0, maxLines - lines.length)));
  }
  return { lines, totalLines, truncated: totalLines > lines.length };
}
