// Codex 分页外框：窄栏、侧栏、顶栏、线程菜单、标题栏、首页，以及窄栏里的定时任务 / 插件与技能 / 产物三页。
export default {
  // —— 首页 ——
  '你想让我们在 {project} 中构建什么？': 'What should we build in {project}?',
  '选择一个项目': 'choose a project',

  // —— 窄栏 ——
  'Codex 导航': 'Codex navigation',
  '线程': 'Threads',
  '插件与技能': 'Plugins & skills',
  '产物': 'Generated files',
  '账号与额度': 'Account & usage',

  // —— 侧栏 ——
  '搜索线程': 'Search threads',
  '搜索线程（Ctrl+K）': 'Search threads (Ctrl+K)',
  '收起侧栏（Ctrl+B）': 'Collapse sidebar (Ctrl+B)',
  '添加项目': 'Add project',
  '在 {name} 中新建线程': 'New thread in {name}',
  '未找到相关线程': 'No matching threads',
  '暂无项目。添加项目后即可开始使用 Codex。': 'No projects yet. Add a project to start using Codex.',
  '{n} 周': { one: '{n} week', other: '{n} weeks' },
  '线程名称': 'Thread name',

  // —— 顶栏 / 标题栏 ——
  '线程列表': 'Thread list',
  '返回线程': 'Back to threads',
  '线程操作': 'Thread actions',
  '查看更改': 'View changes',
  '显示 / 隐藏侧栏（Ctrl+B）': 'Show / hide sidebar (Ctrl+B)',
  '显示 / 隐藏侧栏': 'Show / hide sidebar',
  '上一个线程': 'Previous thread',
  '下一个线程': 'Next thread',

  // —— 线程菜单 ——
  '正在分叉…': 'Forking…',
  '分叉失败': 'Couldn’t fork',
  '复制线程 ID': 'Copy thread ID',
  '无法复制到剪贴板：{id}': 'Couldn’t copy to the clipboard: {id}',
  '在终端中继续': 'Continue in terminal',
  '正在打开终端…': 'Opening terminal…',
  '已复制命令': 'Command copied',
  '终端未连接，请手动运行：{cmd}': 'The terminal isn’t connected. Run this command manually: {cmd}',
  '正在归档…': 'Archiving…',
  '归档失败': 'Couldn’t archive',
  '正在删除…': 'Deleting…',
  '删除失败': 'Couldn’t delete',
  '此线程正在运行，请停止后再删除': 'This thread is still running. Stop it before deleting.',
  '此线程的记录将从服务器删除。此操作无法撤销。': 'The thread’s history will be removed from the server. This can’t be undone.',

  // —— 定时任务 ——
  '打开定时任务': 'Open routines',
  'Codex 项目': 'Codex projects',
  '下次 {when}': 'Next {when}',
  '启用「{name}」失败：{why}': 'Couldn’t enable “{name}”: {why}',
  '暂停「{name}」失败：{why}': 'Couldn’t pause “{name}”: {why}',
  '此服务器已停用定时任务。': 'Routines are disabled on this server.',
  '定时任务读取失败': 'Couldn’t load routines',
  '暂无定时任务': 'No routines',
  '可在「定时任务」页面新建。': 'Create one on the Routines page.',
  '定时任务目前由 Claude 或 dimensio 执行，暂不支持 Codex。': 'Routines currently run on Claude or dimensio. Codex isn’t supported yet.',

  // —— 插件与技能 ——
  '管理扩展': 'Manage extensions',
  'Bridge 工具': 'Bridge tools',
  'bridge 操作': 'Bridge actions',
  'Bridge 操作': 'Bridge actions',
  '查阅项目手册，调用 Bridge 的各项操作': 'Read the project handbook and use Bridge actions',
  '打开网页、点击与截图，画面实时显示在工作区': 'Open pages, click, and take screenshots, with a live view in the side panel',
  '与工作区中的终端共用同一会话': 'Shares a session with the terminal in the side panel',
  '查看你当前浏览的内容、为你打开文件、截取当前画面': 'See what you’re viewing, open files for you, and capture your screen',
  '可视化': 'Visualize',
  '在回复中绘制图表与流程图': 'Draw charts and diagrams in replies',
  '操作电脑': 'Control computer',
  '查看屏幕、点击、执行命令、读写文件。需在该电脑的客户端中授权。': 'See the screen, click, run commands, and read and write files. Requires approval in the client on that computer.',
  '查看拉取请求与检查、合并基线分支、自动修复与自动合并': 'View pull requests and checks, merge the base branch, auto-fix, and auto-merge',
  '启动 Claude 子会话并行处理任务，并接收其汇报': 'Start Claude sub-sessions to work in parallel and collect their reports',
  '同一项目内各线程共用的记忆': 'Memory shared by the threads in a project',
  '读写手机上已授权的文件夹，仅限从手机 App 发起的轮次': 'Read and write authorized folders on your phone, only in turns sent from the phone app',
  '打开应用、查看画面、点击与输入，以及剪贴板、通知与短信': 'Open apps, view the screen, tap and type, plus clipboard, notifications, and SMS',
  '开着': 'Enabled',
  '已启用': 'Enabled',
  '已停用': 'Disabled',
  '仅管理员': 'Admins only',
  '取决于账号权限': 'Depends on account',
  'MCP 连接器': 'MCP connectors',
  'MCP 连接器与技能': 'MCP connectors & skills',
  '扩展列表读取失败': 'Couldn’t load extensions',
  '此扩展已停用': 'This extension is disabled',
  '远程连接器：Codex 仅支持本地（stdio）连接器': 'Remote connector: Codex only supports local (stdio) connectors',
  '更新「{name}」失败：{why}': 'Couldn’t update “{name}”: {why}',
  '请重试': 'Try again',
  '对 Codex 启用': 'Enable for Codex',
  '对 Codex 停用': 'Disable for Codex',
  '暂无连接器': 'No connectors yet',
  '在扩展中心添加本地连接器后，可在此处对 Codex 启用。': 'Add a local connector in Extensions to enable it for Codex here.',
  '暂无技能': 'No skills yet',
  '在扩展中心上传或安装技能后，可在此处对 Codex 启用。': 'Upload or install a skill in Extensions to enable it for Codex here.',
  '仅限管理员的 Codex 线程': 'Admin Codex threads only',

  // —— 产物 ——
  '正在读取最近的线程…': 'Loading recent threads…',
  '暂无产物': 'No generated files yet',
  '打开线程': 'Open thread',
  '{n} 个线程的记录读取失败，请点击「刷新」重试。': { one: 'Couldn’t load {n} thread. Tap “Refresh” to try again.', other: 'Couldn’t load {n} threads. Tap “Refresh” to try again.' },

  // —— 侧栏项目行的菜单、就地改名、拖动排序（ProjectRowMenu.svelte、Sidebar.svelte）——
  '项目操作': 'Project options',
  '历史线程': 'Thread history',
  '{n} 条线程': { one: '{n} thread', other: '{n} threads' },
  '此分组仅包含历史线程。全部归档后，分组将从侧栏消失。': 'This group contains past threads only. Archiving all of them removes the group from the sidebar.',
  '项目名称': 'Project name',
  '复制路径': 'Copy path',
  '未能写入剪贴板：{text}': 'Couldn’t copy to the clipboard: {text}',
  '归档全部线程': 'Archive all threads',
  '归档「{name}」里的全部线程？': 'Archive all threads in “{name}”?',
  '正在运行的线程不受影响。已归档的线程可在「设置 › Codex」中恢复。': 'Running threads aren’t affected. Archived threads can be restored in Settings → Codex.',
  '{n} 条线程未能归档': { one: '{n} thread couldn’t be archived', other: '{n} threads couldn’t be archived' },
  '{n} 条线程正在运行，未归档': { one: '{n} thread is running and wasn’t archived', other: '{n} threads are running and weren’t archived' },
  '移除项目': 'Remove project',
  '从侧栏移除「{name}」？': 'Remove “{name}” from the sidebar?',
  '文件夹与线程记录将保留，此项目的 {n} 条线程仍显示在侧栏中，可继续对话。重新添加该文件夹后，线程将重新归入此项目。': { one: 'The folder and thread history are kept. The {n} thread in this project stays in the sidebar and can still be continued. Add the folder again to move it back under the project.', other: 'The folder and thread history are kept. The {n} threads in this project stay in the sidebar and can still be continued. Add the folder again to move them back under the project.' },
  '搜索时无法调整顺序': 'Can’t reorder while searching',
  '文件夹将保留，之后可重新添加。': 'The folder is kept. You can add it again later.',
  '移除项目失败': 'Couldn’t remove the project',
  '重命名失败': 'Couldn’t rename',
  '保存项目顺序失败': 'Couldn’t save project order',
  '引用的对话 · {n} 条': { one: 'Referenced chat · {n} message', other: 'Referenced chat · {n} messages' },
};
