// 英文界面文案 · collab-cards（全 agent 协作：Claude 分页里跨 agent 往来的卡片与行——会话消息卡、「已开始」卡、工具行、侧栏）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端落地方案》第 6 节的表；同键在别的字典里出现时英文必须一致。Agent 的专名（Claude、Codex、Antigravity、dimensio）不进词条。
// 这一份只归 E 包（Claude 分页）；agy / Codex 两页的往来用它们自己的词条文件。
export default {
  // —— 会话消息卡（SessionMsgCard）：回执的卡头 ——
  '对方已处理': 'Handled by recipient',
  // 别家来信卡头右端的按钮（同键见 extensions-routines.js）
  '打开会话': 'Open session',
};
