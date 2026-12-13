// Claude 的工具 → 协作在跑表「最近一步」的结构化活动（前端落地方案 S2；collab/step.mjs recordStep 的 meta）。
// 只看工具名与输入，纯函数、O(1)：frames.mjs 在每个工具块收尾（content_block_stop）时调一次。
// 返回 { act, obj }：act ∈ shell | edit | read | search | view | plan | other；obj = 命令原文 / 文件名 / 检索词 / 网址（不带动词），
// 没有合适的对象就是 ''（step.mjs 规整时省掉）。长度由 step.mjs 截到 120 字。
// 返回 null = 这一步不记（在跑表保持上一步）：ToolSearch 是装载工具的内部动作，不是一次检索。
// 会话协作工具（mcp__sessions__*）：开会话、发消息归 plan（界面上是「分派 / 规划」），看会话归 read；对象只留派生时起的名字
//（parent、会话 id 这类内部写法不显示，collab/step.mjs targetObj）；
// 内置浏览器（mcp__browser__browser）：打开网页归 read（对象 = 网址），截图归 view；点按、输入、滚动、等待、读页面这些中间动作不记——
// 动作名（click / batch…）不是给人看的词。不记的时候那一行接着显示它之前的最近一步（两次工具之间有思考或正文时就是「思考中」
// 「生成回复」，不一定是刚打开的网址）；batch 按里面最说明问题的一步算（最后一次打开的网址 › 截图 › 不记）。
// bridge 操作（mcp__bridge__call）：写看板 collab.board_set 归 plan，其余 other、对象是操作名；查手册（mcp__bridge__manual）归 read、对象是查的那一章 / 关键词。

import { targetObj } from '../../collab/step.mjs';

const SHELL = new Set(['Bash', 'PowerShell', 'Monitor']);
const EDIT = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SEARCH = new Set(['Grep', 'Glob', 'WebSearch']);
const SKIP = new Set(['ToolSearch']);
const PLAN = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'EnterPlanMode', 'ExitPlanMode']);
const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|heic|avif)$/i;
// 看屏幕 / 看网页样子的工具（只看不动的那几样）
const VIEW_TOOLS = new Set(['mcp__device__inspect', 'mcp__phoneControl__phone_screen']);

const str = (v) => (typeof v === 'string' ? v : '');
const baseName = (p) => { const s = str(p).replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; };

const browserNav = (x) => ((x.action === 'navigate' || x.action === 'tab_new') && str(x.url) ? str(x.url) : '');
function browserAct(i) {
  const url = browserNav(i);
  if (url) return { act: 'read', obj: url };
  if (i.action === 'screenshot') return { act: 'view', obj: '' };
  if (i.action !== 'batch') return null;
  const steps = Array.isArray(i.actions) ? i.actions.filter((x) => x && typeof x === 'object') : [];
  for (let k = steps.length - 1; k >= 0; k--) { const u = browserNav(steps[k]); if (u) return { act: 'read', obj: u }; }
  return steps.some((x) => x.action === 'screenshot') ? { act: 'view', obj: '' } : null;
}

/** 工具名 + 输入 → { act, obj }，或 null（这一步不记）。summary = toolSummary 的那句（other 时当对象用，可省）。 */
export function claudeStepMeta(name, input, summary = '') {
  const n = str(name);
  const i = input && typeof input === 'object' ? input : {};
  if (SKIP.has(n)) return null;
  if (n === 'mcp__sessions__start_session') return { act: 'plan', obj: str(i.title) };
  if (n === 'mcp__sessions__send_message') return { act: 'plan', obj: targetObj(i.to) };
  if (n === 'mcp__sessions__stop_session') return { act: 'plan', obj: targetObj(i.to) };
  if (n === 'mcp__sessions__read_session') return { act: 'read', obj: targetObj(i.to) };
  if (n === 'mcp__sessions__list_sessions') return { act: 'read', obj: '' };
  if (n === 'mcp__browser__browser') return browserAct(i);
  if (n === 'mcp__bridge__manual') return { act: 'read', obj: str(i.topic) || str(i.q) };
  if (n === 'mcp__bridge__call') {
    const op = str(i.op);
    if (op === 'collab.board_set') return { act: 'plan', obj: '' };
    // 经 call 调的「manual」操作同样是查手册（模型两种调法都会用）
    if (op === 'manual') { const a = i.args && typeof i.args === 'object' ? i.args : {}; return { act: 'read', obj: str(a.topic) || str(a.q) }; }
    return { act: 'other', obj: op };
  }
  if (SHELL.has(n)) return { act: 'shell', obj: str(i.command) };
  if (EDIT.has(n)) return { act: 'edit', obj: baseName(i.file_path || i.notebook_path) };
  if (n === 'Read') {
    const p = str(i.file_path);
    return { act: IMAGE_RE.test(p) ? 'view' : 'read', obj: baseName(p) };
  }
  if (n === 'WebFetch') return { act: 'read', obj: str(i.url) };
  if (SEARCH.has(n)) return { act: 'search', obj: str(i.pattern || i.query) };
  if (PLAN.has(n)) {
    const todos = Array.isArray(i.todos) ? i.todos : [];
    const cur = todos.find((t) => t && t.status === 'in_progress');
    return { act: 'plan', obj: cur ? str(cur.activeForm || cur.content) : str(i.subject) };
  }
  if (VIEW_TOOLS.has(n) || /^mcp__browser__.*screenshot/i.test(n) || /^mcp__.*__(screenshot|take_screenshot)$/i.test(n)) return { act: 'view', obj: '' };
  return { act: 'other', obj: str(summary) };
}
