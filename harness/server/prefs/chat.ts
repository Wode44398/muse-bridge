// 稍后发送、AI 标题、归档、输入建议、通知的偏好项（登记格式见 ../prefs.ts）。键名与 bridge 里 Claude 的同名设置一致。
import type { PrefSpec } from "../prefs.ts";

export const CHAT_PREFS: PrefSpec[] = [
  // —— 对话 ——
  {
    key: "promptSuggestions",
    type: "bool",
    default: true,
    group: "chat",
    label: "输入建议",
    desc: "每次回复完猜你接下来想说的话，输入框空着时以灰字显示，按 Tab 填入；每条建议多一次便宜模型的请求",
  },
  {
    key: "aiTitles",
    type: "bool",
    default: true,
    group: "chat",
    label: "AI 起标题",
    desc: "第一轮回复后用便宜模型给对话起个短标题；你手动改过的标题不会被覆盖",
  },
  // 离开模式（会话级开关，在右上角运行设置里开）下，要你点头的卡怎么落定。问答卡不受影响：恒按合理默认继续并写明假设
  {
    key: "awayDecision",
    type: "enum",
    default: "deny",
    group: "chat",
    label: "离开模式下的批准请求",
    desc: "离开模式开启时，需要批准的调用和待审的计划如何处理。默认不同意：调用直接拒绝、计划保留待审；默认同意：调用直接放行、计划直接批准并开始执行（「从不允许」的规则仍然生效）",
    options: [
      { value: "deny", label: "默认不同意" },
      { value: "approve", label: "默认同意" },
    ],
  },
  // —— 会话管理 ——
  {
    key: "autoArchiveDays",
    type: "enum",
    default: "0",
    group: "sessions",
    label: "归档不活跃的会话",
    desc: "运行中、有待处理事项或有排队消息的会话不会被归档；取消过归档的会话之后不再自动归档",
    options: [
      { value: "0", label: "从不" },
      { value: "1", label: "1 天" },
      { value: "2", label: "2 天" },
      { value: "7", label: "7 天" },
      { value: "14", label: "14 天" },
      { value: "30", label: "30 天" },
    ],
  },
  // 快照对话清理（quick-prune.ts）：与 bridge Claude 分页的「清理临时对话」同一套选项，各管各的。
  // 默认从不清理——快照以前一直是只藏不删，升级不该替用户删东西
  {
    key: "quickRetention",
    type: "enum",
    default: "never",
    group: "sessions",
    label: "清理快照对话",
    desc: "以前的快照对话怎么清理。清理的先移进回收站，30 天后才永久删除；存为工作空间的不受影响",
    options: [
      { value: "ttl30", label: "30 天没动的" },
      { value: "max10", label: "只留最近 10 条" },
      { value: "max20", label: "只留最近 20 条" },
      { value: "max50", label: "只留最近 50 条" },
      { value: "max100", label: "只留最近 100 条" },
      { value: "never", label: "从不清理" },
    ],
  },
  // —— 通知 ——
  { key: "notifyPermission", type: "bool", default: true, group: "notify", label: "权限请求", desc: "dimensio 有操作待批准或有计划待审时" },
  { key: "notifyQuestion", type: "bool", default: true, group: "notify", label: "提问", desc: "dimensio 有问题待回复时" },
  { key: "notifyTaskComplete", type: "bool", default: true, group: "notify", label: "任务完成", desc: "一轮完成或因出错停止时（手动停止的不提醒）" },
];
