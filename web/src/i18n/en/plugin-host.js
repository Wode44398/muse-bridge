// 英文界面文案 · 插件页面的宿主能力：授权框、文件 / 会话选择器、交给 Claude、页面跳转
// （lib/grantDialog、components/apps/GrantDialog、lib/filePicker、components/pickers/*、lib/claudeHandoff、lib/pageNav；键 = 中文原文，见 lib/i18n.js）
// 别的字典里已有、译法相同的通用词（取消、允许、加载中…、重试 等）不在这里重复。
export default {
  // —— 授权框 ——
  '「{app}」请求{what}': '“{app}” wants to {what}',
  // 页面权限的说明接在 “wants to” 后面：同一句中文在 plugin-host-server.js 里是给插件详情列表用的句首大写，这里要小写开头
  'grant::在应用页面里以你的身份和 Claude 对话': 'chat with Claude as you from the app’s pages',
  'grant::读写你在选择器里选中的文件': 'read and write the files you pick',
  '来自插件「{plugin}」': 'From the plugin “{plugin}”',
  '授权保存失败：{msg}': 'Couldn’t save the permission: {msg}',
  '无法打开授权对话框，请刷新页面后重试': 'Couldn’t open the permission prompt. Refresh the page and try again.',
  '服务器返回 {code}': 'The server returned {code}',
  '网络连接失败': 'Network connection failed',

  // —— 文件选择器 ——
  '选择一个文件': 'Choose a file',
  '选择文件（可多选）': 'Choose files',
  '已选 {n} 个': '{n} selected',
  '最多可选 {n} 个': 'Up to {n}',
  '一次最多选 {n} 个文件': 'You can choose up to {n} files',
  '最多可选 {n} 个文件': 'You can choose up to {n} files',
  '暂无文件': 'No files here yet',
  '此应用不支持该文件类型': 'This app doesn’t support this file type',
  '共 {n} 项，仅显示前 {m} 项': 'Showing the first {m} of {n} items',
  '选择': 'Choose',
  '选择（{n}）': 'Choose ({n})',
  '无法打开文件选择器，请刷新页面后重试': 'Couldn’t open the file picker. Refresh the page and try again.',

  // —— 会话选择器 ——
  '选择对话': 'Choose a chat',
  '对话列表加载失败': 'Couldn’t load your chats',
  '另有 {n} 个对话未显示，可通过搜索查找': { one: '{n} more chat not shown. Search to find it.', other: '{n} more chats not shown. Search to find them.' },
  '无法打开会话选择器，请刷新页面后重试': 'Couldn’t open the chat picker. Refresh the page and try again.',

  // —— 页面跳转 ——
  '仅此服务器的管理员可查看插件详情': 'Only this server’s admin can view plugin details',
  '未找到该会话': 'Couldn’t find this session',
};
