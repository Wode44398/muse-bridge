// dimensio 英文界面文案 · hx-lib-shell：工具动词、厂商与问候、档位胶囊、停靠卡提示、通知、分屏、斜杠命令、任务状态、
// 设备名、附件、复制、会话引用、应用壳（App / Hero / ChatPane / DragLayer / ProjectDialog / Sheet）
//（键 = 中文原文，见 lib/i18n.ts）
export default {
  // ── components/brand/ThemeMark.svelte：点标志切明暗 ──
  "切换到浅色": "Switch to light",
  "切换到深色": "Switch to dark",
  // ── lib/icons.ts：工具动词（活动行、工具行共用）──
  "执行命令": "Run command",
  "读取文件": "Read file",
  "写入文件": "Write file",
  "编辑文件": "Edit file",
  "匹配文件": "Find files",
  "搜索内容": "Search files",
  "更新计划": "Update plan",
  "预览验证": "Verify preview",
  "操作浏览器": "Use browser",
  "读取页面": "Read page",
  "执行页面脚本": "Run JavaScript",
  "查看网络请求": "Inspect network requests",
  "抓取网页": "Fetch page",
  "联网搜索": "Web search",
  "委托子任务": "Delegate task",
  "编排工作流": "Run workflow",
  "提出问题": "Ask question",
  "写入记忆": "Save memory",
  "检索记忆": "Search memory",
  "载入技能": "Load skill",
  "提交计划": "Submit plan",
  "审计记忆": "Audit memory",
  "汇报目标": "Report on goal",
  "查看连接器": "Inspect connector",
  "调用连接器": "Call connector",

  // ── lib/theme.ts：厂商副标题、时段问候 ──
  "阿里云 · 通义": "Alibaba Cloud · Qwen",
  "智谱 · Z.ai": "Zhipu · Z.ai",
  "月之暗面": "Moonshot AI",
  "小米 · Xiaomi": "Xiaomi",
  "夜深了": "Up late?",
  "早上好": "Good morning",
  "中午好": "Good afternoon",
  "下午好": "Good afternoon",
  "晚上好": "Good evening",

  // ── lib/card-dock.ts：停靠在输入框上方的卡片 ──
  "发送后将拒绝此操作，并将此内容作为原因告知 agent": "Send to deny this step and tell the agent why",
  "发送后将以此内容回答上方问题": "Send to answer the question above with this message",
  "发送后将退回计划，并附上此修改意见": "Send to request changes to the plan with this feedback",
  "输入拒绝原因，或在卡片上批准…": "Type a reason to deny, or approve on the card…",
  "输入回答，或选择上方选项…": "Type your answer, or pick an option above…",
  "输入修改意见以退回，或在卡片上批准…": "Type feedback to request changes, or approve on the card…",
  "一项操作待批准": "An action awaiting approval",
  "一个问题待回复": "A question awaiting reply",
  "一份计划待批准": "A plan awaiting approval",
  "{what}，位于输入框上方": "{what}. It’s above the composer.",
  "{what}，停止输入后将显示在输入框上方": "{what}. It’ll appear above the composer when you stop typing.",
  "{what}，排在上一张卡片之后": "{what}. It’s queued after the previous card.",

  // ── lib/feed-units.ts：折叠行上的用时 ──
  "用时 {d}": "Worked for {d}",
  "用时 {d}（不含待处理时长 {w}）": "Worked for {d} (not counting {w} waiting for you)",
  // 紧凑用时走语境键：bridge 与 dimensio 的字典在 bridge 里合并成一份，plain「{n} 秒 / {n} 小时」在 bridge 是
  // 整写的 sec / hr（设置里的运行时长、播放器快进），同键会互相覆盖
  "dimensio::{n} 秒": "{n}s",
  "{n} 分": "{n}m",
  "{m} 分 {s} 秒": "{m}m {s}s",
  "dimensio::{n} 小时": "{n}h",
  "{h} 小时 {m} 分": "{h}h {m}m",

  // ── lib/mode-chip.ts：输入框左下的档位胶囊 ──
  "自主": "Auto",
  "只读": "Read-only",
  "计划": "Plan",
  "仅工作空间": "Workspace only",
  "+{n} 目录": { one: "+{n} folder", other: "+{n} folders" },
  "离开": "Away",
  "目标": "Goal",

  // ── lib/notify-policy.ts：系统通知 / 应用内提示 ──
  "dimensio · 待批准": "dimensio · Awaiting approval",
  "dimensio · 待回复": "dimensio · Awaiting reply",
  "dimensio · 计划待批准": "dimensio · Plan awaiting approval",
  "dimensio · 已完成": "dimensio · Completed",
  "{name}待批准（{tool}）": "{name}: awaiting approval ({tool})",
  "{name}待批准": "{name}: awaiting approval",
  "{name}待回复": "{name}: awaiting reply",
  "{name}的计划待批准": "{name}: plan awaiting approval",
  "{name}已完成": "{name}: completed",
  "「{title}」": "“{title}”",
  "一个对话": "A chat",

  // ── lib/split.ts：拖会话进正文区时幽灵下方的提示 ──
  "打开此对话": "Open this chat",
  "在左侧分屏打开": "Open in split view on the left",
  "在右侧分屏打开": "Open in split view on the right",
  "在左侧窗格打开": "Open in left pane",
  "在右侧窗格打开": "Open in right pane",
  "移至左侧窗格": "Move to left pane",
  "移至右侧窗格": "Move to right pane",

  // ── lib/slash.ts：/ 面板里的内置命令与技能包 ──
  "在当前项目中新建对话": "New chat in this project",
  "立即压缩：将较早的对话替换为摘要，并在当前会话中继续": "Compact now: replace earlier messages with a summary and continue here",
  "带摘要开新会话：为当前会话生成摘要并带入新会话，原会话保留": "New session with summary: carry a summary of this session into a new one; the original is kept",
  "将此消息设为目标：自动逐轮继续，直至达成": "Set this as a goal: keeps working turn after turn until it’s achieved",
  "<目标>": "<goal>",
  "技能包 · {n} 个技能，选择后由 agent 自行选用": {
    one: "Bundle · {n} skill · Select it to let the agent choose",
    other: "Bundle · {n} skills · Select it to let the agent choose",
  },

  // ── lib/tasks.ts：任务面板 / 工作流卡 / Agent 卡 ──
  "运行中": "Running",
  "已完成": "Completed",
  "失败": "Failed",
  "已停止": "Stopped",
  "工作流": "Workflow",
  "子 agent": "Subagent",

  // ── lib/client-id.ts：回执上「在哪台设备上定的」──
  "在手机上": "on your phone",
  "在平板上": "on your tablet",
  "在电脑上": "on your computer",
  "在{label}上": "on {label}",

  // ── 共用的状态词 ──
  "正在加载…": "Loading…",

  // ── lib/attach.svelte.ts：粘贴 / 拖入附件 ──
  "文件过多，仅添加前 {n} 个": "Too many files. Only the first {n} were added.",
  "{n} 个文件上传失败": { one: "Couldn’t upload {n} file", other: "Couldn’t upload {n} files" },

  // ── lib/copy-click.ts、lib/markdown.ts：代码块复制钮 ──
  "复制": "Copy",
  "已复制": "Copied",

  // ── lib/session-refs.ts：引用会话 ──
  "无法引用当前对话": "Can’t reference the current chat",
  "每条消息最多引用 {n} 个对话": {
    one: "A message can reference up to {n} chat",
    other: "A message can reference up to {n} chats",
  },

  // ── App.svelte：分栏手柄、抽屉、灯箱 ──
  "关闭侧栏": "Close sidebar",
  "查看大图": "View image",
  "关闭大图": "Close image",
  "大图": "Image",
  "关闭": "Close",

  // ── components/shell/Hero.svelte：空态首屏 ──
  "正在连接…": "Connecting…",
  "无法连接服务器，请检查连接设置": "Can’t reach the server. Check your connection settings.",
  "App 版本过旧，服务器已不再支持，请更新到最新版": "This app version is no longer supported by the server. Update to the latest version.",
  "App 版本过旧，服务端已不再支持，请更新到最新版": "This app version is no longer supported by the server. Update to the latest version.",
  "服务器版本较旧，部分功能可能无法使用，请更新服务器": "The server is out of date, so some features may not work. Update the server.",
  "服务端版本较旧，部分功能可能无法使用，请更新服务端": "The server is out of date, so some features may not work. Update the server.",
  "请先在设置中填写 {name} 的 API Key": "Add your {name} API key in Settings first",
  "请先在模型中心添加 {name} 服务": "Add a {name} provider in Model Hub first",

  // ── components/shell/ChatPane.svelte：分屏每一格的读屏名 ──
  "窗格 {n}：{title}": "Pane {n}: {title}",
  "窗格 {n}：{title}（当前）": "Pane {n}: {title} (current)",
  "新对话": "New chat",

  // ── components/shell/DragLayer.svelte ──
  "（空会话）": "(Empty session)",

  // ── components/shell/ProjectDialog.svelte：新建项目（兜底目录选择器）──
  "导入失败：{reason}": "Couldn’t import: {reason}",
  "新建项目": "New project",
  "此文件夹内没有子文件夹": "This folder has no subfolders",
  "取消": "Cancel",
  "创建中…": "Creating…",
  "使用此文件夹": "Use this folder",

  // ── components/ui/Sheet.svelte ──
  "返回": "Back",
  // —— 服务端下发与运行时拼接的文案 ——
  "dimensio::离开": "Away",
};
