// Codex 分页·输入栏（托盘、发送键、审批 / 提问面板、稍后发送、斜杠命令、附件）
export default {
  // 占位字
  '随心输入': 'Ask anything',
  '要求后续更改': 'Ask for follow-up changes',
  '描述任务，Codex 将先制定计划，经你批准后执行': 'Describe the task. Codex plans first and starts after you approve.',
  '插话，或按 {key} 稍后发送': 'Steer, or {key} to queue',
  '插话，或长按发送键稍后发送': 'Steer, or press and hold send to queue',
  '输入栏': 'Composer',
  '发送给 Codex 的消息': 'Message to Codex',

  // 底栏
  '添加文件、计划模式、命令': 'Add files, plan mode, and commands',
  '添加照片和视频': 'Add photos & videos',
  '添加文件': 'Add files',
  '关闭计划模式': 'Turn off plan mode',
  '关闭计划模式（Shift+Tab）': 'Turn off plan mode (Shift+Tab)',
  '发送（Enter）': 'Send (Enter)',
  '插话 · 长按稍后发送': 'Steer · Press and hold to queue',
  '插话（Enter）：将在本轮下一步读取 · 稍后发送（{key}）': 'Steer (Enter): Codex reads it at its next step · Queue ({key})',

  // 语音消息
  '语音消息': 'Voice message',
  '按住说话': 'Hold to talk',
  '松开发送': 'Release to send',
  '发送语音': 'Send voice message',
  '录音时间过短': 'Too short',
  '正在录音': 'Recording',
  '取消录音': 'Cancel recording',
  '左滑取消': 'Slide left to cancel',
  '左移取消': 'Move left to cancel',
  'Esc 取消': 'Esc to cancel',
  '未录制到声音': 'No audio was recorded',
  '语音发送失败': 'Couldn’t send voice message',

  // 托盘
  '选择项目': 'Choose project',
  '切换项目': 'Switch project',
  '在工作区打开项目文件': 'Open project files in the side panel',
  '在 {host} 上本地运行': 'Runs locally on {host}',
  '在此电脑上本地运行': 'Runs locally on this computer',
  '分支': 'Branch',
  '权限：{p}': 'Permissions: {p}',
  '上下文已用 {p}%': 'Context {p}% used',
  '预计上下文占用 {p}%': 'Est. {p}% of context',
  '上下文已用 {p}%，即将用尽，点击可压缩': 'Context {p}% used, nearly full. Click to compact.',

  // 斜杠命令与 !命令
  '审查改动': 'Review changes',
  '由 Codex 审查未提交的改动': 'Have Codex review uncommitted changes',
  '将此前的对话汇总为摘要，释放上下文空间': 'Summarize the conversation so far to free up context',
  '制定计划后再执行更改': 'Plan before making changes',
  '制定计划后再执行更改（Shift+Tab）': 'Plan before making changes (Shift+Tab)',
  '切换模型': 'Switch model',
  '选择模型与推理强度': 'Choose model and reasoning effort',
  '上下文用量、5 小时与每周额度、当前账号': 'Context usage, 5-hour and weekly limits, and current account',
  '从此处分叉': 'Fork from here',
  '复制此线程，并在新线程中继续': 'Copy this thread and continue in a new one',
  '新线程': 'New thread',
  '在当前项目中新建线程': 'Start a new thread in this project',
  '在项目中运行命令': 'Run a command in the project',
  '发送消息创建线程后，才可在其环境中运行命令': 'Send a message to start a thread before running commands in it',
  '正在压缩上下文': 'Compacting context',
  '正在分叉': 'Forking',
  '正在审查未提交的更改': 'Reviewing uncommitted changes',
  '正在运行 {cmd}': 'Running {cmd}',

  // 附件
  '粘贴的图片': 'Pasted image',
  '上传中 {p}%': 'Uploading… {p}%',
  '移除 {name}': 'Remove {name}',

  '发送时机': 'Send timing',
  '完成后发送': 'After turn',
  '择机插入': 'Next step',
  '立即中断并发送': 'Interrupt and send',
  // 稍后发送
  '编辑待发送消息': 'Edit queued message',
  '立即插话': 'Steer now',

  // 审批 / 提问
  'Codex 的提问': 'Codex has a question',
  'Codex 请求运行此命令，是否允许？': 'Allow Codex to run this command?',
  'Codex 请求修改这些文件，是否允许？': 'Allow Codex to edit these files?',
  'Codex 请求继续，是否允许？': 'Allow Codex to continue?',
  '第 {i} / {n} 个问题': 'Question {i} of {n}',
  '需要网络访问': 'Needs network access',
  '另有 {n} 个文件': { one: '{n} more file', other: '{n} more files' },
  '在 {dir} 中运行': 'Runs in {dir}',
  '在项目根目录运行': 'Runs in the project root',
  '复制命令': 'Copy command',
  '在此对话中始终允许': 'Always allow in this chat',
  '按前缀规则允许': 'Allow by prefix rule',
  '此线程中的同类命令不再询问': 'Don’t ask again for similar commands in this thread',
  '此线程中的同类操作不再询问': 'Don’t ask again for similar actions in this thread',
  '所有线程中匹配此前缀的命令不再询问': 'Don’t ask again for commands with this prefix in any thread',
  '并告知 Codex 应如何处理': 'and tell Codex what to do instead',
  '告知 Codex 应如何处理（Enter 发送 · Esc 返回）': 'Tell Codex what to do instead (Enter to send · Esc to go back)',
  '拒绝原因': 'Reason for denying',
  '拒绝并发送': 'Deny and send',
  '跳过': 'Skip',
  '或输入其他回答…': 'Or enter your own answer…',
  '输入回答…': 'Enter your answer…',
  '自定义回答': 'Custom answer',
  '请选择一个选项或输入回答': 'Select an option or enter your own answer',
  '下一题': 'Next',

  // 吉祥物节目单（Pet.svelte / PetMenu.svelte）
  '吉祥物菜单': 'Pet menu',
  '动作': 'Moves',
  '散步': 'Stroll',
  '蹦跶': 'Hop',
  '敲两行': 'Code a bit',
  '想事情': 'Ponder',
  '转圈': 'Spin',
  '切换角色': 'Switch character',
  '安静模式': 'Quiet mode',
  '隐藏吉祥物': 'Hide pet',
};
