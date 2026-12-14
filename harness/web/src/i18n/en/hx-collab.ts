// dimensio 英文界面文案 · 会话协作（会话消息卡、侧栏子会话、工具行、后端下发的工具结果行）。偏好项的英文在 server/prefs/collab.ts 的 en 里
// 与 bridge 的 web/src/i18n/en/session-family.js 同一批键，译法保持一致。
export default {
  // 会话消息卡（components/feed/SessionCard.svelte）
  "父会话": "parent session",
  "子会话": "child session",
  "兄弟会话": "sibling session",
  "相关会话": "Linked sessions",
  "{rel}派来的任务": "Task from {rel}",
  "来自{rel}": "From {rel}",
  "另一个会话": "Another session",
  "打开这个会话": "Open this session",
  "背景": "Background",
  "展开全部": "Show all",
  "{n} 个子会话的汇报": "Reports from {n} sessions",
  "子会话的汇报": "Report from a session",
  "这一轮已结束": "Turn ended",
  "这一轮失败": "Turn failed",
  "已停止": "Stopped",
  // 侧栏会话行「谁开的」的悬停与读屏（components/shell/sidebar/SessionRow.svelte；同 bridge 的 web/src/i18n/en/collab-relay.js）
  "来自 {agent} ·「{title}」": "From {agent} · “{title}”",
  "来自 {agent}": "From {agent}",
  // 打开 Claude 会话（lib/session-family.svelte.ts、components/shell/FamilyList.svelte）
  "这是 bridge 里的 Claude 会话，到 bridge 的 Claude 页打开它": "This is a Claude session in bridge. Open it from bridge’s Claude page.",
  "在 bridge 的 Claude 页打开": "Open in bridge’s Claude page",
  "Claude 会话": "Claude session",
  // 工具行动词（lib/icons.ts）
  "开新会话": "Start a session",
  "给会话发消息": "Message a session",
  "查看相关会话": "List related sessions",
  "读会话回复": "Read a session’s reply",
  "改会话设置": "Change a session’s settings",
  "停下会话": "Stop a session",
  "管理会话": "Manage a session",
  // 后端下发的工具结果行（server/tools/sessions.ts，ToolRow 里 tr()）
  "已开出子会话「{title}」": "Started the child session “{title}”",
  "已开出 Claude 会话「{title}」": "Started the Claude session “{title}”",
  "已送达": "Delivered",
  "未在运行": "Not running",
  "已改子会话「{title}」的设置": "Changed the settings of the child session “{title}”",
  "已停下子会话「{title}」": "Stopped the child session “{title}”",
  "{n} 个相关会话": { one: "{n} related session", other: "{n} related sessions" },
  "还没有回复": "No reply yet",

  // —— 项目菜单里的协作空间开关（shell/sidebar/ProjectMenu.svelte；状态与动作由宿主给）——
  "设为协作空间": "Make collaboration space",
  "取消协作空间": "Remove collaboration space",
  "加入协作空间": "Join collaboration space",
  "各 agent 在这个文件夹里共用记忆、互相派发": "Agents share memory and dispatch work to each other in this folder",
  "位于协作空间「{name}」内": "Inside the collaboration space “{name}”",
};
