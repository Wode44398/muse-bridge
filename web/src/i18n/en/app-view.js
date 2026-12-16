// 英文界面文案 · 声明式应用：AppView 画布、积木组件、数据层的提示，应用页 ⋯ 菜单的「页面权限」
// （lib/appView.svelte.js、components/appview/*、components/apps/PluginAppPage；键 = 中文原文，见 lib/i18n.js）
// 别的字典里已有、译法相同的通用词（重试、加载中、网络连接失败、服务器返回 {code}、来自插件「{plugin}」、插件动作没有执行成功）不在这里重复。
export default {
  // —— 画布：首屏 / 出错 / 空 ——
  '正在打开…': 'Opening…',
  '应用打开失败': 'Couldn’t open the app',
  '此应用暂无内容': 'This app has no content yet',
  '刷新此应用失败：{msg}': 'Couldn’t refresh this app: {msg}',
  '应用状态数据过大': 'The app’s state is too large',
  '上一个操作尚未完成，请稍后重试': 'The previous action is still in progress. Try again when it’s done.',
  // —— 积木的空状态（插件没给 empty 文案时） ——
  '暂无内容': 'No content yet',
  '暂无数据': 'No data',
  // —— 应用页：界面代码没拉下来 ——
  '此应用加载失败': 'Couldn’t load this app',
  // —— 应用页 ⋯ 菜单 ——
  '页面权限': 'Page permissions',
};
