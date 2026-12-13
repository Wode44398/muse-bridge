// 英文界面文案 · collab-relay（Antigravity / Codex 两页里跨 agent 往来的显示：转来消息那一行、会话行首「谁开的」、派活工具行）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端落地方案》第 6 节的表；同键在别的字典里出现时英文必须一致（collab-cards.js 里 E 包也会用到「来自 {agent} ·「{title}」」「对方已处理」）。
export default {
  // —— 转来消息那一行的抬头（lib/collabRelayText.js）——
  '来自 {agent} ·「{title}」': 'From {agent} · “{title}”',
  // 来源会话没有标题时；也是会话行首「谁开的」标记的读屏文字
  '来自 {agent}': 'From {agent}',
  // 窄屏上抬头拆成「来自 {agent}」与这一段分开收缩（拼起来同上面整句）
  '·「{title}」': '· “{title}”',
  // 抬头后面的淡字：回执 / 回报
  '对方已处理': 'Handled by recipient',
  '已回报': 'Reported',
  // —— Antigravity 的派活工具行：开的不是 Claude 的会话时（lib/agy/logic.js）——
  '另开 {agent} 会话': 'Start a {agent} session',
  '在 {agent} 分页另开一个会话在后台处理，回报自动转回这里': 'Starts a session on the {agent} page that works in the background; its report comes back here',
  // —— Antigravity 设置 › Bridge 工具 › 会话协作（lib/agy/hub-tool-rows.js）——
  '另开 Claude、Antigravity、Codex 或 dimensio 的会话并行处理，回报自动转回当前会话，由 Antigravity 继续': 'Starts Claude, Antigravity, Codex or dimensio sessions to work in parallel; their reports come back to this conversation and Antigravity carries on',
};
