// 整条会话的几种窄视图：单个工具的全文、活动概要、改动清单。
// 分页之后前端手里只有最近几十条，活动面板、会话改动、「加载完整内容」要的是整条会话，由这里各给一份小的。
// 与 session-page.mjs 一样全是纯函数，不改传入的对象。

import path from 'node:path';
import { foldAgyPath, normalizeAgyPath } from './paths.mjs';
import { BODY_ARG_RE, diffStat, headOf } from './session-page.mjs';

export const TOOL_FULL_CAP = 4 * 1024 * 1024;       // 单个字段，字符
export const CHANGE_SIDE_CAP = 256 * 1024;          // 改动清单里一个文件的一侧，字符
export const CHANGES_BYTES = 8 * 1024 * 1024;       // 改动清单全部正文，按序列化后的字节算

const BRIEF = 200;
const BRIEF_ITEM = 40;
const BRIEF_LIST = 200;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function toolsOf(msg) {
  if (msg?.role !== 'assistant') return [];
  const inBlocks = (Array.isArray(msg.blocks) ? msg.blocks : []).filter((b) => b?.type === 'tool' && isObj(b.tool)).map((b) => b.tool);
  return inBlocks.length ? inBlocks : (Array.isArray(msg.tools) ? msg.tools.filter(isObj) : []);
}

// ── 单个工具 ─────────────────────────────────────────────────────────────────
/**
 * 按 toolCallId 找工具。同一个 id 可能在几条消息里出现，以下标 i 那条为准；
 * 首条纯图的会话在跑与空闲时下标差 1，所以再看左右各一条；都没有时，整条会话里只此一个才算数。
 */
export function findTool(messages, toolCallId, i = -1) {
  const id = String(toolCallId || '');
  if (!id) return null;
  const list = Array.isArray(messages) ? messages : [];
  const at = (k) => toolsOf(list[k]).find((x) => x.toolCallId === id) || null;
  if (Number.isInteger(i) && i >= 0) {
    const near = at(i) || at(i - 1) || at(i + 1);
    if (near) return near;
  }
  const all = list.flatMap((_, k) => at(k) || []);
  return all.length === 1 ? all[0] : null;
}

// 一个字段里的所有字符串共用一份额度
function capField(value, state) {
  if (typeof value === 'string') {
    const kept = headOf(value, Math.max(0, state.left));
    if (kept.length < value.length) state.cut = true;
    state.left -= kept.length;
    return kept;
  }
  if (Array.isArray(value)) return value.map((x) => capField(x, state));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, capField(x, state)]));
  return value;
}

/** 一个工具的参数、输出与改动原文。每个字段最多 TOOL_FULL_CAP，超出时 partial 为 true。 */
export function toolFull(tool) {
  let partial = false;
  const field = (v) => {
    const state = { left: TOOL_FULL_CAP, cut: false };
    const out = capField(v, state);
    partial ||= state.cut;
    return out;
  };
  const out = {
    toolCallId: tool.toolCallId,
    args: field(tool.args ?? null),
    output: field(tool.output || ''),
    diffs: field(Array.isArray(tool.diffs) ? tool.diffs : []),
    command: field(tool.command || ''),
  };
  return { tool: out, partial };
}

// ── 活动概要 ─────────────────────────────────────────────────────────────────
const brief = (s, n = BRIEF) => (s.length > n ? headOf(s, n) + '…' : s);

// 前端给步骤分类、写摘要时会读几十种参数名（web/src/lib/agy/logic.js 的 classifyToolKind），
// 逐个点名迟早漏，所以短值一律留下、长值截短；编辑工具的正文参数它不读，去掉
function briefArgs(args, depth = 0) {
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (BODY_ARG_RE.test(k)) continue;
    if (typeof v === 'string') out[k] = brief(v);
    else if (Array.isArray(v)) out[k] = v.slice(0, BRIEF_LIST).map((x) => (typeof x === 'string' ? brief(x, BRIEF_ITEM) : isObj(x) || Array.isArray(x) ? null : x));   // 个数有用：分片数就是它
    else if (isObj(v)) { if (!depth) out[k] = briefArgs(v, 1); }
    else out[k] = v;
  }
  return out;
}

