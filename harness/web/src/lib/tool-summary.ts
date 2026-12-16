// 工具行 / 工具组的文字摘要（纯函数，不依赖 Svelte；server/feed-units.test.ts 直接测）。
//
// argPreview：工具行第一行动词后面那段参数摘要（命令 / 路径 / 查询词……）。
// groupSummary：精简模式（默认）下工具组做完后头行那一句——对齐 bridge Claude 分页（= 官方 /code 页 groupSummary）：
//   按类目首次出现的顺序说「读取了 3 个文件，编辑了 1 个文件，执行了 2 条命令」；文件类按路径去重计数，
//   搜索 / 网页这类不数次数；有失败的片段标红。
import type { ToolItem } from "./timeline-types.ts";
import { isEn, t, tc } from "./i18n.ts";
import { anyPath, canonicalArgs } from "./tool-args.ts"; // 模型按别家习惯写的参数名（file_path / filePath / output_mode……）

export function argPreview(a: any): string {
  if (!a || typeof a !== "object") return "";
  if (a.command) return String(a.command);
  const p = anyPath(a);
  if (p) return p;
  if (a.pattern) return String(a.pattern);
  if (a.url) return String(a.url);
  if (a.query) return String(a.query);
  // 会话协作：StartSession 摆任务名；SendMessage / ReadSession 摆对象（与消息开头）
  if ((typeof a.initiation === "string" || typeof a.background === "string") && typeof a.title === "string") return a.title; // 协调者版不带 initiation
  // 项目记忆：摆篇名
  if (typeof a.name === "string" && /\.md$/i.test(a.name)) return a.name;
  if (typeof a.to === "string") return typeof a.message === "string" ? `${a.to} · ${a.message}` : a.to;
  if (a.prompt) return String(a.prompt);
  if (a.todos) return t("{n} 项", { n: a.todos.length });
  // 计划：摆第一条不是标题的正文（整份计划在卡片里）；提问：摆第一个问题
  if (typeof a.plan === "string") {
    const line = a.plan.split("\n").map((s: string) => s.trim()).find((s: string) => s && !s.startsWith("#")) ?? "";
    return line.replace(/[`*_]/g, "");
  }
  if (Array.isArray(a.questions)) {
    const q = String(a.questions[0]?.question ?? "");
    return a.questions.length > 1 ? t("{q} 等 {n} 个问题", { q, n: a.questions.length }) : q;
  }
  if (a.action) return [a.action, a.serviceId ?? a.name ?? ""].filter(Boolean).join(" ");
  // E2：MCP 网关（McpDescribe / McpCall）——连接器.工具 + 参数
  if (typeof a.server === "string") {
    const args = a.arguments && typeof a.arguments === "object" ? JSON.stringify(a.arguments) : "";
    return `${[a.server, a.tool].filter(Boolean).join(".")}${args && args !== "{}" ? ` ${args.slice(0, 80)}` : ""}`;
  }
  const s = JSON.stringify(a);
  return s === "{}" ? "" : s.slice(0, 100);
}

// ── 工具组汇总句 ──────────────────────────────────────────────────────────────────────
type Cat =
  | "read" | "write" | "edit" | "bash" | "grep" | "glob" | "web" | "browser" | "agent" | "workflow"
  | "todo" | "recall" | "remember" | "skill" | "mcp" | "ask" | "plan" | "goal" | "other";

const CATEGORY: Record<string, Cat> = {
  Read: "read", Write: "write", Edit: "edit", Bash: "bash", Grep: "grep", Glob: "glob",
  WebFetch: "web", WebSearch: "web",
  Browser: "browser", ReadPage: "browser", Eval: "browser", Network: "browser", Preview: "browser",
  Agent: "agent", Workflow: "workflow", TodoWrite: "todo",
  Recall: "recall", ProjectKnowledge: "recall", Remember: "remember", MemoryAudit: "remember",
  Skill: "skill", McpDescribe: "mcp", McpCall: "mcp", McpResources: "mcp",
  AskUserQuestion: "ask", ExitPlanMode: "plan", UpdateGoal: "goal",
  ProjectMemoryRead: "recall", ProjectMemoryWrite: "remember", ProjectMemoryDelete: "remember",
};
// 按文件路径去重计数的类目（同一个文件读三遍算一个）
const FILE_CATS = new Set<Cat>(["read", "write", "edit"]);

const catOf = (name: string): Cat => CATEGORY[name] ?? (name.startsWith("mcp__") ? "mcp" : "other");

function catText(cat: Cat, n: number): string {
  switch (cat) {
    case "read": return t("已读取 {n} 个文件", { n });
    case "write": return t("已写入 {n} 个文件", { n });
    case "edit": return t("已编辑 {n} 个文件", { n });
    case "bash": return t("已执行 {n} 条命令", { n });
    case "grep": return t("已搜索代码");
    case "glob": return t("已查找文件");
    case "web": return t("已查阅网页");
    case "browser": return t("已操作浏览器");
    case "agent": return t("已委托 {n} 个子任务", { n });
    case "workflow": return t("已编排 {n} 个工作流", { n });
    case "todo": return t("已更新计划");
    case "recall": return t("已检索记忆");
    case "remember": return t("已写入记忆");
    case "skill": return t("已加载技能");
    case "mcp": return t("已调用连接器");
    case "ask": return t("已向你确认问题");
    case "plan": return t("已提交计划");
    case "goal": return t("已汇报目标");
    default: return t("已使用 {n} 个工具", { n });
  }
}

function fileVerb(cat: Cat): string {
  if (cat === "read") return tc("汇总", "读取");
  if (cat === "write") return tc("汇总", "写入");
  return tc("汇总", "编辑");
}
function fileVerbs(cats: Cat[], name: string): string {
  const v = cats.map(fileVerb);
  if (v.length === 2) return t("已{a}并{b} {name}", { a: v[0], b: v[1], name });
  return t("已{a}、{b}并{c} {name}", { a: v[0], b: v[1], c: v[2], name });
}

export interface SummaryPiece {
  text: string;
  bad: boolean; // 这一类里有失败 / 被拒的调用
}

export function groupSummary(tools: ToolItem[]): SummaryPiece[] {
  const order: Cat[] = [];
  const cats = new Map<Cat, { keys: Set<string>; bad: boolean }>();
  tools.forEach((tool, i) => {
    const cat = catOf(tool.name);
    const path = anyPath(canonicalArgs(tool.name, tool.args));
    const key = FILE_CATS.has(cat) && path ? String(path) : tool.id || `#${i}`;
    let c = cats.get(cat);
    if (!c) {
      c = { keys: new Set(), bad: false };
      cats.set(cat, c);
      order.push(cat);
    }
    c.keys.add(key);
    if (tool.status === "fail" || tool.status === "denied") c.bad = true;
  });
  // 同一个文件又读又改、组里也只碰了这一个文件：并成一句「读取并编辑了 config.ts」（官方同款），不拆成两句各「1 个文件」
  const fileCats = order.filter((c) => FILE_CATS.has(c));
  const paths = new Set(fileCats.flatMap((c) => [...cats.get(c)!.keys]));
  const merged = fileCats.length > 1 && paths.size === 1 && fileCats.every((c) => cats.get(c)!.keys.size === 1);
  const out: SummaryPiece[] = [];
  for (const cat of order) {
    const c = cats.get(cat)!;
    if (merged && FILE_CATS.has(cat)) {
      if (cat !== fileCats[0]) continue;
      out.push({ text: fileVerbs(fileCats, basename([...paths][0])), bad: fileCats.some((x) => cats.get(x)!.bad) });
      continue;
    }
    out.push({ text: catText(cat, c.keys.size), bad: c.bad });
  }
  // 英文句首大写（中文不受影响）
  if (out[0] && isEn()) out[0].text = out[0].text[0].toUpperCase() + out[0].text.slice(1);
  return out;
}

// 汇总句片段之间的分隔：中文逗号 / 英文逗号加空格
export const summarySep = (): string => (isEn() ? ", " : "，");

// ── 精简模式的单条工具行（对齐 bridge Claude 分页 = 官方 /code 页 toolVerb）──────────────────────────
// 一行 = 动词 + 目标：跑着用进行时（「正在读取」，微光）、做完用完成时（「读取了」）、失败换失败句（「未能读取」，红）；
// 目标是文件名（整条路径放 title 与展开里）、命令、搜索词、网址……命令 / 路径 / 搜索式用等宽。
// 表外的工具（连接器、新加的）退回工具图标表里的动词，三态同一个词。
export interface ToolLine {
  running: string;
  done: string;
  failed: string;
  meta: string;
  // 目标是路径 / 命令 / 搜索式（等宽、墨色）；否则跟随行色
  mono: boolean;
  // meta 被缩成文件名时的整条路径（悬停提示）
  full?: string;
}

type Verbs = () => [string, string, string];
const VERBS: Record<string, Verbs> = {
  Bash: () => [t("正在执行"), t("已执行"), t("未能执行")],
  Read: () => [t("正在读取"), t("已读取"), t("未能读取")],
  Write: () => [t("正在写入"), t("已写入"), t("未能写入")],
  Edit: () => [t("正在编辑"), t("已编辑"), t("未能编辑")],
  Glob: () => [t("正在查找文件"), t("已查找文件"), t("未能查找文件")],
  Grep: () => [t("正在搜索"), t("已搜索"), t("未能搜索")],
  WebFetch: () => [t("正在抓取"), t("已抓取"), t("未能抓取")],
  WebSearch: () => [t("正在搜索网页"), t("已搜索网页"), t("未能搜索网页")],
  TodoWrite: () => [t("正在更新计划"), t("已更新计划"), t("未能更新计划")],
  Preview: () => [t("正在预览"), t("已预览"), t("未能预览")],
  Browser: () => [t("正在操作浏览器"), t("已操作浏览器"), t("未能操作浏览器")],
  ReadPage: () => [t("正在读取页面"), t("已读取页面"), t("未能读取页面")],
  Eval: () => [t("正在页内执行"), t("已在页内执行"), t("未能在页内执行")],
  Network: () => [t("正在审计请求"), t("已审计请求"), t("未能审计请求")],
  Agent: () => [t("正在运行子 agent"), t("已运行子 agent"), t("子 agent 未完成")],
  Workflow: () => [t("正在运行工作流"), t("已运行工作流"), t("工作流未完成")],
  AskUserQuestion: () => [t("正在提问"), t("提出了问题"), t("未能提问")],
  Remember: () => [t("正在写入记忆"), t("已写入记忆"), t("未能写入记忆")],
  Recall: () => [t("正在检索记忆"), t("已检索记忆"), t("未能检索记忆")],
  ProjectKnowledge: () => [t("正在检索项目知识"), t("已检索项目知识"), t("未能检索项目知识")],
  Skill: () => [t("正在加载技能"), t("已加载技能"), t("未能加载技能")],
  ExitPlanMode: () => [t("正在提交计划"), t("已提交计划"), t("未能提交计划")],
  MemoryAudit: () => [t("正在审计记忆"), t("已审计记忆"), t("未能审计记忆")],
  UpdateGoal: () => [t("正在汇报目标"), t("已汇报目标"), t("未能汇报目标")],
  McpDescribe: () => [t("正在查看连接器"), t("已查看连接器"), t("未能查看连接器")],
  McpCall: () => [t("正在调用连接器"), t("已调用连接器"), t("未能调用连接器")],
  McpResources: () => [t("正在读取连接器资源"), t("已读取连接器资源"), t("未能读取连接器资源")],
  ScheduleWakeup: () => [t("正在设置定时唤醒"), t("设置了定时唤醒"), t("未能设置定时唤醒")],
  StartSession: () => [t("正在新建会话"), t("新建了会话"), t("未能新建会话")],
  SendMessage: () => [t("正在向会话发送消息"), t("向会话发送了消息"), t("未能向会话发送消息")],
  ListSessions: () => [t("正在查看相关会话"), t("已查看相关会话"), t("未能查看相关会话")],
  ReadSession: () => [t("正在读取会话回复"), t("已读取会话回复"), t("未能读取会话回复")],
  StopSession: () => [t("正在停止讨论串"), t("停止了讨论串"), t("未能停止讨论串")],
  ManageSession: () => [t("正在管理会话"), t("已管理会话"), t("未能管理会话")],
  MarkResolved: () => [t("正在标记已解决"), t("已标记为已解决"), t("未能标记已解决")],
  ProjectMemoryRead: () => [t("正在读取项目记忆"), t("已读取项目记忆"), t("未能读取项目记忆")],
  ProjectMemoryWrite: () => [t("正在写入项目记忆"), t("已写入项目记忆"), t("未能写入项目记忆")],
  ProjectMemoryDelete: () => [t("正在删除项目记忆"), t("已删除项目记忆"), t("未能删除项目记忆")],
};
// Bash 的另两种用法：查看 / 停掉后台命令
const BASH_POLL: Verbs = () => [t("正在查看后台命令"), t("已查看后台命令"), t("未能查看后台命令")];
const BASH_KILL: Verbs = () => [t("正在停止后台命令"), t("停止了后台命令"), t("未能停止后台命令")];

const FILE_TOOLS = new Set(["Read", "Write", "Edit"]);
const MONO_TOOLS = new Set(["Bash", "Glob", "Grep"]);

export function basename(p: string): string {
  const s = p.trim();
  return s.split(/[\/]/).filter(Boolean).pop() || s;
}
const filePath = (a: any): string => (a && typeof a === "object" ? String(a.file_path || a.path || "") : "");
// 英文句首大写（键与汇总句共用，汇总句里是小写起头）
const cap = (s: string) => (s && isEn() ? s[0].toUpperCase() + s.slice(1) : s);

export function toolLine(name: string, args: any, fallbackVerb: string): ToolLine {
  const a = canonicalArgs(name, args && typeof args === "object" ? args : {});
  let verbs = VERBS[name];
  let meta = argPreview(a);
  if (name === "Bash" && !a.command && (a.poll || a.kill)) {
    verbs = a.poll ? BASH_POLL : BASH_KILL;
    meta = String(a.poll || a.kill);
  }
  // 定时唤醒摆它在等什么（reason）；list / cancel 摆动作
  if (name === "ScheduleWakeup") meta = String(a.action && a.action !== "schedule" ? [a.action, a.id ?? ""].filter(Boolean).join(" ") : a.reason || a.prompt || "");
  // 搜索说搜的是什么（argPreview 先取路径，那是搜索范围）
  if ((name === "Grep" || name === "Glob") && a.pattern) meta = String(a.pattern);
  const [running, done, failed] = verbs ? verbs() : [fallbackVerb, fallbackVerb, fallbackVerb];
  const line: ToolLine = { running: cap(running), done: cap(done), failed: cap(failed), meta, mono: MONO_TOOLS.has(name) };
  if (FILE_TOOLS.has(name) && filePath(a)) {
    const full = filePath(a);
    line.meta = basename(full);
    line.mono = true;
    if (line.meta !== full) line.full = full;
  }
  return line;
}

// 同一文件连续几次读（分段读）并成一行时，行尾的行号范围「(1–200, 201–400)」；有一次没给范围就不显示
export function readRanges(tools: { args: any }[]): string {
  const rs = tools.map((x) => {
    const a = x.args && typeof x.args === "object" ? x.args : {};
    if (a.offset === undefined && a.limit === undefined) return null;
    const s = Number(a.offset) || 1;
    const l = Number(a.limit);
    return l > 0 ? `${s}–${s + l - 1}` : `${s}–`;
  });
  return rs.length > 1 && rs.every(Boolean) ? `(${rs.join(", ")})` : "";
}

// 展开后的参数表（对齐官方 /code 页工具行的展开体）：常用键在前；路径摆成小片、命令 / 搜索式摆成等宽块（命令带「$ 」）
const PATH_KEYS = ["file_path", "path", "filePath", "absolute_path", "absolutePath", "filename", "target_file"];
const PARAM_ORDER = [...PATH_KEYS, "command", "pattern", "glob", "url", "query", "description", "prompt", "offset", "limit"];
const PARAM_CHIP = new Set(PATH_KEYS);
const PARAM_CODE = new Set(["command", "pattern", "regex", "glob", "script", "code", "expression"]);
export interface ToolParam {
  key: string;
  value: string;
  chip: boolean;
  code: boolean;
  prefix: string;
}
export function toolParams(args: any): ToolParam[] {
  if (!args || typeof args !== "object") return [];
  const keys = Object.keys(args).filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== "");
  const rank = (k: string) => {
    const i = PARAM_ORDER.indexOf(k);
    return i < 0 ? 99 : i;
  };
  keys.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  return keys.map((k) => {
    const v = args[k];
    return {
      key: k,
      value: typeof v === "string" ? v : JSON.stringify(v, null, typeof v === "object" ? 2 : undefined),
      chip: PARAM_CHIP.has(k),
      code: PARAM_CODE.has(k),
      prefix: k === "command" ? "$ " : "",
    };
  });
}

// ── 思考的文案（对齐官方 /code 页：想的时候按已想时长分档，15 / 30 / 45 / 60 秒；想完写「已思考 N 秒」）──
export function thinkingLabel(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s >= 60) return t("即将完成思考…");
  if (s >= 45) return t("仍在深入思考…");
  if (s >= 30) return t("深入思考中…");
  if (s >= 15) return t("仍在思考…");
  return t("思考中…");
}
// 没量到时长（历史重建、整轮重放灌进来的）或不足 1 秒：只说「思考过程」
export function thoughtLabel(ms: number | undefined): string {
  if (ms === undefined || ms < 1000) return t("思考过程");
  const s = Math.round(ms / 1000);
  return s < 60 ? t("已思考 {n} 秒", { n: s }) : t("已思考 {m} 分 {s} 秒", { m: Math.floor(s / 60), s: s % 60 });
}

