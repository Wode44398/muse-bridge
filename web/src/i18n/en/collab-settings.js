// 英文界面文案 · collab-settings（设置 ›「协作」：全局上限、各 agent 擅长、各协作空间的设置，components/settings/collab/）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端落地方案》第 6 节的表；同键在别的字典里出现时英文必须一致。
export default {
  // —— 分区与页面 ——
  '协作': 'Collaboration',
  '{n} 个协作空间': { one: '{n} collaboration space', other: '{n} collaboration spaces' },
  '协作空间': 'Collaboration space',
  '关闭协作': 'Turn off collaboration',
  '参与的 agent': 'Participating agents',
  '派发前确认': 'Confirm before dispatching',
  '协作调试': 'Collaboration debugging',
  // 12-13 改版：列表页只调设置（设为 / 取消协作空间在四个分页侧栏的文件夹菜单里）
  '各 agent 专长': 'Agent strengths',
  '适合的任务': 'Suited for',
  '未设置': 'Not set',
  '在任一分页侧栏中右键点击或长按文件夹，选择「设为协作空间」。': 'Right-click or press and hold a folder in any page’s sidebar, then choose “Make collaboration space”.',
  '此文件夹已不再是协作空间': 'This folder is no longer a collaboration space',
  '如需重新设置，请在任一分页侧栏中右键点击或长按该文件夹，选择「设为协作空间」。': 'To set it up again, right-click or press and hold the folder in any page’s sidebar, then choose “Make collaboration space”.',
  // 列表行上的小标签：派发前确认 / 协作调试 / 单独设了上限（「派发前确认」「协作调试」沿用详情页那两行的词条）
  '单独上限': 'Own limits',
  '调试 反馈 问题': 'debug feedback issues',
  // —— 上限（四项的名字照术语表）——
  '上限': 'Limits',
  '同时运行的会话': 'Concurrent sessions',
  '单个会话可派出的会话': 'Sessions per parent',
  '连续自动轮次': 'Consecutive automatic turns',
  '派发层数': 'Dispatch depth',
  '{n}（默认）': '{n} (default)',
  // 12-13：每项多一档「不限」；全局上限（列表页顶上）与「跟随全局」
  '不限': 'No limit',
  '{n}（全局）': '{n} (global)',
  '全局': 'Global',
  '全局上限': 'Global limits',
  '已单独设置': 'Set for this space',
  '跟随全局': 'Follow global',
  '全部跟随全局': 'Follow global for all',
  // —— 记忆目录 ——
  '记忆目录': 'Memory folder',
  '恢复自动判定': 'Detect automatically',
  '待确定': 'Pending',
  '无法自动确定': 'Can’t be detected automatically',
  '手动指定': 'Set manually',
  '沿用原有设置': 'Carried over from earlier settings',
  'Claude 设置中的记忆目录': 'Memory folder from Claude settings',
  'Claude 记忆目录': 'Claude memory folder',
  '协作空间内的 memory 文件夹': '“memory” folder in the collaboration space',
  '默认位置已被其他文件占用，或项目设置指向协作空间以外的目录。请选择文件夹。': 'The default location is occupied by other files, or the project settings point outside the collaboration space. Choose a folder.',
  '该目录的实际位置在你的工作空间之外。请选择工作空间内的文件夹。': 'This folder actually resides outside your workspace. Choose a folder inside your workspace.',
  '选择记忆目录': 'Choose memory folder',
  // —— 关闭协作的确认 ——
  '关闭「{name}」的协作？': 'Turn off collaboration for “{name}”?',
  '参与的 agent、上限与记忆目录的设置将一并清除，记忆文件保留。': 'Participating agents, limits, and the memory folder setting will be cleared. Memory files are kept.',
  // —— 服务端拒绝时写在那一行上的说明 ——
  '所选文件夹不在你的工作空间内': 'The selected folder is outside your workspace',
  '不可使用系统目录': 'System folders can’t be used',
  '不可使用数据目录': 'The data folder can’t be used',
  '不可使用磁盘根目录': 'A drive root can’t be used',
  '不可使用网络路径': 'Network paths can’t be used',
  '不可使用协作空间本身或其上级目录': 'The collaboration space itself or its parent folders can’t be used',
  '不可使用主目录、整个工作空间或其上级目录': 'The home folder, the whole workspace, or their parent folders can’t be used',
  '文件夹不存在': 'Folder not found',
  '所选项目不是文件夹': 'The selection isn’t a folder',
  '超出可选范围': 'Out of range',
  '最多 {n} 字': { one: 'Up to {n} character', other: 'Up to {n} characters' },
  '协作空间数量已达上限': 'Collaboration space limit reached',
  '无修改权限': 'No permission to change this',
  // 认不出的拒绝：不放服务端原话，只带状态码
  '保存失败（{code}）': 'Couldn’t save ({code})',
  '读取失败（{code}）': 'Couldn’t load ({code})',
  // —— 设置搜索的同义词（不显示）——
  '协作空间 跨 agent 派发 共用记忆 collaboration': 'collaboration space cross-agent dispatch shared memory',
  '协作 跨 agent 派发 共用记忆 collaboration': 'collaboration cross-agent dispatch shared memory',
  '擅长 专长 分工 适合的任务': 'strengths expertise roles suited tasks',
  '确认 派发': 'confirm dispatch',
  '共用记忆 memory': 'shared memory',
  // —— 服务端下发与运行时拼接的文案 ——
  '此身份没有数据目录': 'This identity has no data folder',
};
