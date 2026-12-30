// 会话详情的出网形状：把内存里的消息数组整理成发给浏览器的样子（去重复字段、单个字段封顶、按条数与字节取一页）。
//
// 内存结构里同一段工具输出会出现两三遍（tools 与 blocks 各一份、content 又带着 output / diffs 的原文），原样序列化时
// 大会话的响应能到几百 MB。瘦身只放在这一层：服务端内部的读者（引用会话、协作读取、模型工具）仍拿完整内容。
// 全部是纯函数，不改传入的对象——它们和 ACP 历史缓存、磁盘快读缓存共享引用，改了会污染缓存。

import { createHash } from 'node:crypto';

export const PAGE_DEFAULT = 80;
export const PAGE_MAX = 200;
export const PAGE_BYTES = 8 * 1024 * 1024;   // 一页的 JSON 上限，按字符数近似
export const TOOL_TEXT_CAP = 32 * 1024;      // 单段工具输出 / 单侧 diff / 单个参数字符串

const OUTPUT_HEAD = 24 * 1024;
const OUTPUT_TAIL = 8 * 1024;
const DUP_ARG_KEEP = 200;
const DIFF_CONTEXT = 3;
const LCS_LIMIT = 90_000;      // 与前端 diff.js 同一个上限，数出来的增删才对得上
const ALIGN_MAX = 20;
const ARG_DEPTH = 3;

// 与 web/src/lib/agy/logic.js 的 bridgeToolOf、widget.js 的判断同一口径，改那边要一起改
const BRIDGE_NAME_RE = /^(?:Run )?mcp_bridge_(?:[0-9a-f]{8}_)?([a-z0-9_]+)$/i;
const WIDGET_RE = /(?:^|_)show_widget$/i;
// 前端靠这些参数给步骤分类、画媒体卡和派出卡，截断了就认不出来
const KEEP_ARG_RE = /^(?:CommandLine|command|toolSummary|title|job|action|name|(?:\w*Path)|path|TargetFile|file_path)$/;
// 编辑工具的正文参数：同样的文字已经在 diffs 里
export const BODY_ARG_RE = /^(?:Target|Replacement|TargetContent|ReplacementContent|CodeContent)$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sizeOf = (v) => { try { return (JSON.stringify(v) || '').length; } catch { return 0; } };

