// 英文界面文案 · 成员边界与号池份额（开源路线 S2-5 / S2-6 / S2-7）：管理员可见性、成员的高消耗功能、
// 媒体 / 视频次数额度、每人并发与定时任务数（键 = 中文原文，见 lib/i18n.js）
export default {
  // —— 管理员可见性（lib/adminAccess.js、desktop/settings/AdminAccessSection.svelte、Settings.svelte）——
  '管理员可见性': 'Admin visibility',
  '管理员访问记录': 'Admin access history',
  '还没有记录': 'No records',
  '暂无记录': 'No records',
  '允许查看对话内容': 'Allow admin to read your chats',
  'Claude 与 Gemini 的对话正文、生成的媒体、定时任务的提示词和结果': 'Claude and Gemini conversations, media you generated, and routine prompts and results',
  '允许代发消息与回答': 'Allow admin to act for you',
  '管理员可在你的空间中代为发送消息、回答提问和处理审批，代发的消息以「【管理员代发】」开头。继续你本人的会话，还需开启「允许查看对话内容」。':
    'The admin can send messages, answer questions, and handle approvals in your space. Messages sent this way start with a tag marking them as sent by the admin. Continuing your own sessions also requires “Allow admin to read your chats”.',
  '允许查看你的电脑': 'Allow admin to see your computer',
  '管理员可对你登记的电脑截屏、读取系统信息或执行操作。': 'The admin can take screenshots of your registered computer, read its system info, or run actions on it.',
  '默认情况下，服务器管理员仅能查看你的会话标题、时间与用量。以上三项由你决定，管理员的每次查看或代为操作都会记录在下方。管理员仍可在技术上读取服务器中的文件，此处设置仅约束控制台的默认行为。':
    'By default, the server admin can only see your session titles, times, and usage. You control the three settings above, and every time the admin views or acts for you, it’s logged below. The admin can still technically read files on the server. These settings only control the admin console’s default behavior.',
  '查看了你的一段 Claude 对话': 'Viewed one of your Claude chats',
  '已查看你的 Claude 对话': 'Viewed one of your Claude chats',
  '查看了你生成的媒体': 'Viewed media you generated',
  '已查看你生成的媒体': 'Viewed media you generated',
  '查看了你的一段 Gemini 对话': 'Viewed one of your Gemini chats',
  '已查看你的 Gemini 对话': 'Viewed one of your Gemini chats',
  '查看了你的定时任务内容': 'Viewed your routines’ contents',
  '已查看你的定时任务内容': 'Viewed your routines’ contents',
  '以管理员身份在你的空间里代发了一条消息': 'Sent a message in your space as admin',
  '已在你的空间中代发消息': 'Sent a message in your space as admin',
  '替你回答了一个提问或审批': 'Answered a question or approval for you',
  '已代为回答提问或处理审批': 'Answered a question or approval for you',
  '查看或操作了你的电脑': 'Viewed or operated your computer',
  '已查看或操作你的电脑': 'Viewed or operated your computer',
  '管理员默认仅可查看你的会话标题、时间和用量。查看会话内容需要你在设置中授权。': 'By default, the admin can see only your session titles, times, and usage. Viewing session content requires your permission in Settings.',
  '管理员{what}。可在「设置 › 账户」中查看访问记录。': 'Admin activity: {what}. View the history in Settings → Account.',
  '连续 {n} 次': '{n} times in a row',
  // 桌面设置搜索（SettingsDesktop.svelte）
  '管理员 隐私 访问记录 查看 代聊 电脑': 'admin visibility privacy access history read act for me computer',

  // 服务端拒绝（src/runtime/admin-access.mjs，经 tr() 显示）
  '这个成员没有允许管理员查看对话内容（成员在自己的「设置 › 账户 › 管理员可见性」里打开后才能看）。': 'This member hasn’t allowed the admin to read their chats. They can turn this on in Settings → Account → Admin visibility.',
  '该成员未允许管理员查看对话内容。成员可在「设置 › 账户 › 管理员可见性」中开启。': 'This member hasn’t allowed the admin to read their chats. They can turn this on in Settings → Account → Admin visibility.',
  '这个成员没有允许管理员代聊或代答（成员在自己的「设置 › 账户 › 管理员可见性」里打开后才能用）。': 'This member hasn’t allowed the admin to send messages or reply on their behalf. They can turn this on in Settings → Account → Admin visibility.',
  '该成员未允许管理员代为发送消息或回复。成员可在「设置 › 账户 › 管理员可见性」中开启。': 'This member hasn’t allowed the admin to send messages or reply on their behalf. They can turn this on in Settings → Account → Admin visibility.',
  '这个成员没有允许管理员查看他的电脑（成员在自己的「设置 › 账户 › 管理员可见性」里打开后才能截屏或派操作）。': 'This member hasn’t allowed the admin to view or control their computer. They can turn this on in Settings → Account → Admin visibility.',
  '该成员未允许管理员查看或操作其电脑。成员可在「设置 › 账户 › 管理员可见性」中开启。': 'This member hasn’t allowed the admin to view or control their computer. They can turn this on in Settings → Account → Admin visibility.',
  '这个成员没有允许管理员查看对话内容，接着聊他的会话会读到里面的内容。可以接着聊你代发开的会话，或开新会话。':
    'This member hasn’t allowed the admin to read their chats, and continuing one of their sessions would reveal its contents. You can continue a session you started for them, or start a new one.',
  '该成员未允许管理员查看对话内容，继续其会话将读取其中内容。可继续由你代为发起的会话，或新建会话。': 'This member hasn’t allowed the admin to read their chats, and continuing one of their sessions would reveal its contents. You can continue a session you started for them, or start a new one.',
  '消息是空的': 'The message is empty',
  '消息内容为空': 'The message is empty',

  // —— 控制台（SaUsers / SaSessions / SaRoutines / SaGensList）——
  '查看对话内容': 'Read chats',
  '代发消息与回答': 'Act for them',
  '查看其电脑': 'View their computer',
  '已允许：{list}': 'Allowed: {list}',
  '仅可查看会话标题、时间与用量': 'Only session titles, times, and usage',
  '由成员在「设置 › 账户 › 管理员可见性」中设置。你每次查看内容、代发消息、代为回答或查看其电脑，都会记入该成员的访问记录。服务账号默认全部允许。':
    'Members set this in Settings → Account → Admin visibility. Each time you read their content, act for them, or view their computer, it’s recorded in their admin access history. Service accounts allow everything by default.',
  '额度': 'Usage limits',
  '单日媒体生成上限': 'Daily media limit',
  '单日视频生成上限': 'Daily video limit',
  '（内容未授权查看）': '(Content not shared with admin)',
  '该成员未允许查看对话内容，仅显示标题与时间。': 'This member hasn’t allowed you to read their chats. Only titles and times are shown.',
  '该成员未允许代发消息，需由其本人在设置中开启': 'This member hasn’t allowed you to act for them. They can turn this on in Settings.',
  '代 {user} 发送消息…（Enter 发送，消息将标注「管理员代发」）': 'Message on behalf of {user}… (Enter to send; tagged as sent by the admin)',
  '该成员未允许查看对话内容，仅可继续由你代发创建的会话，或点击「新会话」新建': 'This member hasn’t allowed you to read their chats. You can only continue sessions you started for them, or select “New session”.',

  // —— 额度与注册（SaPolicy.svelte）——
  '单日图片、语音与音乐生成上限': 'Daily image, speech, and music limit',
  '次': 'times',
  '条': 'items',
  '单人并发轮次上限': 'Per-user concurrent turn limit',
  '单人定时任务上限': 'Per-user active routine limit',
  '应用推荐值': 'Apply recommended values',
  '应用推荐额度？': 'Apply recommended quotas?',
  '默认额度、全局与单人并发上限、单人定时任务上限及成员高消耗功能将改为推荐值。已单独为用户设置的额度不受影响。':
    'Default quotas, global and per-user concurrency limits, per-user routine limits, and member high-cost features will be set to the recommended values. Quotas set for individual users aren’t affected.',
  '已应用推荐值': 'Recommended values applied',
  '以下账号已创建聊天快照，但尚未设为服务账号：{names}。应用推荐值后，这些账号及其快照将受成员额度限制。供程序使用的账号请先在「用户」页面设为服务账号。':
    'These accounts have chat snapshots but aren’t service accounts: {names}. After the recommended values are applied, they and their snapshots will be subject to member quotas. Mark accounts used by programs as service accounts on the Users page first.',
  '供程序使用的账号（例如 QQ 机器人）请先在「用户」页面设为服务账号，否则这些账号及其创建的聊天快照将受成员额度限制。':
    'Mark accounts used by programs (for example, a QQ bot) as service accounts on the Users page first. Otherwise, they and their chat snapshots will be subject to member quotas.',
  '费用按 API 价格估算；共用订阅账号池时仅反映用量，不代表实际支出。': 'Cost is estimated at API prices. With a shared subscription pool, it reflects usage, not actual spending.',
  '成员可用的高消耗功能': 'High-cost features for members',
  '快速模式': 'Fast mode',
  '回答质量不变，响应更快，用量按更高价格计算。': 'Same answer quality, faster responses. Usage is counted at a higher price.',
  '常驻动态工作流，每轮派发多个子 agent，用量成倍增加。关闭时仅停用 Ultracode，思考强度不变。': 'Always-on dynamic workflows that dispatch multiple subagents per turn, multiplying usage. When off, Ultracode is turned off, but effort stays the same.',
  '1M 上下文': '1M context',
  '对话超过 20 万 token 后，用量按长上下文价格计算。关闭时，达到 20 万 token 自动压缩。': 'Past 200k tokens, usage is counted at long-context prices. When off, chats compact automatically at 200k tokens.',
  '生成图片、语音、音乐': 'Generate images, speech, and music',
  '包括媒体页面与 Claude 的媒体工具，按次计入服务器的 Google Cloud 账单。': 'Includes the Media page and Claude’s media tools. Billed per use to the server’s Google Cloud account.',
  '生成视频': 'Generate video',
  'Veo 视频，单次费用最高': 'Veo video, the most expensive per use',
  '已对成员关闭': 'Turned off for members',
  '已对成员开放': 'Turned on for members',

  // —— 成员自己的额度（lib/me.js）——
  '今日图片、语音与音乐': 'Images, speech, and music today',
  '今日视频': 'Videos today',
  '未开放': 'Not available',
  '{used} / {n} 次': '{used} / {n}',

  // —— 服务端额度提示（src/runtime/quota.mjs、routes/routines.mjs，经 tr() 显示）——
  '没有开放图片、语音和音乐生成': 'Image, speech, and music generation isn’t available',
  '没有开放视频生成': 'Video generation isn’t available',
  '这台服务器没有给成员开放图片、语音和音乐生成。需要更多额度请联系管理员。': 'This server hasn’t made image, speech, and music generation available to members. Contact your admin if you need more.',
  '这台服务器没有给成员开放视频生成。需要更多额度请联系管理员。': 'This server hasn’t made video generation available to members. Contact your admin if you need more.',
  '今天已经用了 {used} 次图片、语音和音乐，每天上限 {cap} 次，明天 0 点恢复。需要更多额度请联系管理员。': 'You’ve generated {used} of your {cap} daily images, speech, and music. It resets at midnight. Contact your admin if you need more.',
  '今天已经用了 {used} 条视频，每天上限 {cap} 条，明天 0 点恢复。需要更多额度请联系管理员。': 'You’ve generated {used} of your {cap} daily videos. It resets at midnight. Contact your admin if you need more.',
  '每人最多 {cap} 条启用中的定时任务。先停用或删掉一条再加。': 'You’ve reached the limit of {cap} active routines. Turn off or delete one first.',
  '启用中的定时任务已达单人上限（{cap} 条），请先停用或删除一条。': 'You’ve reached the limit of {cap} active routines. Turn off or delete one first.',
  // —— 服务端下发与运行时拼接的文案 ——
  '管理员账号无此设置': 'Admin accounts don’t have this setting',
  '未开放图片、语音和音乐生成': 'Image, speech, and music generation isn’t available',
  '未开放视频生成': 'Video generation isn’t available',
  '此服务器未向成员开放图片、语音和音乐生成。如需更多额度，请联系管理员。': 'This server hasn’t made image, speech, and music generation available to members. Contact your admin if you need more.',
  '此服务器未向成员开放视频生成。如需更多额度，请联系管理员。': 'This server hasn’t made video generation available to members. Contact your admin if you need more.',
  '今日已使用 {used} 次图片、语音和音乐，单日上限 {cap} 次，次日 0 点恢复。如需更多额度，请联系管理员。': 'You’ve generated {used} of your {cap} daily images, speech, and music. It resets at midnight. Contact your admin if you need more.',
  '今日已使用 {used} 条视频，单日上限 {cap} 条，次日 0 点恢复。如需更多额度，请联系管理员。': 'You’ve generated {used} of your {cap} daily videos. It resets at midnight. Contact your admin if you need more.',
  '今日剩余额度不足': 'Not enough daily usage left',
  '本次需要 {want} 次，今日剩余 {left} 次图片、语音和音乐（单日上限 {cap} 次）。请减少数量，或在次日 0 点恢复后重试。如需更多额度，请联系管理员。': 'This request needs {want}, but only {left} image, speech, and music generations are left today (daily limit: {cap}). Request fewer, or try again after the midnight reset. Contact your admin if you need more.',
  '本次需要 {want} 条，今日剩余 {left} 条视频（单日上限 {cap} 条）。请减少数量，或在次日 0 点恢复后重试。如需更多额度，请联系管理员。': 'This request needs {want}, but only {left} videos are left today (daily limit: {cap}). Request fewer, or try again after the midnight reset. Contact your admin if you need more.',
};
