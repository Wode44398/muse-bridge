// 英文界面文案 · project-mode（Claude 分页运行档位里的「项目」：协调者只规划和派活，讨论串去做；src/runtime/project-mode.mjs）（键 = 中文原文，见 lib/i18n.js）
// 叫法对照官方：项目对话 = project conversation（协调者 coordinator），讨论串 = thread。
export default {
  // —— 运行档位芯片与菜单（PermissionModePicker）——
  '项目对话 · 讨论串权限模式：{mode}': 'Project conversation · thread permission mode: {mode}',
  '项目对话：仅负责规划与分派，由讨论串执行': 'Project conversation: plans and delegates only; threads do the work',
  '讨论串权限模式：{mode}': 'Thread permission mode: {mode}',
  '项目对话': 'Project conversation',
  // 插件登记的运行模式（src/runtime/claude-modes.mjs）：模式名与说明由插件自带英文（labelEn / descriptionEn），这里只有宿主自己的话
  '运行模式：{name}': 'Run mode: {name}',
  '插件未启用，此对话无法发送消息': 'The plugin is disabled, so this conversation can’t send messages',
  '讨论串权限': 'Thread permissions',
  '在新对话里选': 'Choose in a new conversation',

  // —— 侧栏 / 会话信息面板 / 讨论串卡 ——
  '有讨论串待处理': 'A thread is pending',
  '讨论串': 'Threads',
  '{n} 条讨论串': { one: '{n} thread', other: '{n} threads' },
  '{n} 条待处理': { one: '{n} pending', other: '{n} pending' },
  '{n} 条进行中': '{n} in progress',
  '{n} 条': { one: '{n} item', other: '{n} items' },
  '进行中': 'In progress',
  '在新讨论串中处理？': 'Start a thread for this?',

  // —— 第二期：会话信息面板的项目概览 / 项目说明 / 项目记忆，档位菜单的「转成项目」——
  '运行中 {n}/{max}': '{n}/{max} running',
  '待评审': 'Ready for review',
  '项目概览': 'Project overview',
  '本项目累计费用约 {total}（按 API 价格折算）：协调者 {coord}，讨论串 {threads}': 'This project has used about {total} at API prices: coordinator {coord}, threads {threads}',
  '约 {cost}（按 API 价格折算）': 'About {cost} at API prices',
  // 定时任务编辑页：以项目对话运行
  '项目 · 讨论串：{mode}': 'Project · threads: {mode}',
  '以项目对话运行': 'Run as a project conversation',
  '合并中': 'Landing',
  '在 GitHub 上打开拉取请求': 'Open the pull request on GitHub',
  '已解决': 'Resolved',
  '标为已解决': 'Mark resolved',
  '重新打开': 'Reopen',
  '暂无讨论串。请在输入框中向协调者描述任务。': 'No threads yet. Describe the task to the coordinator in the composer.',
  '项目说明': 'Project instructions',
  '本项目中协调者与所有讨论串需遵守的规则': 'Rules the coordinator and all threads in this project follow',
  '例如：所有改动都需附带单元测试；不要修改 legacy 目录': 'For example: every change needs a unit test; don’t touch the legacy folder',
  '项目记忆': 'Project memory',
  '协调者将在此记录需求、决策与你的偏好。': 'The coordinator keeps requirements, decisions, and your preferences here.',
  '（这篇是空的）': 'This note is empty',
  '此笔记为空': 'This note is empty',
  '确认删除': 'Tap again to delete',
  '保存失败，请重试': 'Couldn’t save. Try again.',
  '无法读取此记忆': 'Couldn’t read this memory',
  '转换为项目': 'Turn into project',
  '本轮结束后可转换': 'Available after this turn finishes',
  '转自原会话': 'From the original session',
  '把这段对话接着做成一个项目：先读原会话，告诉我你理解的目标、已经做到哪、打算怎么分讨论串，先别开讨论串。': 'Turn this conversation into a project: read the original session first, then tell me the goal as you understand it, how far it got, and how you’d split it into threads. Don’t start any threads yet.',

  // —— 设置 › Claude › 项目对话 ——
  '开讨论串前先问我': 'Ask before starting a thread',
  '开始讨论串前确认': 'Ask before starting a thread',
  '关闭时由协调者自行决定并直接开始；开启后每条讨论串开始前先弹出确认卡': 'When off, the coordinator starts threads on its own. When on, each thread waits on a card until you start it',
  '同时在跑的讨论串': 'Max concurrent threads',
  '讨论串并发上限': 'Max concurrent threads',
  '一个项目里最多几条讨论串同时干活，多出来的要等前面的停下': 'Maximum number of threads running at once in a project. Additional threads wait until one stops.',
  '单个项目中可同时运行的讨论串数量上限，超出的讨论串将排队等待。': 'Maximum number of threads running at once in a project. Additional threads wait until one stops.',
  '1 条': '1', '2 条': '2', '3 条': '3', '4 条': '4', '6 条': '6', '8 条': '8',
  '每天最多新开讨论串': 'Max new threads per day',
  '单日新建讨论串上限': 'Max new threads per day',
  '所有项目合计，防止协调者失控派活': 'Counted across all projects, to keep a coordinator from starting threads without limit.',
  '按所有项目合计，防止协调者无限制地创建讨论串。': 'Counted across all projects, to keep a coordinator from starting threads without limit.',
  '20 条': '20', '50 条': '50', '100 条': '100', '200 条': '200',
  // —— 项目概览 › 模型 ——
  '协调者': 'Coordinator',
  '默认（{name}）': 'Default ({name})',
  '按子 agent 调用策略分档': 'Tiered by the subagent dispatch policy',
  '由协调者按任务难度分配': 'Assigned by the coordinator based on task difficulty',
  // 桌面设置的搜索关键词
  '项目 讨论串 协调者 确认 project thread coordinator': 'project thread coordinator',
  '项目 讨论串 并行 并发 上限 project threads parallel': 'project threads parallel running',
  '项目 讨论串 上限 project threads limit': 'project threads limit per day',
  '低': 'Low',
  '高': 'High',
  '超高': 'Extra high',
  '最高': 'Max',
  // —— 服务端下发与运行时拼接的文案 ——
  'claude::恢复': 'Resume',
};
