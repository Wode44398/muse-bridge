// dimensio 英文界面文案 · hx-sessmgmt：会话管理——稍后发送的队列、Tab 输入建议、会话菜单（重命名 / 归档）、已归档区（键 = 中文原文，见 lib/i18n.ts）
export default {
  // ── 稍后发送（QueueTray / ComposerExtras / lib/sessmgmt）──
  "稍后发送": "Send later",
  "稍后发送：本轮结束后发送": "Send later: sends when this turn ends",
  "稍后发送：本轮结束后发送（Ctrl+Enter）": "Send later: sends when this turn ends (Ctrl+Enter)",
  "稍后发送：本轮结束后发送（⌘+Enter）": "Send later: sends when this turn ends (⌘+Enter)",
  "本轮结束后发送": "Sends when this turn ends",
  "{n} 条消息排队中，本轮结束后合并发送": {
    one: "{n} queued message, sent when this turn ends",
    other: "{n} queued messages, sent together when this turn ends",
  },
  "下一条：{text}": "Next: {text}",
  "全部清除": "Clear all",
  "立即发送": "Send now",
  "排队消息过多，请等待本轮完成": "Too many queued messages. Wait for this turn to finish.",
  "加入队列失败：{reason}": "Couldn’t queue message: {reason}",
  "操作失败：{reason}": "Something went wrong: {reason}",
  "该消息已发送": "Message already sent",
  "当前无法发送，请稍后重试": "Can’t send right now. Try again later.",

  // ── Tab 输入建议 ──
  "填入": "Insert",
  "填入建议：{text}": "Accept suggestion: {text}",
  "将建议填入输入框": "Accept suggestion",

  // ── 会话菜单与归档（SessionMenu / ArchivedSection / Sidebar）──
  "对话操作": "Chat options",
  "对话标题": "Chat title",
  "重命名失败：{reason}": "Couldn’t rename: {reason}",
  "归档": "Archive",
  "取消归档": "Unarchive",
  "已归档，可在侧栏底部「已归档」中找回": "Archived. Find it under “Archived” at the bottom of the sidebar.",
  "归档失败：{reason}": "Couldn’t archive: {reason}",
  "无法归档：此对话正在运行、有待处理事项或排队消息": "Can’t archive: this chat is running, needs your input, or has queued messages",
  "已归档": "Archived",
  "没有匹配的已归档对话": "No matching archived chats",
  "更多": "More",
  "更多操作": "More actions",
  // —— 服务端下发与运行时拼接的文案 ——
  "已重命名": "Renamed",
};
