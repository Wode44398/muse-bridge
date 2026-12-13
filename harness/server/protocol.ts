// M10（D8）：前后端协议版本号 + 能力位。
//
// 离线 apk 把前端打进包、只有 /api 走网，天然会出现「旧前端配新后端」（反过来也会：新包先装上、服务端还没重启）。
// 以前前端靠挨个探端点认「旧后端」（detectFeatures：每次启动多打三个请求，其中一个是整页会话列表），而且只认得出
// 「有没有这个端点」，认不出「这个端点的语义变没变」。
//
// 纪律（additive）：接口只加不改——加字段、加端点、加事件类型都不算不兼容，协议号不动。非改不可（改字段语义、删字段、
// 换事件流形态，如 M9 的附着改造）时：
//   · PROTOCOL 加一；
//   · 决定还服务不服务旧前端：服务就按客户端报的协议号留兼容路径；不服务就把 MIN_CLIENT 抬到新号——前端据此提示
//     「请更新 App」，而不是拿着看不懂的数据静默出错。
// 能力位 = 这台服务端有哪些可选的 API 面，前端据此决定显示什么、不必再探端点。只增不删：去掉一项就是不兼容改动。
//
// 客户端怎么报自己的协议号：事件流请求（/api/run、/api/sessions/:id/stream、/api/events）的查询串带 proto=<号>。
// 不能用自定义请求头：离线 apk 跨源访问 bridge，bridge 的 CORS 只放行 Content-Type / Authorization——加一个头，
// 预检就失败、所有请求一起挂，新前端连旧 bridge 时正是这样。没报 = 0（M10 之前的前端）。
// 服务端按它分流的第一处是 M9（附着改造）；在那之前只是约定好、先让新装的 apk 都带上。

import { sharedBrowser, sharedTerminal } from "./bridge-runtime.ts";

export const PROTOCOL = 1;
// 0 = M10 之前、不报协议号的前端也照常服务（到今天为止的改动全是 additive）
export const MIN_CLIENT = 0;

