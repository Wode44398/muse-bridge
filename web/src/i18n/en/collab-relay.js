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
  '新建 {agent} 会话': 'New {agent} session',
  '将在 {agent} 分页新建会话并在后台处理，完成后自动向当前会话汇报。': 'Starts a session on the {agent} page that works in the background and reports back to this session',
  // —— Antigravity 设置 › Bridge 工具 › 会话协作（lib/agy/hub-tool-rows.js）——
};
