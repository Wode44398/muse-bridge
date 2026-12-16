// dimensio 英文界面文案 · 全 agent 协作（会话消息卡的回执、bridge 那边四家的会话：components/feed/SessionCard.svelte、
// components/shell/FamilyList.svelte、lib/session-family.svelte.ts）。术语照《全agent协作-前端落地方案》第 6 节；
// 专名（Claude、Antigravity、Codex、dimensio）不进词条。
export default {
  "对方已处理": "Handled by recipient",
  "在 Bridge 的 {agent} 分页中打开": "Open on the {agent} page in The Bridge",
  "{agent} 会话": "{agent} session",
  "请在 Bridge 的 {agent} 分页中打开此会话": "Open this session from the {agent} page in The Bridge.",
  // 协作空间「派发前确认」那张问答卡的标题（server/tools/ask-first.ts 下发，components/cards/AskCard.svelte 里 tr()）
  "派发确认": "Confirm dispatch",
  // 那张卡的问句、选项与说明（同一个文件下发；句式与 bridge 核心那张卡逐字同构，英文照抄主前端 web/src/i18n/en/server.js）。
  // {who} 是发起的那一家、{agent} 是目标那一家的显示名，都是专名、不译。
  "{who} 请求新开 {agent} 会话「{title}」，是否允许？": "{who} requests a new {agent} session “{title}”. Allow?",
  "{who} 请求新建 {agent} 会话「{title}」，是否允许？": "{who} requests a new {agent} session “{title}”. Allow?",
  "{who} 请求新开会话「{title}」，是否允许？": "{who} requests a new session “{title}”. Allow?",
  "{who} 请求新开 {agent} 会话并交代任务，是否允许？": "{who} requests a new {agent} session with a task brief. Allow?",
  "{who} 请求新建 {agent} 会话并派发任务，是否允许？": "{who} requests a new {agent} session with a task brief. Allow?",
  "{who} 请求新开会话并交代任务，是否允许？": "{who} requests a new session with a task brief. Allow?",
  "{who} 请求向 {agent} 会话「{to}」发送一条消息，是否允许？": "{who} requests to message {agent} session “{to}”. Allow?",
  "{who} 请求向会话「{to}」发送一条消息，是否允许？": "{who} requests to message session “{to}”. Allow?",
  "交代内容：{text}": "Brief: {text}",
  "任务说明：{text}": "Brief: {text}",
  "发送内容：{text}": "Message: {text}",
  "仅允许这一次": "Allow this once",
  "仅允许本次": "Allow this once",
  "跳过这一步": "Skip this step",
  "跳过此步骤": "Skip this step",
  "允许": "Allow",
  "不允许": "Don’t allow",
  // —— 服务端下发与运行时拼接的文案 ——
  "{who} 请求新建会话「{title}」，是否允许？": "{who} requests a new session “{title}”. Allow?",
  "{who} 请求新建会话并派发任务，是否允许？": "{who} requests a new session with a task brief. Allow?",
};
