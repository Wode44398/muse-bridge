// dimensio 英文界面文案 · hx-composer：输入框、档位 / 型号菜单、附件、目标、斜杠面板、插话托盘、计划条（键 = 中文原文，见 lib/i18n.ts）
export default {
  // ── Composer：输入框本体 ──
  "描述目标，未达成时将自动继续下一轮": "Describe the goal. The agent keeps going until it’s met.",
  "运行中，可输入插话，agent 将在下一步读取": "Running. Type to steer; the agent reads it at the next step.",
  "描述任务": "Describe a task…",
  "连接中…": "Connecting…",
  "正在连接…": "Connecting…",
  "思考": "Thinking",
  "模型：{model}，思考深度：{effort}": "Model: {model}, effort: {effort}",
  "模型：{model}": "Model: {model}",
  "引用此对话": "Reference this chat",
  "引用文件夹「{name}」": "Reference folder “{name}”",
  "已引用文件夹「{name}」": "Referenced folder “{name}”",
  "此文件夹已被引用": "This folder is already referenced",
  "改为插话": "Steer instead",
  "输入消息": "Message",
  "添加文件": "Add files",
  "模型与思考深度": "Model and effort",
  "回应卡片": "Respond to card",
  "插话": "Steer",
  "发送": "Send",
  "插话：agent 将在下一步读取": "Steer: the agent reads this at the next step",

  // ── 上下文面板里的运行设置（RunSettings / RunButton，11-07 起替代输入框上的档位 / 电脑 / 本机胶囊）──
  "上下文与运行设置": "Context and run settings",
  "运行设置": "Run settings",
  "运行设置：{mode}": "Run settings: {mode}",
  "运行设置：运行档位、访问范围与运行环境": "Run settings: mode, access, and environment",
  "运行档位": "Mode",
  "运行环境": "Environment",
  "本机模型": "Local model",
  "直接执行。可通过规则将个别高风险调用设为「总是询问」。": "Runs without asking. Rules can set specific high-risk calls to “Always ask”.",
  "只读": "Read-only",
  "仅允许读取类工具，写入文件与执行命令均被拒绝。": "Allows only read tools. Writing files and running commands are always denied.",
  "先以只读方式调研并提交计划，经你批准后切换为自主执行并开始工作。": "Researches read-only and submits a plan. Switches to Auto and starts once you approve.",
  "所有工具调用直接执行，不请求批准；可读写整台电脑，包括密钥文件。请谨慎使用。":
    "Every tool call runs without asking, with read and write access to the whole computer, including secret files. Use with care.",
  "目标模式": "Goal mode",
  "访问范围": "Access",
  "整机可访问": "Full access",
  "可通过绝对路径读写工作空间以外的文件，密钥文件始终禁止访问。": "Can read and write files outside the workspace by absolute path. Secret files are always blocked.",
  "仅工作空间": "Workspace only",
  "本会话可只读访问以下工作空间以外的文件夹": "This session has read-only access to these folders outside the workspace",
  "撤销此文件夹的读取权限": "Revoke access to this folder",
  "撤销读取权限": "Revoke access",
  "离开模式": "Away mode",
  "开启时，提问将按合理默认值继续并注明假设，需要批准的调用将被允许，计划将自动批准并开始执行。发送新消息后自动关闭。":
    "When on, questions proceed with reasonable defaults and stated assumptions, calls that need approval go ahead, and plans are approved and started. Turns off when you send a new message.",

  // ── ModelMenu：型号 / 思考深度 / 切换模型服务 ──
  "模型": "Model",
  "思考深度": "Effort",
  "速度": "Speed",
  "开关::开启": "On",
  "开关::关闭": "Off",
  "切换模型服务…": "Switch provider…",
  "当前任务将在后台继续运行，切换后开启新对话": "The current task keeps running in the background. Switching starts a new chat.",
  "切换后开启新对话，历史会话仍使用原服务": "Switching starts a new chat. Past sessions keep their own provider.",

  // ── 共用的状态词 ──
  "处理中…": "Working…",

  // ── AttachSheet / AttachChips / 输入框拖放：附件 ──
  "从设备上传": "Upload from device",
  "工作空间": "Workspace",
  "{n} 个文件上传失败": { one: "Couldn’t upload {n} file", other: "Couldn’t upload {n} files" },
  "添加（{n}）": "Add ({n})",
  "添加": "Add",
  "添加方式": "Add from",
  "照片和视频": "Photos & videos",
  "选择文件": "Choose file",
  "选择文件夹": "Choose folder",
  "正在上传…": "Uploading…",
  "完成": "Done",
  "上传进度": "Upload progress",
  "失败：{names}": "Failed: {names}",
  "位置": "Location",
  "选择 {name}": "Select {name}",
  "此文件夹为空": "This folder is empty",
  "列表过长，已截断": "List truncated",
  "（空会话）": "(Empty session)",
  "移除附件": "Remove attachment",
  "移除": "Remove",
  "引用对话：{title}": "Referenced chat: {title}",
  "移除引用": "Remove reference",
  "上传中 {n} 个…": { one: "Uploading {n} file…", other: "Uploading {n} files…" },
  "松开，添加为附件": "Drop to attach",
  "文件夹": "Folder",
  "引用对话": "Referenced chat",
  "引用 {agent} 对话": "Referenced {agent} chat",
  "正在上传… {done}/{total}": "Uploading… {done}/{total}",

  // ── ColdHint：缓存变冷提示 ──
  "距上次请求已 {min} 分钟，缓存可能已失效。此对话约 {tokens} token，下一条消息将按全价重新读取。": {
    one: "It’s been {min} minute since the last request, so the prompt cache has likely expired. This chat is about {tokens} tokens, and the next message will re-read it at full price.",
    other: "It’s been {min} minutes since the last request, so the prompt cache has likely expired. This chat is about {tokens} tokens, and the next message will re-read it at full price.",
  },
  "正在压缩…": "Compacting…",
  "立即压缩": "Compact now",
  "正在生成摘要…": "Generating summary…",
  "带摘要开新会话": "New session with summary",
  "知道了": "Got it",
  "本会话不再提示": "Don’t show again in this session",

  // ── GoalBar / GoalOptions：目标 ──
  "目标 · 第 {round} 轮": "Goal · Turn {round}",
  "目标已达成": "Goal achieved",
  "目标已暂停": "Goal paused",
  "验证": "Verify",
  "暂停": "Pause",
  "结束": "End",
  "继续": "Continue",
  "dimensio::收起": "Dismiss",
  "验证命令": "Verify command",
  "可选，例如：npm test": "Optional, e.g. npm test",
  "最多 {n} 轮": { one: "Up to {n} turn", other: "Up to {n} turns" },

  // ── SlashPalette：斜杠面板 ──
  "内置": "Built-in",
  "{n} 个技能": { one: "{n} skill", other: "{n} skills" },
  "命令": "Command",
  "斜杠命令": "Slash commands",
  "没有匹配的命令或技能，将作为普通消息发送。": "No matching commands or skills. It’ll be sent as a regular message.",

  // ── SteerTray：待送达的插话 ──
  "待送达的插话": "Queued messages",
  "撤回": "Unsend",
  "立即中断并发送": "Send now",

  // ── PreviewPill / TodoStrip ──
  "在工作区浏览器中打开 {url}": "Open {url} in the side panel browser",
  "打开工作区浏览器": "Open browser in side panel",
  "实时预览": "Live preview",
  "Agent 浏览器": "Agent browser",
  "计划": "Plan",
  "全权": "Bypass",
  "正在进行：{task}": "In progress: {task}",
  "计划进度": "Progress",
  "、": ", ",
  "上下文": "Context",
  // ── 电脑胶囊（这个会话连哪台电脑）──
  "不连接电脑": "No computer",
  "设备已移除": "Device removed",
  "电脑": "Computer",
  "选择电脑": "Select a computer",
  "离线": "Offline",
  "从未连接": "Never connected",
  "在线 · 可操作": "Online · can operate",
  "在线 · 仅查看，操作前需确认": "Online · view only, asks before acting",
  "在线 · agent 操作已关闭": "Online · agent control off",
  "在线 · 客户端版本过旧": "Online · outdated app",
  "在线": "Online",
  "此会话使用的电脑": "Computer for this session",
  "自动": "Automatic",
  "{name}（服务器本机）": "{name} (the server itself)",
  "返回模型列表": "Back to models",
  // 本机模型（插件「本机模型」，12-04）：型号菜单里本机型号的状态小字
  "已加载": "Loaded",
  "按需加载": "Loads on demand",
};