export const CAPABILITIES = [
  "sessions", // 会话列表 / 记录 / 恢复（/api/sessions*）
  "files", // 工作区文件浏览与附件（/api/files*）
  "projects", // 项目侧栏（/api/projects*）
  "global-events", // P8 全局事件通道（/api/events）
  "memory", // K4 记忆治理：/api/memory* 认 workspace，晋升 / 驳回 / 撤销驳回（没有这一位的旧服务端只认全局工作区）
  "diagnostics", // Q13 一键诊断包：POST /api/sessions/:id/diagnostics
  "jobs", // U11 会话的后台 job：GET /api/sessions/:id/jobs、POST /api/sessions/:id/jobs/:jobId/kill
  "rewind", // U9 从这里改写：POST /api/sessions/:id/rewind、POST /api/sessions/:id/rewind/undo
  "hygiene", // C8 上下文卫生：POST /api/sessions/:id/compact、POST /api/sessions/:id/handoff {kind: summary | plan}
  "session-review", // U10 审阅「本会话」：GET /api/dock/review?scope=session、…/review/diff?scope=session、POST /api/sessions/:id/files/restore
  "memory-global", // K7 全局层记忆：/api/memory* 认 layer=global（关于用户与这台机器、每个工作区都适用；确认后才生效，有预算）
  "goal", // O7 目标续跑：/api/run 认 goal {verify?, maxRounds?, maxMinutes?}；POST /api/sessions/:id/goal {action: pause | resume | clear}；事件 goal
  "usage-ledger", // O8 用量账本：GET /api/sessions/:id/usage（厂商 × 型号 × 任务：主对话 / 子 agent / 工作流 / 压缩）
  "commands", // E3 斜杠命令：GET /api/commands（/ 面板的技能清单）；/api/run 与插话认 /技能名（事件 skill_loaded）
  "mcp", // E1 MCP 连接器：GET /api/mcp（连接状态）；会话里的 mcp__<连接器>__<工具> 与网关 McpDescribe / McpCall
  "read-roots", // P13 越界只读放行：读工作区外时弹卡（允许一次 / 本会话设为只读）；会话配置 readRoots、事件 read_roots、POST /api/sessions/:id/read-roots {remove}
  "steer-withdraw", // U2 待送达的插话可撤回：POST /api/sessions/:id/steer/withdraw {id}（事件 steer_withdrawn）、立即中断并发送 POST …/steer/interrupt {id}
  "session-search", // K10 侧栏正文搜索：GET /api/sessions/search?q=…（用户的话与助手正文命中 + 摘录）
  "project-order", // 侧栏项目块拖动排序：POST /api/projects/order {paths}（一个区拖完之后的完整次序）
  "session-refs", // 引用会话：/api/run 认 refs（会话 id，最多 3 个；被引用对话的摘要跟在消息后面给模型，消息上记 refs 给界面）
  "memory-overview", // K11 记忆总览：GET /api/memory/overview（全局层 + 各项目 + 旧快照桶的条目、用量、进提示字数、历史事件）
  "memory-dream", // 离线记忆整理：GET/POST /api/memory/dream（上次整理的结果、还有多少没复核、现在整理）；条目带 reviewed_* 复核意见
  "custom-providers", // 自定义模型服务：POST /api/custom-providers {name, baseUrl, apiKey, model?}、POST …/:id（改）、POST …/:id/delete；/api/info 的 catalog 里带 custom 字段
  "session-model", // 会话内换型号 / 思考深度：POST /api/sessions/:id/model {model?, thinking?}（运行中回 pending，下一条消息起生效）；事件 model
  "session-provider", // 同一接口也能换厂商：{provider, model?, thinking?}（没点名型号用那家默认）；事件 model 带 provider
  "quick-save", // 快照存为工作空间：POST /api/quick/save {path?, base?} → {project, quick}（桶原地登记成项目、快照位换新桶）
  "project-rename", // 项目改名（只改显示名）：POST /api/projects/rename {path, name}（name 留空 = 恢复成文件夹名）
  // 自定义服务 v2（智能识别，和 Claude 外接同一种样式）：协议 openai / anthropic / gemini、型号带能力与档位表；GET /api/custom-providers/:id
  // （完整记录）、POST /api/custom-providers/{models,guess,detect,probe,test}（草稿，不落盘）；add / update 收 models[] / defaultModel /
  // protocol / authStyle / headers；/api/info 的 catalog 只列启用的对话型号，custom 字段带 protocol 与 all（型号总数）
  "custom-providers-v2",
  // 多用户：管理员把自定义服务共享给成员（add / update 收 shared；/api/info 的 tenant.shareProviders = 管理员实例能共享），
  // 成员实例也能加自己的服务（只能连公网）；catalog 的 custom 带 shared（管理员实例上已共享）/ managed（成员实例上是管理员共享过来的，
  // 不给地址、GET / 改 / 删回 403）
  "custom-providers-shared",
  // 用户的电脑（设备芯片）：GET /api/devices?session=（available / enabled / devices / link）、POST /api/devices/link {session, link}
  //（link = 设备 id / "none" / "" 恢复自动）；会话里的 Device* 工具省略 device 时就操作连着的那台
  "devices",
  // 偏好设置注册表：GET /api/prefs（{groups, items}，每项带 en 英文文案）、POST /api/prefs {values:{key: 值 | null}}（null = 恢复默认）
  "prefs",
  // 逐家存内置厂商的 key（不切换当前厂商）：POST /api/provider-keys {provider, apiKey} → {ok, providers: {id: 有没有 key}}
  "provider-keys",
  // 拉取请求（会话面板的 PR 卡）：GET /api/pr?session=&refresh=1（bridge 的 PR 视图，available:false = 没接上 bridge / 成员实例）、
  // POST /api/pr {session, op: bind | unbind | monitor | refresh, url?, autoFix?}；自动修复叫醒的那一轮首条是 harness 片段 kind ci-event
  "pr",
  // 定时任务（bridge 的 Routines 用 dimensio 跑，routine-runs.ts）：POST /api/family/routine {sessionId?, title, prompt, config?} →
  // {id, runId}、POST /api/family/routine-status {id, runId, waitMs?}（只收 bridge 服务端发的）；那一轮指令后跟 harness 片段 kind routine
  "routines",
  // 工作区协同：POST /api/ui/state（「用户在看什么」上报）、POST /api/ui/answer（应答 agent 的草稿请求）；事件 workspace / terminal
  "workspace-collab",
  // ── 会话管理（server/sessmgmt/）──
  // 稍后发送：POST /api/sessions/:id/queue {text, id?}、…/queue/remove {id}、…/queue/clear、…/queue/promote {id}；全局事件 queue
  "send-queue",
  // 改名与 AI 标题：POST /api/sessions/:id/rename {title}；全局事件 session_title
  "session-rename",
  // 归档：POST /api/sessions/:id/archive {on}；GET /api/sessions 与 /api/sessions/search 认 ?archived=only|include（默认不列已归档）
  "session-archive",
  // Tab 输入建议：GET /api/sessions/:id/extras 带 suggestion；全局事件 suggestion
  "prompt-suggestions",
  // 通知偏好与在场：GET /api/sessmgmt/state、POST /api/sessmgmt/presence；/api/pending 带 notify
  "notify-prefs",
  // 工作区浏览器按会话各开一份：/api/browser/* 认 sessionId（GET 查询串 / POST 请求体；空串 = 不属于任何会话的默认那份，
  // 完全不带 = 最近用过的那份）；GET /api/browser/state 带 mounted / tabs / isolated；POST /api/browser/isolate {sessionId, on}
  // （隔离存储，切换会关掉这个会话现有的标签）；全局事件 browser_mount {sessionId, mounted, tabs, isolated}
  "browser-session",
  // 项目对话（project-mode.ts）：/api/run 新会话认 shape:"project"（协调者 + 讨论串）；会话配置与列表元数据带 shape；
  // GET/POST /api/project/:id（概览：讨论串、项目说明、项目记忆）、POST …/resolve {thread, resolved}、GET/POST …/memory
  "project-mode",
  // 附件分段上传：POST /api/files/upload 另认 uploadId / offset / last=1（同一 id 按偏移量顺序追加，最后一段落成正式文件、
  // 回 { path, size }；偏移不连续 409 带 expected，超限 413）。前端大于约 32MB 的文件才分段（Cloudflare 隧道单请求体封顶 100MB）
  "upload-chunks",
  // 引用对话的全文：GET /api/sessions/:id/quote-turns → { id, title, turns: [{ role: "user" | "assistant", text }] }
  // （只有双方正文；bridge 里别家的输入栏引用 dimensio 的会话时来取，整理成附件）
  "session-quote",
] as const;

