// 工具行 / 任务卡的共享规则——直播（agents/claude.mjs）与历史重建（routes/sessions.mjs）同一份。
//
// 以前 toolShown/toolSummary 两边各抄一份，改一处忘另一处就会让「直播看到的」和「重开会话看到的」
// 不一样（前端 mergeMessages 对账时整段替换闪屏）。2026-09-02 对齐 claude.ai /code 时把这些规则抽到
// 这里：哪些工具露成工具行、行上那句摘要怎么取、条目带哪些【安全】输入字段、Workflow 脚本的 meta
// 怎么抠、后台任务完成通知 <task-notification> 怎么解析、工作流 .output 怎么读——全在这一个模块。
import { readFileSync, statSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxed, boxTmp } from './member-box.mjs';
import { isClaudeName } from './claude-names.mjs';

export const clip = (s, n) => {
  const t = s == null ? '' : String(s);
  return t.length > n ? t.slice(0, n) + '…' : t;
};

// 不当普通工具行的工具：AskUserQuestion→ask 块；媒体生成有专属 UI（媒体卡）；
// mcp__antigravity__*（Antigravity 委托，已下线）只剩历史会话里有，照旧不露。
// Agent/Task/Workflow 从 2026-09-02 起【也露】——它们的工具行就是子 agent 卡 / 工作流卡的宿主
//（task_* 事件按 tool_use id 挂到那一行上），不再另立一颗「并行子任务」胶囊。
// 内嵌图表 mcp__visualize__*：show_widget 落 widget 段、read_me 不显示（官方 hidden_in_chat），见 mcp/visualize.mjs。
export function toolShown(name) {
  if (typeof name !== 'string' || !name) return false;
  // ExitPlanMode（2026-10-20）→ 计划审批卡（plan 段，runtime/permissions.mjs + 历史重建 sessions.mjs），不再露成「Proposed plan」工具行
  // 媒体只藏 generate_*（有媒体卡）；list_media_models（2026-11-18）是普通查询，照常露成工具行
  return name !== 'AskUserQuestion' && name !== 'ExitPlanMode' && !name.startsWith('mcp__antigravity__') && !name.startsWith('mcp__media__generate_') && !name.startsWith('mcp__visualize__');
}

// 官方 /code 页工具分组的 standalone 桶（桌面端 c06cf64bb `xr` 集合，HD 分桶时命中即单独成组）：
// 这些工具永远【自己一段】，不与前后连续的 tool_use 并进同一个分组——Workflow 尤其重要：它的
// 318px 工作流卡只在「不在分组内」时渲染，被夹进 Grep/Bash 的分组里就只剩一行字。
// 直播（web/src/lib/chat.svelte.js pushTool）与历史重建（routes/sessions.mjs）必须同构，
// 前端在 toolVerbs.js 里抄了同一份集合——改一处记得改另一处。AskUserQuestion 在 bridge 里
// 本就不是工具行（ask 段），不在此列。
// mcp__sessions__start_session：它下面挂「新会话 / 在这里做」卡、提议卡、「已开始」卡（官方 suggested_task 走 own-run），也自己一段。
export const STANDALONE_TOOLS = new Set(['Workflow', 'ExitPlanMode', 'SendUserMessage', 'SendUserFile', 'PushNotification', 'Artifact', 'ReportFindings', 'ClaudeDesign', 'mcp__sessions__start_session']);
export function toolStandalone(name) { return typeof name === 'string' && STANDALONE_TOOLS.has(name); }
// 新 tool_use 能不能并进上一段（prev = 上一段最后一个工具名，没有就是 ''）。例外：连续几次 start_session
// 并成一段——官方把同一条回复里的几张提议卡画成一组（「{n} 个建议任务 · 全部开始」）。前端 toolVerbs.js 同构。
export function toolJoins(prev, name) {
  if (prev === 'mcp__sessions__start_session' && name === 'mcp__sessions__start_session') return true;
  return !toolStandalone(name) && !(prev && toolStandalone(prev));
}

