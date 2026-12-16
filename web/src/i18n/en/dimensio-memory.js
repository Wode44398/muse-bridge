// 英文界面文案 · dimensio-memory：工作台「记忆」卡看 dimensio 的记忆（来源切换、四类分枝、详情与治理动作）（键 = 中文原文，见 lib/i18n.js）
// 与 dimensio 自己记忆面板的同名键一字不差（harness/web/src/i18n/en/hx-memory.ts）。
export default {
  '记忆来源': 'Memory source',
  '全局记忆': 'Global memory',
  '这个项目还没有 dimensio 记忆': 'No dimensio memory in this project yet',
  'dimensio 记下第一条后，这里会出现': 'It shows up here once dimensio saves its first memory',
  '已隔离': 'Quarantined',
  '生效': 'Active',
  '已退场': 'Retired',
  '做法': 'Practice',
  '参考': 'Reference',
  '保存并确认': 'Save and confirm',
  '确认并生效': 'Confirm and activate',
  '驳回': 'Reject',
  '重新确认并生效': 'Reconfirm and activate',
  '全局记忆已达长度上限。请先驳回或删除一条旧记忆，再确认此条。':
    'Global memory is full. Reject or delete an older memory, then confirm this one.',
  '已生效，并替换原有记忆': 'Now active. Replaced the previous memory.',
  '已生效，将用于后续对话': 'Now active. Future chats will use it.',
  '已驳回，模型将不再使用或重复保存此记忆': 'Rejected. The model won’t use it again or save the same memory.',
  '已撤销驳回并移回「待确认」': 'Rejection undone. Moved back to “Pending”.',
  '你已于 {date} 驳回此记忆：{reason}': 'You rejected this on {date}: {reason}',
  '你已于 {date} 驳回此记忆。': 'You rejected this on {date}.',
  '已被「{id}」替代。': 'Superseded by “{id}”.',
  '一句话说明': 'Description',
  '正文': 'Body',
  '证据': 'Evidence',
  '挂靠文件': 'Linked file',
  '适用范围': 'Scope',
  '同一主题已有生效的「{titles}」。': {
    one: 'Another memory on this topic is already active: “{titles}”.',
    other: 'Other memories on this topic are already active: “{titles}”.',
  },
  '暂不替换': 'Not now',
  '替换原有记忆': 'Replace existing',
  '请先驳回或删除多余的记忆，再确认此条。': 'Reject or delete the extra ones first, then confirm this one.',
  '驳回原因（可选，模型可见）': 'Reason for rejecting (optional, visible to the model)',
  '取消编辑': 'Cancel editing',
  '撤销驳回': 'Undo reject',
};