// 按这次怎么拉起而定的能力位（不在上面的固定表里）：嵌在 bridge 里、终端 / 浏览器用 bridge 核心运行时的那一个时才报
// （bridge-runtime.ts）。前端据此把工作区的终端 / 浏览器面板换成 bridge 的共用面板：
//   shared-terminal：Terminal 工具操作的是 bridge 的 /api/claude/term/*?ws=<会话工作区> 那个 PTY；
//   shared-browser：Browser / ReadPage / Eval / Network 操作的是 bridge 的 /api/claude/browser/*?ws=<会话工作区>&session=d_<会话 id>
//   （/api/browser/state、/api/browser/isolate 转给 bridge；本地的 browser_mount 事件不再发，挂载灯看 bridge 的 browser.mount）。
export const RUNTIME_CAPABILITIES = ["shared-terminal", "shared-browser"] as const;

export type Capability = (typeof CAPABILITIES)[number] | (typeof RUNTIME_CAPABILITIES)[number];

export interface ProtocolInfo {
  version: number;
  minClient: number;
  capabilities: Capability[];
}

export function protocolInfo(): ProtocolInfo {
  const runtime: Capability[] = [];
  if (sharedTerminal()) runtime.push("shared-terminal");
  if (sharedBrowser()) runtime.push("shared-browser");
  return { version: PROTOCOL, minClient: MIN_CLIENT, capabilities: [...CAPABILITIES, ...runtime] };
}