// —— 上下文压缩（compact_boundary）——
// 官方 /code 页把压缩记成一条 `compacted` 条目：Claude 干活途中压缩时「rolls-up」并进工具循环分组，
// 否则独立成行（桌面端 ion bundle：compacted:{rollUp:"rolls-up",when:"compaction-while-claude-works"}）。
// bridge 把它落成 tools 段里的一条合成条目（name=COMPACT_TOOL，带 compact 字段、没有 tool_use），
// id=边界记录的 uuid——直播 compact_boundary 帧与 jsonl 里那条 system 记录是同一个 uuid，前端指纹对得上。
// 前端 toolVerbs.js 抄了同一个名字——改一处记得改另一处。
export const COMPACT_TOOL = '__compact';
// 边界元数据：jsonl 是 compactMetadata{preTokens,postTokens,durationMs}，SDK 直播帧是
// compact_metadata{pre_tokens,post_tokens,duration_ms}——两种都认。
export function compactMeta(o) {
  const m = (o && (o.compactMetadata || o.compact_metadata)) || {};
  const num = (a, b) => { const v = Number(m[a] !== undefined ? m[a] : m[b]); return Number.isFinite(v) && v > 0 ? v : 0; };
  return {
    trigger: m.trigger === 'manual' ? 'manual' : 'auto',
    preTokens: num('preTokens', 'pre_tokens'),
    postTokens: num('postTokens', 'post_tokens'),
    ms: num('durationMs', 'duration_ms'),
  };
}
// 压缩后注入的那条「摘要」user 记录（jsonl 标 isCompactSummary；直播帧没有这个标记，靠紧跟边界的位置认）。
export const COMPACT_SUMMARY_RE = /^\s*This session is being continued from a previous conversation/;

// 摘要取哪个字段（照官方桌面端的 meta 取法）。Workflow 不走这张表——脚本正文不能当摘要，见 workflowNameFromInput。
const TOOL_PICK = {
  Bash: 'command', PowerShell: 'command', Read: 'file_path', Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path', Glob: 'pattern', Grep: 'pattern', WebFetch: 'url', WebSearch: 'query',
  Task: 'description', Agent: 'description', Skill: 'skill', Monitor: 'command', TaskStop: 'task_id',
  // 会话协作（mcp/session-tools.mjs）
  mcp__sessions__start_session: 'title', mcp__sessions__send_message: 'message', mcp__sessions__read_session: 'to', mcp__sessions__configure_session: 'to',
};

// 官方 y()：input.name 显式给了用它；否则从脚本前 4KB 的 `meta = { name: '…' }` 抠；再不济用 scriptPath 文件名。
const META_NAME_RE = /\bmeta\s*=\s*\{[^}]*?\bname\s*:\s*['"]([^'"]+)['"]/;
export function workflowNameFromInput(input) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.name === 'string' && input.name) return input.name;
  if (typeof input.script === 'string') {
    const m = input.script.slice(0, 4096).match(META_NAME_RE);
    if (m) return m[1];
  }
  if (typeof input.scriptPath === 'string' && input.scriptPath) {
    return (input.scriptPath.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '');
  }
  return '';
}

