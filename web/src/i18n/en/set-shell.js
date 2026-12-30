// 英文界面文案 · set-shell 设置的页名、组名，以及「通用」「通知」两页（键 = 中文原文，见 lib/i18n.js）
export default {
  // —— 根页的组 ——
  '各分页共用': 'Shared by all pages',
  'page::此手机': 'This phone',
  '此浏览器': 'This browser',
  '服务器 · {name}': 'Server · {name}',

  // —— 我、分页 ——
  'page::分享链接': 'Share links',
  'page::账号': 'Accounts',
  '新对话默认': 'New chat defaults',
  '子 agent': 'Subagents',
  '在此设备上': 'On this device',
  'Antigravity 插件': 'Antigravity plugins',
  '创作默认': 'Creation defaults',

  // —— 插件、共用 ——
  '管理插件': 'Manage plugins',
  '技能与连接器': 'Skills & connectors',
  'Claude 插件': 'Claude plugins',
  '专长': 'Strengths',

  // —— 此设备 ——
  '主页布局': 'Home layout',
  '让 agent 操作此电脑': 'Let agents control this computer',
  '让 agent 操作此手机': 'Let agents control this phone',
  '浏览器通知': 'Browser notifications',
  'dimensio 的部分通知已关闭': 'Some dimensio notifications are off',
  '登录 Windows 时打开 Bridge': 'Open Bridge when you sign in to Windows',
  '旧版设置': 'Old settings',
  '已发送': 'Sent',
  '使用新版设置': 'Use the new settings',
  '旧版': 'Old',
  '手机提示音 · {name}': 'Phone sound · {name}',
  '已阻止': 'Blocked',
  '系统通知仍显示会话名与内容': 'System notifications still show session names and content',
  'Windows 未保存此设置': 'Windows didn’t save this setting',

  // —— 服务器 ——
  '概况': 'Overview',
  '数据与备份': 'Data & backups',
  '注册与默认额度': 'Registration & default limits',
  '活动': 'Activity',
  '线路详情': 'Route details',
  '运行状况': 'Health',
  '更新与分发': 'Updates & distribution',

  // —— 外壳：写操作的结果、未保存的更改、重启 ——
  '无法加载旧版设置，请稍后重试': 'Couldn’t load the old settings. Try again later.',
  '无法确认更改是否生效，请在设置页中查看': 'Couldn’t confirm whether the change took effect. Check it in Settings.',
  '请在设置页中更改此项': 'Change this in Settings',
  '旧版设置已可用，再次选择「返回」即可切换': 'The old settings are ready. Choose “Back” again to switch.',
  '正在加载设置…': 'Loading settings…',
  '无法加载旧版设置，已打开新版': 'Couldn’t load the old settings, so the new ones are open',
  '保存失败，已还原': 'Not saved, reverted',
  '保存失败，已还原：{why}': 'Not saved: {why}',
  '重新读取': 'Reload',
  '本页目录': 'On this page',
  '未保存的更改': 'Unsaved changes',
  '名单中有尚未核实的更改，请先重新读取': 'Another change in this list isn’t confirmed yet. Reload it first.',
  '尚未核实是否已保存，请重试': 'Couldn’t confirm that this was saved. Try again.',
  '保存更改？': 'Save changes?',
  '此页面有未保存的更改。': 'This page has unsaved changes.',
  '{n} 项更改在重启后生效': { one: 'Restart to apply {n} change', other: 'Restart to apply {n} changes' },
  '重新启动服务器？': 'Restart the server?',
  '此处无法重新启动服务器，请在服务器本机上操作。': 'You can’t restart the server from here. Do it on the server itself.',
  '运行中的对话已增加，请重新确认。': 'More chats are running now. Confirm again.',
  '正在重新启动。可以关闭此窗口，恢复后将显示提示。': 'Restarting. You can close this dialog and you’ll see a notice when the server is back.',
  '正在核对运行中的对话…': 'Checking for running chats…',
  '已安排在对话结束后重新启动。': 'A restart is scheduled for when running chats finish.',
  '{n} 轮对话正在运行。立即重新启动会中断这些对话，记录将保留，之后可继续。': { one: '{n} turn is running. Restarting now interrupts it. The history is kept, and you can continue later.', other: '{n} turns are running. Restarting now interrupts them. The history is kept, and you can continue later.' },
  '当前没有运行中的对话。': 'No chats are running.',
  '所有用户将断开数秒，页面会自动重新连接。': 'Everyone is disconnected for a few seconds, and pages reconnect automatically.',
  '对话结束后': 'When idle',
  '等待进行中的 {n} 轮对话': { one: 'Waits for {n} running turn', other: 'Waits for {n} running turns' },
  '立即': 'Now',
  '中断 {n} 轮对话，记录保留，之后可继续': { one: 'Interrupts {n} turn; history is kept', other: 'Interrupts {n} turns; history is kept' },
  '等待 {n} 轮对话结束…': { one: 'Waiting for {n} turn…', other: 'Waiting for {n} turns…' },
  '等待对话结束…': 'Waiting for chats…',
  '正在核对…': 'Checking…',
  '立即重新启动': 'Restart now',

  // —— 首页、搜索、填数字 ——
  '设置项': 'Settings',
  '请填写数字': 'Enter a number',
  '需为整数': 'Must be a whole number',
  '需为数字': 'Must be a number',
  '需在 {a} 到 {b} 之间': '{a} to {b}',

  // —— 关于 ——
  '获取 App 与桌面客户端': 'Get the app and desktop client',
};