const OUTLINE_FIELDS = ['toolCallId', 'name', 'kind', 'status', 'title', 'locations', 'exitCode', 'startedAt', 'completedAt', 'durationMs', 'approvalState'];

function outlineTool(tool) {
  const out = {};
  for (const k of OUTLINE_FIELDS) if (tool[k] !== undefined && tool[k] !== null) out[k] = tool[k];
  if (typeof out.title === 'string') out.title = brief(out.title);
  const cmd = String(tool.command || tool.args?.CommandLine || tool.args?.command || '');
  if (cmd) out.command = brief(cmd);
  if (isObj(tool.args)) out.args = briefArgs(tool.args);
  if (Array.isArray(tool.diffs) && tool.diffs.length) {
    const sum = { added: 0, removed: 0 };
    for (const d of tool.diffs) {
      const s = diffStat(d?.oldText, d?.newText);
      sum.added += s.added;
      sum.removed += s.removed;
    }
    out.diffStat = sum;
  }
  return out;
}

/** 活动面板用：[0, before) 里用过工具的助手消息，不含正文、输出与改动原文，每条带绝对下标 i。 */
export function outlineOf(messages, { before } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const end = Number.isInteger(before) ? Math.max(0, Math.min(before, list.length)) : list.length;
  const out = [];
  for (let i = 0; i < end; i++) {
    const tools = toolsOf(list[i]);
    if (!tools.length) continue;
    out.push({ i, role: 'assistant', status: list[i].status || 'completed', blocks: tools.map((x) => ({ type: 'tool', tool: outlineTool(x) })) });
  }
  return { messages: out, start: 0, total: list.length };
}

// ── 改动清单 ─────────────────────────────────────────────────────────────────
function absOf(raw, cwd) {
  const p = normalizeAgyPath(raw);
  const base = normalizeAgyPath(cwd);
  if (!p || !base || /^[a-zA-Z]:|^\\\\|^\//.test(p)) return p;
  return (/^[a-zA-Z]:|^\\\\/.test(base) ? path.win32 : path.posix).join(base, p);
}

/**
 * 会话改过的文件：每个文件首次改动前的内容与最后一次改动后的内容。口径同 web/src/lib/agy/workspace-logic.js 的
 * extractSessionModifiedFiles（没做成的不算；同一文件不论写法归成一条）。
 * 单侧截断或总量超限时带 cut；总量超限的不带正文，只有路径、次数与增删行数。
 */
export function changesOf(messages, { cwd = '' } = {}) {
  const byKey = new Map();
  for (const msg of Array.isArray(messages) ? messages : []) {
    for (const tool of toolsOf(msg)) {
      if (['cancelled', 'failed', 'error'].includes(tool.status)) continue;
      const loc = Array.isArray(tool.locations) ? tool.locations[0] : null;
      for (const d of Array.isArray(tool.diffs) ? tool.diffs : []) {
        const abs = absOf(String(d?.path || (typeof loc === 'string' ? loc : loc?.path) || '').trim(), cwd);
        const key = foldAgyPath(abs);
        if (!key) continue;
        const entry = byKey.get(key) || { path: abs, first: String(d.oldText ?? ''), last: '', editCount: 0, lastToolCallId: '' };
        entry.last = String(d.newText ?? '');
        entry.editCount++;
        if (tool.toolCallId) entry.lastToolCallId = tool.toolCallId;
        byKey.set(key, entry);
      }
    }
  }
  let left = CHANGES_BYTES;
  const files = [...byKey.values()].map(({ first, last, ...head }) => {
    const stat = diffStat(first, last);
    const o = headOf(first, CHANGE_SIDE_CAP);
    const n = headOf(last, CHANGE_SIDE_CAP);
    const size = Buffer.byteLength(JSON.stringify([o, n]));
    if (size > left) return { ...head, ...stat, cut: true };
    left -= size;
    return { ...head, ...stat, firstOldText: o, lastNewText: n, ...(o !== first || n !== last ? { cut: true } : {}) };
  });
  return { files, total: files.length };
}