// 切点落在代理对中间时退一格，免得切出半个字符
export function headOf(s, n) {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
function tailOf(s, n) {
  const at = s.length - n;
  const c = s.charCodeAt(at);
  return s.slice(c >= 0xdc00 && c <= 0xdfff ? at + 1 : at);
}

// 省略处只放与语言无关的记号；「省略了多少」由前端按 clipped 画（web/src/lib/agy/logic.js 的 clippedOutput 认同一个记号）
function capOutput(s) {
  const head = headOf(s, OUTPUT_HEAD);
  return { text: `${head}\n\n…\n\n${tailOf(s, OUTPUT_TAIL)}`, at: head.length };
}

// ── diff ─────────────────────────────────────────────────────────────────────
// 分行口径同前端 diff.js：空串 = 0 行，两边都以换行结尾时不算最后那个空行
function splitPair(oldText, newText) {
  const a = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');
  if (a.length && b.length && a[a.length - 1] === '' && b[b.length - 1] === '') { a.pop(); b.pop(); }
  return [a, b];
}

function commonLines(a, b) {
  let len = new Int32Array(b.length + 1);
  for (let i = a.length - 1; i >= 0; i--) {
    const next = new Int32Array(b.length + 1);
    for (let j = b.length - 1; j >= 0; j--) next[j] = a[i] === b[j] ? len[j + 1] + 1 : Math.max(len[j], next[j + 1]);
    len = next;
  }
  return len[0];
}

// 改动落在哪几行：a / b 是两侧的行，pre / suf 是首尾相同的行数
function changeSpan(oldText, newText) {
  const [a, b] = splitPair(oldText, newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  return { a, b, pre, suf };
}

function countChange({ a, b, pre, suf }) {
  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  const same = ma.length && mb.length && ma.length * mb.length <= LCS_LIMIT ? commonLines(ma, mb) : 0;
  return { added: mb.length - same, removed: ma.length - same };
}

/** 两段文字之间增删了几行，口径同前端 computeDiffLines。 */
export function diffStat(oldText, newText) {
  return countChange(changeSpan(String(oldText ?? ''), String(newText ?? '')));
}

function capLines(s) {
  if (s.length <= TOOL_TEXT_CAP) return s;
  const head = headOf(s, TOOL_TEXT_CAP);
  const nl = head.lastIndexOf('\n');
  return nl > 0 ? head.slice(0, nl + 1) : head;
}

function wireDiff(diff, paged) {
  if (!isObj(diff)) return diff;
  const oldText = String(diff.oldText ?? '');
  const newText = String(diff.newText ?? '');
  const over = oldText.length > TOOL_TEXT_CAP || newText.length > TOOL_TEXT_CAP;
  // 不分页的请求可能来自旧前端：它的审阅面板拿首版旧文对末版新文，小 diff 剥了公共行会让增删数变样
  if (!paged && !over) return diff;

  const span = changeSpan(oldText, newText);
  const { a, b, pre, suf } = span;
  const start = Math.max(0, pre - DIFF_CONTEXT);
  const drop = Math.max(0, suf - DIFF_CONTEXT);
  const trimmed = start > 0 || drop > 0;
  if (!trimmed && !over) return diff;

  let o = oldText;
  let n = newText;
  if (trimmed) {
    const oa = a.slice(start, a.length - drop);
    const na = b.slice(start, b.length - drop);
    const end = oa.length && na.length ? '\n' : '';
    o = oa.join('\n') + end;
    n = na.join('\n') + end;
  }
  const co = capLines(o);
  const cn = capLines(n);
  const cut = co !== o || cn !== n;
  if (!trimmed && !cut) return diff;

  return {
    ...diff,
    oldText: co,
    newText: cn,
    oldStart: start + 1,
    newStart: start + 1,
    ...countChange(span),
    oldLines: a.length,
    newLines: b.length,
    ...(trimmed ? { trimmed: true } : {}),
    ...(cut ? { cut: true } : {}),
  };
}

// ── 工具 ─────────────────────────────────────────────────────────────────────
// 开出来的会话是谁，前端只能从这几个工具的返回里读
function keepsOutput(tool) {
  const m = BRIDGE_NAME_RE.exec(String(tool.name || tool.title || '').trim());
  if (!m) return false;
  const id = m[1].toLowerCase();
  if (id === 'start_session' || id === 'configure_session') return true;
  return id === 'sessions' && /^(?:start|configure)$/i.test(String(tool.args?.action || '').trim());
}

function wireArgs(args, diffs, paged) {
  const sides = [];
  for (const d of diffs) if (isObj(d)) sides.push(String(d.oldText ?? ''), String(d.newText ?? ''));
  let cut = false;
  const walk = (v, key, depth) => {
    if (typeof v === 'string') {
      if (KEEP_ARG_RE.test(key)) return v;
      if (v.length > DUP_ARG_KEEP && BODY_ARG_RE.test(key) && sides.some((s) => s.includes(v))) return headOf(v, DUP_ARG_KEEP) + '…';
      if (!paged || v.length <= TOOL_TEXT_CAP) return v;
      cut = true;
      return headOf(v, TOOL_TEXT_CAP) + '…';
    }
    if (!v || typeof v !== 'object' || depth >= ARG_DEPTH) return v;
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((x) => { const y = walk(x, key, depth + 1); if (y !== x) changed = true; return y; });
      return changed ? out : v;
    }
    let out = null;
    for (const [k, x] of Object.entries(v)) {
      const y = walk(x, k, depth + 1);
      if (y !== x) { out ||= { ...v }; out[k] = y; }
    }
    return out || v;
  };
  return { args: walk(args, '', 0), cut };
}

/**
 * 一个工具调用的出网形状。paged = 这次请求带了 limit。
 * 不分页的请求可能来自旧前端，它没有取回全文的入口：输出与参数只去重复，不截断。
 * 内容真的少了才带 clipped：{ output: 原字符数, at: 输出从第几个字符起省略, args: true, diffs: true }，各项有才出现。
 */
export function wireTool(tool, { paged = false } = {}) {
  if (!isObj(tool)) return tool;
  const { content: _content, ...out } = tool;
  const clipped = {};
  const diffs = Array.isArray(tool.diffs) ? tool.diffs : [];
  if (diffs.length) {
    out.diffs = diffs.map((d) => wireDiff(d, paged));
    if (out.diffs.some((d) => d?.cut)) clipped.diffs = true;
  }
  if (paged && typeof tool.output === 'string' && tool.output.length > TOOL_TEXT_CAP && !keepsOutput(tool)) {
    const { text, at } = capOutput(tool.output);
    out.output = text;
    clipped.output = tool.output.length;
    clipped.at = at;
  }
  if (isObj(tool.args) && !WIDGET_RE.test(String(tool.name || ''))) {
    const r = wireArgs(tool.args, diffs, paged);
    out.args = r.args;
    if (r.cut) clipped.args = true;
  }
  if (Object.keys(clipped).length) out.clipped = clipped;
  return out;
}

// ── 消息 ─────────────────────────────────────────────────────────────────────
export function wireMessage(msg, { paged = false } = {}) {
  if (!isObj(msg)) return msg;
  const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
  const out = { ...msg };
  if (msg.role === 'user') {
    // 图片正文只留 images 里那一份
    if (Array.isArray(msg.images) && msg.images.length && blocks.some((b) => b?.type === 'image' && b.data)) {
      out.blocks = blocks.map((b) => {
        if (b?.type !== 'image' || !b.data) return b;
        const { data: _data, ...rest } = b;
        return rest;
      });
    }
    return out;
  }
  if (blocks.some((b) => b?.type === 'tool' && b.tool)) {
    out.blocks = blocks.map((b) => (b?.type === 'tool' && b.tool ? { ...b, tool: wireTool(b.tool, { paged }) } : b));
    delete out.tools;
  } else if (Array.isArray(msg.tools)) {
    out.tools = msg.tools.map((x) => wireTool(x, { paged }));
  }
  return out;
}

/** 一条消息的身份：翻页时核对「从哪条往前」还是不是同一条。拿内存里的原消息算，出网形状怎么变都不影响它。 */
export function messageKey(msg) {
  if (!isObj(msg)) return '';
  const text = String(msg.text || '');
  const h = createHash('sha1').update(text);
  if (msg.role === 'user') h.update(`\0${Array.isArray(msg.images) ? msg.images.length : 0}`);
  else h.update(`\0${String(msg.thinking || '').length}\0${(msg.tools || []).map((x) => x?.toolCallId || '').join(',')}`);
  return `${msg.role === 'user' ? 'u' : 'a'}:${text.length}:${h.digest('hex').slice(0, 12)}`;
}

// 单条就超过一页：从最早的工具开始清掉输出与 diff。参数不动——图表的 HTML、派活的标题都在那里
function shrinkMessage(wire, size) {
  const list = Array.isArray(wire.tools) ? wire.tools : wire.blocks;
  if (!Array.isArray(list)) return { wire, size };
  const inBlocks = list === wire.blocks;
  const next = [...list];
  let left = size;
  for (let i = 0; i < next.length && left > PAGE_BYTES; i++) {
    const tool = inBlocks ? (next[i]?.type === 'tool' ? next[i].tool : null) : next[i];
    if (!isObj(tool)) continue;
    const slim = { ...tool, clipped: { ...tool.clipped } };
    if (tool.output && !keepsOutput(tool)) { slim.output = ''; slim.clipped.output ??= tool.output.length; }
    if (tool.diffs?.length) {
      // 正文清掉，路径与增删行数留下：步骤摘要、改动角标和活动记录靠它们
      slim.diffs = tool.diffs.map((d) => ({ path: d?.path, oldText: '', newText: '', ...(Number.isFinite(d?.added) ? { added: d.added, removed: d.removed } : diffStat(d?.oldText, d?.newText)), cut: true }));
      slim.clipped.diffs = true;
    }
    if (!Object.keys(slim.clipped).length) continue;
    left -= sizeOf(tool) - sizeOf(slim);
    next[i] = inBlocks ? { ...next[i], tool: slim } : slim;
  }
  return { wire: { ...wire, [inBlocks ? 'blocks' : 'tools']: next }, size: left };
}

export function clampLimit(limit) {
  const n = Number(limit);
  return Number.isInteger(n) && n > 0 ? Math.min(n, PAGE_MAX) : 0;
}

/**
 * 取 [start, before) 这一页，消息已是出网形状。下标是整条会话里的绝对下标。
 *   limit   最多几条；为了让一轮从用户消息开头，可能再往前多带至多 20 条
 *   before  到哪条为止（不含）；缺省 = 末尾
 * 累计超过 PAGE_BYTES 就提前停，至少给 1 条。truncated = 前面还有。
 */
export function pageOf(messages, { limit = PAGE_DEFAULT, before } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const total = list.length;
  const b = Number(before);
  const end = before !== undefined && before !== null && Number.isInteger(b) ? Math.max(0, Math.min(b, total)) : total;
  const want = clampLimit(limit) || PAGE_DEFAULT;
  const out = [];
  let start = end;
  let bytes = 0;
  // 往前接一条；放不下回 false
  const take = (into) => {
    let wire = wireMessage(list[start - 1], { paged: true });
    let size = sizeOf(wire);
    if (!out.length && !into.length && size > PAGE_BYTES) ({ wire, size } = shrinkMessage(wire, size));
    else if (bytes + size > PAGE_BYTES) return false;
    into.push(wire);
    bytes += size;
    start--;
    return true;
  };
  while (start > 0 && out.length < want) if (!take(out)) break;
  if (start > 0 && out.length === want && list[start]?.role !== 'user') {
    const at = start;
    const extra = [];
    while (start > 0 && extra.length < ALIGN_MAX && list[start]?.role !== 'user') if (!take(extra)) break;
    if (list[start]?.role === 'user') out.push(...extra);
    else start = at;
  }
  return { messages: out.reverse(), start, total, truncated: start > 0 };
}

// ── 详情 ─────────────────────────────────────────────────────────────────────
const fpSuffix = (limit) => (limit ? `.p${limit}` : '');

/**
 * 请求带来的 fp → 交给 loadAgySessionDetail 的 fp。只装着最后一页的缓存和全量缓存的内容指纹相同，靠 .p<limit> 后缀分开：
 * 后缀与这次的 limit 对不上就当没带，否则会对着半份缓存回「没变」。
 */
export function requestFp(fp, limit) {
  const m = /^(.*?)(?:\.p(\d+))?$/.exec(String(fp || ''));
  return m && (m[2] ? Number(m[2]) : 0) === limit ? m[1] : '';
}

/** loadAgySessionDetail 的返回 → 响应。limit 为 0 = 全部消息；否则只给最后一页，并多带 start / total / truncated / headKey。 */
export function wireDetail(detail, { limit = 0 } = {}) {
  if (!isObj(detail)) return detail;
  const out = { ...detail };
  if (detail.fp) out.fp = detail.fp + fpSuffix(limit);
  if (!Array.isArray(detail.messages)) return out;
  if (!limit) {
    out.messages = detail.messages.map((m) => wireMessage(m));
    return out;
  }
  const page = pageOf(detail.messages, { limit });
  return { ...out, ...page, headKey: messageKey(detail.messages[page.start]) };
}
