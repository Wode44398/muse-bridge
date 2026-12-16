// dimensio 英文界面文案 · 项目对话（运行设置的对话形态、上下文面板的项目概览、工具行、后端下发的工具结果行；server/project-mode.ts）。
// 与 bridge 的 web/src/i18n/en/project-mode.js 同名的键沿用同一译法：项目对话 = project conversation（协调者 coordinator），讨论串 = thread。
// 「项目」「项目记忆」「取消」「保存」「进行中」在别的分区里已有译法，这里不重复。
export default {
  // 运行设置（components/sheets/RunSettings.svelte）
  "对话类型": "Conversation type",
  "普通对话": "Chat",
  "讨论串运行档位": "Mode for threads",
  // 项目概览（components/sheets/ProjectOverview.svelte）
  "项目概览": "Project overview",
  "讨论串": "Threads",
  "空闲": "Idle",
  "已解决": "Resolved",
  "正在加载项目概览…": "Loading the project overview…",
  "暂无讨论串。在此对话中描述任务后，协调者将为需要执行的工作创建讨论串，并显示在此处与侧栏中。":
    "No threads yet. Describe the task in this conversation, and the coordinator starts threads to do the work. They appear here and in the sidebar.",
  "标为已解决": "Mark resolved",
  "重新打开": "Reopen",
  "最多同时运行 {live} 条讨论串，每个项目最多 {all} 条。": "Up to {live} running at once, {all} per project.",
  "项目说明": "Project instructions",
  "协调者与所有讨论串需遵守的内容，例如：目标、约定、禁止修改的范围…": "What the coordinator and every thread follow: goals, conventions, what not to touch…",
  "编辑项目说明": "Edit project instructions",
  "暂无项目说明。点击添加协调者与讨论串需遵守的约定。": "No project instructions yet. Add the rules the coordinator and every thread follow.",
  "暂无项目记忆。当你要求「记住…」或做出长期有效的决定时，协调者与讨论串将其记录在此。":
    "No project memory yet. When you say “remember…” or make a lasting decision, the coordinator and threads record it here.",
  // 工具行动词（lib/icons.ts）
  "停下讨论串": "Stop thread",
  "停止讨论串": "Stop thread",
  "读取项目记忆": "Read project memory",
  "写入项目记忆": "Write project memory",
  "删除项目记忆": "Delete project memory",
  // 后端下发的工具结果行（server/tools/sessions.ts、server/tools/project.ts，ToolRow 里 tr()）
  "已停下讨论串「{title}」": "Stopped the thread “{title}”",
  "已把「{title}」标为已解决": "Marked “{title}” resolved",
  "已将「{title}」标记为已解决": "Marked “{title}” resolved",
  "已重新打开「{title}」": "Reopened “{title}”",
  "已写入项目记忆「{name}」": "Saved “{name}” to the project memory",
  "已删掉「{name}」": "Deleted “{name}”",
  "已删除「{name}」": "Deleted “{name}”",
  "没在跑": "Not running",
  "项目记忆还是空的": "No project memory yet",
  "暂无项目记忆": "No project memory yet",
  "{n} 篇": { one: "{n} note", other: "{n} notes" },
  // —— 服务端下发与运行时拼接的文案 ——
  "此项目同时运行的讨论串已达上限（{n} 条），请在其中一条结束后重试，或用 SendMessage 交给已有的讨论串": "This project has reached its limit of {n} threads running at once. Try again after one finishes, or use SendMessage to hand the task to an existing thread.",
  "此项目的讨论串数已达上限（{n} 条）": "This project has reached its limit of {n} threads.",
};
