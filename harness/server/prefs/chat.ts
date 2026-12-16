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
    desc: "每次回复后预测你可能输入的内容，在输入框为空时以灰色文字显示，按 Tab 填入。每条建议会额外调用一次低成本模型。",
  },
  {
    key: "aiTitles",
    type: "bool",
    default: true,
    group: "chat",
    label: "AI 起标题",
    desc: "首轮回复后由低成本模型生成简短标题；手动修改过的标题不会被覆盖。",
  },
  // 离开模式（会话级开关，在右上角运行设置里开）下，要你点头的卡怎么落定。问答卡不受影响：恒按合理默认继续并写明假设
  {
    key: "awayDecision",
    type: "enum",
    default: "deny",
    group: "chat",
    label: "离开模式下的批准请求",
    desc: "离开模式开启时，需要批准的调用与待审计划的处理方式。默认拒绝：拒绝调用，计划保留待审；默认批准：放行调用，批准计划并开始执行（「从不允许」规则仍然生效）。",
    options: [
      { value: "deny", label: "默认拒绝" },
      { value: "approve", label: "默认批准" },
    ],
  },
  // —— 会话管理 ——
  {
    key: "autoArchiveDays",
    type: "enum",
    default: "0",
    group: "sessions",
    label: "归档不活跃的会话",
    desc: "运行中、有待处理事项或有排队消息的会话不会被归档；取消过归档的会话不再自动归档。",
    options: [
      { value: "0", label: "从不" },
      { value: "1", label: "1 天" },
      { value: "2", label: "2 天" },
      { value: "7", label: "7 天" },
      { value: "14", label: "14 天" },
      { value: "30", label: "30 天" },
    ],
  },
  // 临时对话（原「快照对话」）清理（quick-prune.ts）：与 bridge Claude 分页的「清理临时对话」同一套选项，各管各的。
  // 默认从不清理——快照以前一直是只藏不删，升级不该替用户删东西
  {
    key: "quickRetention",
    type: "enum",
    default: "never",
    group: "sessions",
    label: "清理临时对话",
    desc: "清理后先移入回收站，30 天后永久删除；已存为工作空间的不受影响。",
    options: [
      { value: "ttl30", label: "30 天无活动" },
      { value: "max10", label: "仅保留最近 10 条" },
      { value: "max20", label: "仅保留最近 20 条" },
      { value: "max50", label: "仅保留最近 50 条" },
      { value: "max100", label: "仅保留最近 100 条" },
      { value: "never", label: "从不清理" },
    ],
  },
  // —— 通知 ——
  { key: "notifyPermission", type: "bool", default: true, group: "notify", label: "权限请求", desc: "dimensio 有操作待批准或有计划待审时" },
  { key: "notifyQuestion", type: "bool", default: true, group: "notify", label: "提问", desc: "dimensio 有问题待回复时" },
  { key: "notifyTaskComplete", type: "bool", default: true, group: "notify", label: "任务完成", desc: "一轮完成或因错误停止时（手动停止时不通知）" },
];
