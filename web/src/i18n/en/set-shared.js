// 英文界面文案 · set-shared 设置里各分页共用的几页：技能与连接器、管理插件、模型中心（键 = 中文原文，见 lib/i18n.js）
export default {
  'defaults::恢复': 'Reset',
  '加载': 'Load',
  '设置页': 'Settings page',
  // —— 技能与连接器 ——
  '移除市场「{name}」？': 'Remove the marketplace “{name}”?',
  '已添加的内容不受影响。': 'Anything you’ve already added stays.',
  '所属包': 'Package',
  '技能包': 'Skill packs',
  'Claude 插件市场': 'Claude plugin marketplaces',
  '管理 Claude 插件市场': 'Manage Claude marketplaces',

  // —— 管理插件 ——
  '安装插件': 'Install a plugin',
  '交给 Claude': 'Ask Claude',
  '已检查': 'Checked',
  '市场中的插件': 'Marketplace plugin',
  '暂无已安装的插件': 'No plugins installed',
  '在对应分页的设置中开启或关闭。': 'Turn this on or off in that agent’s settings.',
  '可写 owner/repo、owner/repo@版本或仓库网址。插件与 Bridge 在同一进程中运行、权限相同，请仅安装可信的插件。': 'Use owner/repo, owner/repo@version, or a repository URL. Plugins run in the same process as Bridge with the same access, so only install ones you trust.',
  '服务器上插件目录的绝对路径，其中需包含 bridge-plugin.json。': 'The absolute path of the plugin folder on the server. It must contain bridge-plugin.json.',

  // —— 模型中心 ——
  '允许 agent 修改模型中心的媒体配置': 'Let agents edit media settings in Model Hub',
  'model-hub::服务': 'Providers',
  '暂无模型服务': 'No model providers yet',
  '搜索源': 'Search sources',
  '字': 'chars',
  '显示范围': 'Show',
  '全部分类': 'All categories',
  '全部状态': 'Any status',
  '暂无已添加的模型': 'No models added yet',
  '移除上传的凭据？': 'Remove the uploaded credentials?',
  '移除后，Vertex AI 将改用服务器上的其他凭据（如有）。': 'Vertex AI will fall back to other credentials on the server, if any.',
};
