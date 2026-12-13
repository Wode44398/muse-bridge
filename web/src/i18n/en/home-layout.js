// 插件应用 · 设置「主页」分区（components/settings/HomeLayoutPanel，手机 / 桌面两套设置外壳）与插件详情里的「应用」一块（ext/PluginsPanel）
export default {
  // —— 设置 › 主页 ——
  '主页上的入口': 'Home screen items',
  '主页最多摆 8 个，多出来的收进『更多』。只影响这台设备。': 'The home screen holds up to 8 items; the rest go into “More.” This only affects this device.',
  '在「更多」里': 'In “More”',
  '在主页显示「{name}」': 'Show “{name}” on the home screen',
  '现在没有能摆上主页的入口': 'Nothing to put on the home screen right now',
  '按默认顺序摆，全部显示': 'Default order, everything shown',
  // 原生壁纸（lib/nativeHome）
  '原生渲染': 'Native rendering',
  '月尘壁纸': 'Moondust wallpaper',
  '原生渲染壁纸': 'Render the wallpaper natively',
  // 桌面设置搜索关键词
  '主页 Dock 图标 应用 排序 隐藏 更多 home': 'home screen dock icons apps order arrange hide more layout',

  // —— 插件详情 › 应用 ——
  '插件::应用': 'Apps',
  '插件开着才能打开': 'Turn on the plugin to open it',
  '应用还没准备好，稍等一下再试': 'The app isn’t ready yet. Try again in a moment.',
  '应用列表还在加载，稍等一下再试': 'Apps are still loading. Try again in a moment.',
};
