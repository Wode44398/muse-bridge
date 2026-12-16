// 插件页面宿主能力 · 手机 App 中转（lib/pluginHostRelay.js）、
// 插件详情「已授予的页面权限」（components/ext/PluginsPanel.svelte）、Claude 页会话行的应用名标签（components/ClaudePage.svelte）。
// 「服务器返回 {code}」「网络连接失败」「已撤销」「重试」「载入中…」等别的字典里已有，不在这里重复。
export default {
  // 手机 App 中转
  '登录后将继续处理插件页面的请求': 'Sign in to continue with the plugin page’s request',
  '插件「{name}」未声明文件权限，无法选择文件': 'The plugin “{name}” hasn’t declared file access, so it can’t select files',
  '插件页面的请求已超时失效，请返回插件页面重试': 'The plugin page’s request timed out. Go back to the plugin page and try again.',

  // 插件详情 › 已授予的页面权限
  '已授予的页面权限': 'Page permissions granted',
  '授权记录加载失败': 'Couldn’t load permissions',
  '暂无授权。应用页面需要时将先请求你的许可。': 'No permissions granted yet. App pages will ask before using them.',
  '{at}授予': 'Granted {at}',
  '已授予': 'Granted',

  // Claude 页会话行
  '由插件应用「{app}」发起的对话': 'Chat started by the plugin app “{app}”',
};
