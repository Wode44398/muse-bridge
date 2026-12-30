// Codex 分页：模型选择器与强度滑杆、上下文与额度卡、权限 / 项目 / 账号菜单。
export default {
  // 模型与强度
  '模型与强度': 'Model and effort',
  '强度': 'Effort',
  'Fast：同样的模型更快出结果，用量消耗更多': 'Fast: same model, faster results, uses more of your limits',
  '此模型仅有一档强度': 'This model has a single effort level',
  '请先选择模型': 'Select a model first',
  '账号池 · {n} 个账号': '{n} accounts in pool',
  '搜索模型或服务': 'Search models or services',
  '还有 {n} 个': '{n} more',
  '尚未获取模型目录': 'Model catalog not loaded yet',
  '管理模型中心…': 'Manage Model Hub…',

  // 上下文与额度
  '上下文与额度': 'Context and limits',
  '已用 {used} · 共 {total}': '{used} used · {total} total',
  '已用 {used}': '{used} used',
  '已释放 {n}': '{n} freed',
  '压缩失败，请稍后重试': 'Couldn’t compact. Try again later.',
  '正在压缩上下文…': 'Compacting context…',
  '已压缩': 'Compacted',
  '压缩上下文': 'Compact context',
  '暂无上下文用量数据，完成一轮对话后显示。': 'No context usage yet. It appears after a turn completes.',
  '暂时无法获取上下文占用。': 'Context usage is unavailable right now.',
  '预计占用 {used} · 共 {total}': 'Est. {used} used · {total} total',
  '切换账号': 'Switch account',
  '正在读取额度…': 'Loading limits…',
  '暂时无法获取此账号的额度。': 'Limits for this account are unavailable right now.',
  '该账号的 Codex 尚未启动，完成一轮对话后可查看。': 'Codex hasn’t started for this account yet. Check back after a turn.',
  '剩余': 'Left',
  '以上为上次获取的数据，可能不是最新。': 'Showing the last known values; they may be out of date.',
  '即将重置': 'Resets soon',
  '{w} {hm} 重置': 'Resets {w} {hm}',
  '{mo} 月 {d} 日重置': 'Resets {mo}/{d}',

  // 权限
  '每次询问': 'Ask every time',
  '只读；修改文件或执行命令前需确认': 'Read-only; asks before editing files or running commands',
  '工作区内自动': 'Auto in workspace',
  '可在项目内自由修改文件和执行命令；联网或访问项目外内容前需确认': 'Edits files and runs commands freely in the project; asks before network access or anything outside it',
  '完全访问': 'Full access',
  '无需确认，不限制网络访问': 'Never asks, no network restrictions',

  // 项目
  '搜索项目': 'Search projects',
  '没有匹配的项目': 'No matching projects',
  '暂无项目': 'No projects yet',
  '添加项目…': 'Add project…',

  // 账号
  '5 小时剩余 {n}%': '5h: {n}% left',
  '每周剩余 {n}%': 'Weekly: {n}% left',
  'Codex 设置': 'Codex settings',
  '返回 Bridge 主页': 'Back to Bridge home',
  // —— 服务端下发与运行时拼接的文案 ——
  '用量后缀::剩余': 'left',
};