// 历史重建没有 task_started 帧，只有脚本本身：从 `export const meta = {…}` best-effort 抠
// name / description / phases[{title,detail}]（运行时真实 phases 由 workflow_progress 给，meta 只是占位）。
export function workflowMetaFromScript(script) {
  const out = { name: '', description: '', phases: [] };
  if (typeof script !== 'string' || !script) return out;
  const head = script.slice(0, 8192);
  const mi = head.search(/\bmeta\s*=\s*\{/);
  const meta = mi >= 0 ? head.slice(mi) : head;
  const nm = meta.match(/\bname\s*:\s*['"]([^'"]+)['"]/);
  if (nm) out.name = nm[1];
  const pi = meta.search(/\bphases\s*:\s*\[/);
  // description 通常写在 phases 之前；phases 里每段也有 detail 字样，先在 phases 之前找，找不到再全量找。
  const dm = (pi >= 0 ? meta.slice(0, pi) : meta).match(/\bdescription\s*:\s*(['"`])([\s\S]*?)\1/)
    || meta.match(/\bdescription\s*:\s*(['"`])([\s\S]*?)\1/);
  if (dm) out.description = clip(dm[2].replace(/\s+/g, ' ').trim(), 300);
  if (pi >= 0) {
    const body = meta.slice(pi);
    const end = body.indexOf(']');
    const list = end > 0 ? body.slice(0, end) : body;
    const re = /\{\s*title\s*:\s*(['"`])([\s\S]*?)\1\s*(?:,\s*detail\s*:\s*(['"`])([\s\S]*?)\3)?/g;
    let m;
    while ((m = re.exec(list)) && out.phases.length < 40) {
      out.phases.push({ title: clip(m[2].trim(), 120), detail: clip((m[4] || '').replace(/\s+/g, ' ').trim(), 300) });
    }
  }
  return out;
}

// 一行摘要（工具行 meta / 手机「具体操作」视图）。
export function toolSummary(name, input) {
  if (!input || typeof input !== 'object') return '';
  let out = '';
  if (name === 'Workflow') {
    out = workflowNameFromInput(input) || workflowMetaFromScript(input.script).description;
  } else {
    const k = TOOL_PICK[name];
    out = k && input[k] != null ? String(input[k]) : '';
    if (!out) { // 兜底：第一个非空字符串字段
      for (const key of Object.keys(input)) { const v = input[key]; if (typeof v === 'string' && v.trim()) { out = v; break; } }
    }
  }
  out = String(out).replace(/\s+/g, ' ').trim();
  return out.length > 160 ? out.slice(0, 160) + '…' : out;
}

// tool_args / 历史条目携带的输入子集：只挑安全字段（存在才带），给前端工具行的参数表用。
// 不带脚本正文、不带任意 MCP 字段——那些既可能巨大，也可能夹着不该出服务器的东西。
const SAFE_KEYS = ['file_path', 'notebook_path', 'path', 'pattern', 'glob', 'command', 'description', 'url', 'query', 'skill', 'subject', 'subagent_type', 'model', 'effort', 'run_in_background', 'offset', 'limit'];
const SEVERITIES = new Set(['important', 'pre_existing', 'nit']);
const VERDICTS = new Set(['CONFIRMED', 'PLAUSIBLE']);
const OUTCOMES = new Set(['fixed', 'skipped', 'no_change_needed']);
export function reportFindings(list) {
  const out = [];
  for (const f of list.slice(0, 32)) {
    if (!f || typeof f !== 'object') continue;
    const summary = typeof f.short_summary === 'string' && f.short_summary.trim() ? f.short_summary : (typeof f.summary === 'string' ? f.summary : '');
    if (!summary.trim() && typeof f.file !== 'string') continue;
    const e = { file: typeof f.file === 'string' ? clip(f.file, 300) : '', summary: clip(summary.trim(), 300) };
    if (Number.isInteger(f.line) && f.line > 0) e.line = f.line;
    if (SEVERITIES.has(f.severity)) e.severity = f.severity;
    if (VERDICTS.has(f.verdict)) e.verdict = f.verdict;
    if (OUTCOMES.has(f.outcome)) e.outcome = f.outcome;
    if (typeof f.category === 'string' && f.category) e.category = clip(f.category, 40);
    out.push(e);
  }
  return out;
}

export function toolInputSubset(name, input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const k of SAFE_KEYS) {
    const v = input[k];
    if (v == null || v === '') continue;
    if (typeof v === 'string') out[k] = clip(v, 500);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  if (typeof input.prompt === 'string' && input.prompt) out.prompt = clip(input.prompt, 200);
  if (name === 'Workflow') { const n = workflowNameFromInput(input); if (n) out.name = n; }
  // 会话协作工具（bridge 自己的，字段都是模型写的说明文字）：工具行要拿 title / to 跳到对应会话、展开体列出发了什么
  if (typeof name === 'string' && name.startsWith('mcp__sessions__')) {
    // agent：开给 / 发给哪一家（跨 agent 协作：工具行与「已开始」卡据此画那一家的标志、点了进它的分页）
    // effort / permission_mode / output_style / speed：configure_session 的工具行按改了哪一样选动词（toolVerbs）
    for (const k of ['title', 'to', 'context', 'name', 'model', 'message', 'agent', 'effort', 'permission_mode', 'output_style', 'speed']) if (typeof input[k] === 'string' && input[k]) out[k] = clip(input[k], k === 'message' ? 400 : 120);
    // start_session 三态与提议卡（session-tools.mjs）：工具行按 initiation 选动词，卡片按 proposal_id / task_id 对上
    for (const k of ['initiation', 'proposal_id', 'task_id', 'tldr']) if (typeof input[k] === 'string' && input[k]) out[k] = clip(input[k], 300);
    if (typeof input.use_worktree === 'boolean') out.use_worktree = input.use_worktree;
  }
  if (Array.isArray(input.todos)) out.todosCount = input.todos.length;
  // 代码审查结论（/code-review 的 ReportFindings）：工具行展开体逐条列出。severity（important / pre_existing / nit）
  // 新版 CLI 才有，没有就不带——前端没有分级就不画标签。
  if (name === 'ReportFindings' && Array.isArray(input.findings)) out.findings = reportFindings(input.findings);
  return out;
}

// 任务状态归一：SDK 的 task_notification 只有 completed|failed|stopped，task_updated.patch 与
// <task-notification> 里还会出现 killed（→stopped）/ error（→failed）。
export function normTaskStatus(s) {
  const v = String(s || '').toLowerCase();
  if (v === 'killed' || v === 'stopped' || v === 'cancelled' || v === 'canceled') return 'stopped';
  if (v === 'failed' || v === 'error' || v === 'errored') return 'failed';
  return 'completed';
}

// SDK usage {total_tokens, tool_uses, duration_ms} → 前端 {tokens, toolUses, ms}；没有就 null（历史卡别显示「0 tokens」）。
export function taskUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  return { tokens: n(u.total_tokens ?? u.tokens), toolUses: n(u.tool_uses ?? u.toolUses), ms: n(u.duration_ms ?? u.ms) };
}

// 后台任务完成通知：CLI 注入给模型的 <task-notification>…</task-notification> 文本（transcript 里有三种
// 落盘形态：user 文本块 / attachment.queued_command.prompt / queue-operation.content，内容相同）。
// 也认 <agent-notification>/<bash-notification> 变体。返回 null = 不是通知。
const NOTIFY_RE = /<(?:task|agent|bash)-notification>/;
const tag = (text, name) => {
  const m = text.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
};
export function parseTaskNotification(text) {
  if (typeof text !== 'string' || !NOTIFY_RE.test(text)) return null;
  const taskId = tag(text, 'task-id');
  const toolUseId = tag(text, 'tool-use-id');
  if (!taskId && !toolUseId) return null;
  const num = (name) => { const v = Number(tag(text, name)); return isFinite(v) ? v : 0; };
  const hasUsage = /<usage>/.test(text);
  return {
    taskId, toolUseId,
    taskType: tag(text, 'task-type'),
    status: normTaskStatus(tag(text, 'status')),
    summary: clip(tag(text, 'summary'), 600),
    result: clip(tag(text, 'result'), 600),
    outputFile: tag(text, 'output-file'),
    usage: hasUsage ? { tokens: num('subagent_tokens'), toolUses: num('tool_uses'), ms: num('duration_ms') } : null,
    // 恢复会话时 CLI 替上一个进程收掉的遗留任务（直播帧是 reason:'unfinished_at_resume'）：落盘的通知没有 reason，
    // 只有 <note> 里这句固定说明（agent 与 shell 两种措辞开头相同）
    reason: /^No completion record was found\b/.test(tag(text, 'note')) ? 'unfinished_at_resume' : '',
  };
}

// 工作流的 .output（%TEMP%\claude\<proj>\<sid>\tasks\<taskId>.output）是 JSON：
// {summary, agentCount, logs[], result, workflowProgress[], totalTokens, totalToolCalls}——完成通知本身
// 没有逐 agent 的数据，点阵 / Phases 面板收尾要靠它。保留期不可靠（会被清），一律 best-effort：
// 读不到、不是 JSON、超 2MB 都返回 null。子 agent 的 .output 是纯文本（常常为空），解析失败即 null。
// 只读 CLI 任务输出目录里的文件：<tmpdir>/claude/<proj>/<sid>/tasks/<taskId>.output。历史重建把用户文本块里的
// <task-notification> 也当通知解析（CLI 注入的三种落盘形态之一），<output-file> 若来自用户自己敲的一条消息，
// 不加围栏就是以 bridge 进程身份替他读任意 JSON 再回给客户端。直播的 SDK 路径同样是这个形状，过得了。
export const TASK_ROOTS = [...new Set([os.tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR].filter(Boolean).map((d) => path.resolve(d, 'claude')))];
const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);   // Windows 路径不分大小写
// ctx：这份记录是谁的。进沙箱的成员临时目录在他自己目录里（每人一份），只认他自己那份——路径写在对话记录里，成员改得到，
// 不核对的话写上别人的路径就能读到别人的任务输出。
export const taskRootsOf = (ctx) => { const id = boxed(ctx); return id ? [path.join(boxTmp(id), 'claude')] : TASK_ROOTS; };
export function isTaskOutputPath(file, ctx = null) {
  if (!file || typeof file !== 'string') return false;
  const abs = path.resolve(file);
  if (!/\.output$/i.test(abs) || path.basename(path.dirname(abs)) !== 'tasks') return false;
  return taskRootsOf(ctx).some((r) => fold(abs).startsWith(fold(r + path.sep)));
}
export function readWorkflowOutput(file, ctx = null) {
  if (!isTaskOutputPath(file, ctx)) return null;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > 2_000_000) return null;
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    const n = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
    let result;
    if (j.result !== undefined && j.result !== null) {
      result = typeof j.result === 'string' ? j.result : JSON.stringify(j.result);
      if (typeof result === 'string') result = clip(result, 600);
    }
    return {
      progress: Array.isArray(j.workflowProgress) ? j.workflowProgress : undefined,
      result,
      summary: typeof j.summary === 'string' ? j.summary : '',
      tokens: n(j.totalTokens), toolCalls: n(j.totalToolCalls), agentCount: n(j.agentCount),
    };
  } catch { return null; }
}

// 工作流 agent 的推理强度：workflow_progress 快照不带，但 CLI 2.1.311 起子 agent 转录里落 api-request 行，
// params.output_config.effort 就是主会话给这个 agent 定的档（第三方模型由代理再换算成它自己的档位）。
// 转录在 <会话>/subagents/workflows/<wf>/agent-<id>.jsonl；只读文件头 512KB，找第一条带档位的 api-request。
const EFFORT_RE = /"output_config":\{[^{}]*?"effort":"([a-z0-9_-]+)"/i;
const REQ_MODEL_RE = /"params":\{[^{}]*?"model":"([^"\\]{1,120})"/;
const HEAD_BYTES = 512 * 1024;
function transcriptHead(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, n).split('\n');
  } catch { return []; /* 文件不在 / 读不了 */ } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}
function readTranscriptRuntime(file) {
  let servedModel = '', reqModel = '', effort = '';
  for (const line of transcriptHead(file)) {
    if ((!effort || !reqModel) && line.includes('"type":"api-request"')) {
      if (!effort) { const em = EFFORT_RE.exec(line); if (em) effort = em[1].toLowerCase(); }
      if (!reqModel) { const mm = REQ_MODEL_RE.exec(line); if (mm && !mm[1].startsWith('<')) reqModel = mm[1]; }
    }
    if (!servedModel && line.includes('"type":"assistant"')) {
      try {
        const j = JSON.parse(line);
        const m = j && j.type === 'assistant' && j.message && j.message.model;
        if (typeof m === 'string' && m && !m.startsWith('<')) servedModel = m.slice(0, 120);
      } catch { /* 截断的最后一行 */ }
    }
    if (servedModel && effort) break;
  }
  return { servedModel, reqModel, effort };
}
export function agentEffortFromTranscript(file) {
  for (const line of transcriptHead(file)) {
    if (!line.includes('"type":"api-request"')) continue;
    const m = EFFORT_RE.exec(line);
    if (m) return m[1].toLowerCase();
  }
  return '';
}
// 实际答话的模型（第一条助手消息的 message.model）：auto:<档> 的 agent 由 bridge 在请求时换了型号，CLI 自己只知道 auto 名
export function agentServedModel(file) {
  for (const line of transcriptHead(file)) {
    if (!line.includes('"type":"assistant"')) continue;
    try {
      const j = JSON.parse(line);
      const m = j && j.type === 'assistant' && j.message && j.message.model;
      if (typeof m === 'string' && m && !m.startsWith('<')) return m.slice(0, 120);
    } catch { /* 截断的最后一行 */ }
  }
  return '';
}
const AUTO_RE = /^auto:/i;
const SHORT_MODEL_ALIAS_RE = /^(?:opus|sonnet|haiku|fable|default|inherit)(?:\[[^\]]+\])?$/i;
const PLACEHOLDER_MODEL_RE = /^(?:default|inherit)$/i;
const EFFORT_VAL_RE = /^[a-z0-9_-]{1,24}$/i;
const isResolvedModel = (m) => typeof m === 'string' && !!m && !AUTO_RE.test(m) && !SHORT_MODEL_ALIAS_RE.test(m.trim());
const preferModel = (a, b) => {
  if (b && b.startsWith('custom:') && !(a && a.startsWith('custom:'))) return b;
  if (isResolvedModel(a)) return a;
  if (isResolvedModel(b)) return b;
  return a || b || '';
};
function readAgentMetaFile(file) {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > 65_536) return { model: '', effort: '' };
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { model: '', effort: '' };
    const model = typeof j.model === 'string' ? j.model.trim().slice(0, 120) : '';
    const rawE = typeof j.effort === 'string' ? j.effort.trim() : '';
    const effort = rawE && EFFORT_VAL_RE.test(rawE) ? rawE.toLowerCase() : '';
    return { model, effort };
  } catch { return { model: '', effort: '' }; }
}
/**
 * 补齐普通子 agent（<subagentsDir>/agent-<id>.{meta.json,jsonl}）的模型与推理强度：
 *   · .meta.json 起步即落盘，含 model（可能是短别名如 fable/opus）与 effort；
 *   · 已有精确模型且已有 effort、又不用查实际型号时不再打开 .jsonl（历史重建几十条子 agent 只读 .meta.json）；
 *   · 缺精确模型或缺 effort 时读一次 .jsonl 文件头（assistant message.model → api-request params.model 与 output_config.effort）；
 *   · auto:<档> 的 effort 优先取 autoServed(name)（bridge 改写请求时的阶梯落点，转录里 CLI 发的不作数）。
 * servedModel = 实际答话的型号，点名了才给，可能与 model（点名的）不同，由界面比对。点 Claude 名字的只在自定义服务会话里给
 *（thirdParty：名字会落到那个服务的型号上）；官方会话里它就是它自己，不值得为此逐个打开 .jsonl。
 * 直播传 cache（与 annotateWorkflowEfforts 共用 Map，键前缀 'sa:'）：该拿的都拿齐后不再读盘，否则隔 MISS_RETRY_MS 重试；
 * final（任务收尾的那一帧）不等这个间隔：几秒就跑完的 agent 之后没有别的帧再补。
 */
export function resolveSubagentRuntime(subagentsDir, agentId, { model = '', effort = '', autoServed = null, cache = null, thirdParty = false, final = false } = {}) {
  const rawM = typeof model === 'string' ? model.trim().slice(0, 120) : '';
  const rawE0 = typeof effort === 'string' ? effort.trim() : '';
  const rawE = rawE0 && EFFORT_VAL_RE.test(rawE0) ? rawE0.toLowerCase() : '';
  const clean = (m) => (PLACEHOLDER_MODEL_RE.test(m) ? '' : m);
  if (typeof agentId !== 'string' || !/^[\w-]{1,64}$/.test(agentId) || (!subagentsDir && !autoServed)) {
    return { model: clean(rawM), effort: rawE };
  }
  const key = 'sa:' + agentId;
  const now = Date.now();
  const hitCache = cache ? cache.get(key) : null;
  const withServed = (o, servedModel) => (servedModel ? { ...o, servedModel } : o);
  if (hitCache && (hitCache.done || (!final && now - hitCache.at < MISS_RETRY_MS))) {
    return withServed({ model: clean(preferModel(hitCache.model, rawM)), effort: hitCache.effort || rawE }, hitCache.servedModel);
  }
  const meta = subagentsDir ? readAgentMetaFile(path.join(subagentsDir, 'agent-' + agentId + '.meta.json')) : { model: '', effort: '' };
  const autoName = AUTO_RE.test(rawM) ? rawM : (AUTO_RE.test(meta.model) ? meta.model : '');
  let outM = '';
  let outE = '';
  let served = '';
  let done = false;
  if (autoName) {
    let tier = null;
    try { tier = autoServed ? autoServed(autoName) : null; } catch { /* 不补 */ }
    const tr = subagentsDir ? readTranscriptRuntime(path.join(subagentsDir, 'agent-' + agentId + '.jsonl')) : { servedModel: '', reqModel: '', effort: '' };
    outM = tr.servedModel || (tier && tier.model) || (isResolvedModel(rawM) ? rawM : '') || autoName;
    outE = (tier && tier.effort) || rawE || meta.effort || tr.effort;
    served = tr.servedModel;
    done = !!(tr.servedModel && outE);
  } else {
    outM = preferModel(rawM, meta.model);
    outE = rawE || meta.effort;
    const wantServed = !!clean(outM) && (thirdParty || !isClaudeName(outM));
    if (subagentsDir && (!isResolvedModel(outM) || !outE || wantServed)) {
      const tr = readTranscriptRuntime(path.join(subagentsDir, 'agent-' + agentId + '.jsonl'));
      if (!isResolvedModel(outM)) {   // 点名的精确名字留着：换成实际答话的那个，就看不出两者不同了
        if (tr.servedModel && !AUTO_RE.test(tr.servedModel)) outM = tr.servedModel;
        else if (tr.reqModel && !AUTO_RE.test(tr.reqModel)) outM = tr.reqModel;
      }
      if (!outE && tr.effort) outE = tr.effort;
      if (wantServed) served = tr.servedModel;
    }
    outM = clean(outM);
    done = !!(isResolvedModel(outM) && outE && (served || !wantServed));
  }
  if (cache) cache.set(key, { model: outM, effort: outE, servedModel: served, done, at: now });
  return withServed({ model: outM, effort: outE }, served);
}
/**
 * 给 progress 里的 workflow_agent 补 effort（subagentsDir = <会话>/subagents）；读不到的原样，返回新数组。
 * 写了型号的再补 servedModel（实际答话的模型，还没答话就没有）；点名的 e.model 不动，两者不一致由界面标出来。
 * auto:<档> 的 agent 没答话前先用阶梯落点当 servedModel，effort 也取落点的——它的档位由 bridge 按阶梯定，转录里 CLI 发的那个不作数；
 * autoServed(name) → { model, effort } | null（model-ratings.autoServed，bridge 改写请求时记的落点）。
 * 直播路径每个进度帧都会调：传 cache（一轮一个 Map）——读到的值记住不再读盘，没读到的（agent 刚起、还没发请求）
 * 隔 MISS_RETRY_MS 才重读，免得每帧把每个 agent 的转录头读一遍；final（收尾那一帧）不等间隔。历史重建只调一次，不用传。
 */
const MISS_RETRY_MS = 3000;
export function annotateWorkflowEfforts(progress, subagentsDir, autoServed, cache, { final = false } = {}) {
  if (!Array.isArray(progress) || (!subagentsDir && !autoServed)) return progress;
  let wfDirs = null;
  const memo = (key, read) => {
    if (!cache) return read();
    const hit = cache.get(key);
    if (hit && (hit.v || (!final && Date.now() - hit.at < MISS_RETRY_MS))) return hit.v;
    const v = read();
    cache.set(key, { v, at: Date.now() });
    return v;
  };
  const tiers = new Map();
  const tierOf = (name) => {
    const k = name.toLowerCase();
    if (!tiers.has(k)) { let r = null; try { r = autoServed ? autoServed(name) : null; } catch { /* 不补 */ } tiers.set(k, r); }
    return tiers.get(k);
  };
  const locate = (id) => {
    if (!subagentsDir) return '';
    if (wfDirs === null) { try { wfDirs = readdirSync(path.join(subagentsDir, 'workflows')).slice(0, 500); } catch { wfDirs = []; } }
    for (const d of wfDirs) {
      const f = path.join(subagentsDir, 'workflows', d, 'agent-' + id + '.jsonl');
      try { if (statSync(f).isFile()) return f; } catch { /* 不在这个工作流目录 */ }
    }
    return '';
  };
  const servedOf = (e) => e.servedModel || memo('m:' + e.agentId, () => { const f = locate(e.agentId); return f ? agentServedModel(f) : ''; });
  return progress.map((e) => {
    if (!e || e.type !== 'workflow_agent' || typeof e.agentId !== 'string' || !/^[\w-]{1,64}$/.test(e.agentId)) return e;
    if (AUTO_RE.test(String(e.model || ''))) {
      const hit = tierOf(String(e.model).trim());
      let served = servedOf(e);
      if (!served && hit) served = hit.model;
      const effort = hit && hit.effort ? hit.effort : '';
      return served || effort ? { ...e, ...(served ? { servedModel: served } : {}), ...(effort ? { effort } : {}) } : e;
    }
    if (!subagentsDir) return e;
    const effort = e.effort || memo('e:' + e.agentId, () => { const f = locate(e.agentId); return f ? agentEffortFromTranscript(f) : ''; });
    const served = e.model ? servedOf(e) : '';
    return effort || served ? { ...e, ...(effort ? { effort } : {}), ...(served ? { servedModel: served } : {}) } : e;
  });
}
