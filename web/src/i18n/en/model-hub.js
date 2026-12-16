// 英文界面文案 · model-hub（模型中心首页 HubHome、浮层外框 HubOverlays、Vertex 上游 HubVertex、状态层 modelHub.svelte.js）（键 = 中文原文，见 lib/i18n.js）
// 已在别的分区字典里有英文的通用词（保存、取消、添加服务、已共享给成员、有改动没保存，确定放弃？等）不在这里重复；
// 同一句中文在别的文件里的英文必须与这里一致（i18n-check 查冲突）
export default {
  // —— 设置入口的一句状态（modelHub.svelte.js）——
  '接 DeepSeek、Kimi、OpenRouter 等兼容 API': 'Connect DeepSeek, Kimi, OpenRouter and other compatible APIs',
  '模型服务、API 池、号池与各家 Key': 'Model providers, API pools, account pool and vendor keys',
  '{n} 个模型服务': { one: '{n} model provider', other: '{n} model providers' },
  '服务器响应异常（HTTP {s}）': 'The server returned an unexpected response (HTTP {s})',

  // —— 线路状态（modelHub.svelte.js 的 lineNote；冷却原因是服务端 runtime/model-hub/pool.mjs 写的短语，经 tr() 翻）——
  '{why}，约 {m} 分钟后重试': '{why}, retry in about {m} min',
  '冷却中': 'Cooling down',
  'Key 无效': 'Invalid key',
  '被拒绝': 'Denied',
  '余额不足': 'Out of credit',
  '限额': 'Rate limited',

  // —— 首页：服务列表（HubHome）——
  '未命名服务': 'Untitled provider',
  '线路已全部停用': 'All routes disabled',
  '{n} 条线路冷却中': { one: '{n} route cooling down', other: '{n} routes cooling down' },
  '未添加模型': 'No models added',
  '未添加到任何 agent': 'Not added to any agent',
  '启用 Vertex': 'Enable Vertex',
  '在 dimensio 里编辑 {name}': 'Edit {name} in dimensio',
  '将 {name} 交由模型中心管理': 'Move {name} to Model Hub',
  // 服务端 routes/model-hub.mjs 收编时给的提醒（经 tr() 翻）
  '这个服务有 {n} 个模型，先添加了前 {m} 个；其余的在模型列表里，勾上就能加': 'This provider has {n} models. The first {m} were added. Select the rest in the model list to add them.',
  '此服务共有 {n} 个模型，已添加前 {m} 个。其余模型可在模型列表中勾选添加。': 'This provider has {n} models. The first {m} were added. Select the rest in the model list to add them.',
  '暂无此类服务': 'No providers of this type',
  '无法加载模型服务': 'Couldn’t load model providers',
  '没改成': 'Couldn’t update',
  '更新失败': 'Couldn’t update',

  // —— 首页：连着老服务端（新前端 + v1 服务端）、Studio 列表读不出 ——
  '服务器版本较旧，请更新后再添加服务或修改模型': 'This server is on an older version. Update it to add providers or change models.',
  // 服务端 runtime/model-hub/overview.mjs 给的 studioErr（经 tr() 翻）
  '读不出 Media Studio 的服务': 'Couldn’t load Media Studio providers',
  '无法读取 Media Studio 的服务': 'Couldn’t load Media Studio providers',
  '读不出 Media Studio 的服务列表，详情见服务器日志': 'Couldn’t load Media Studio providers. See the server log for details.',
  '无法读取 Media Studio 的服务列表，详情请查看服务器日志': 'Couldn’t load Media Studio providers. See the server log for details.',

  // —— 首页：改为共用（确认框：问句 + 后果两级；措辞按 modelHub.svelte.js 的 adoptReach() 分三种）——
  '改为共用': 'Make shared',
  '交由模型中心管理': 'Move to Model Hub',
  '将「{name}」改为 Claude 与 dimensio 共用？': 'Share “{name}” between Claude and dimensio?',
  '将「{name}」交由模型中心管理？': 'Move “{name}” to Model Hub?',
  '将按原地址、型号与 Key 创建一个共用服务，dimensio 中也可选用。原服务将从 Claude 的模型菜单中隐藏，正在使用它的会话不受影响。':
    'Its base URL, models, and API key are copied into a shared provider that dimensio can also use. The original is hidden from Claude’s model menu. Sessions that use it aren’t affected.',
  '将按原地址、型号与 Key 创建一个模型中心服务。原服务将从 Claude 的模型菜单中隐藏，正在使用它的会话不受影响。':
    'Its base URL, models, and API key are copied into a Model Hub provider. The original is hidden from Claude’s model menu. Sessions that use it aren’t affected.',
  '将按原地址、型号与 Key 创建一个共用服务，Claude 中也可选用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。':
    'Its base URL, models, and API key are copied into a shared provider that Claude can also use. The original is deleted from dimensio. Chats that use it need to select a model again.',
  '将按原地址、型号与 Key 创建一个模型中心服务；由于 Claude 不支持 Gemini 接口，模型仍仅供 dimensio 使用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。':
    'Its base URL, models, and API key are copied into a Model Hub provider. Its models stay dimensio-only because Claude can’t use the Gemini API. The original is deleted from dimensio. Chats that use it need to select a model again.',
  '地址、Key 与现有媒体模型保持不变，之后可将其文本模型添加到 Claude 和 dimensio。':
    'Its base URL, API key, and existing media models stay the same. You can later add its text models to Claude and dimensio.',
  '模型中心服务已创建，但 dimensio 中的原服务删除失败': 'The Model Hub provider was created, but the original in dimensio couldn’t be deleted',
  '请在 dimensio 的「模型服务」中手动删除，以免出现重复的服务。':
    'Delete it manually in dimensio’s “Model providers” to avoid duplicate providers.',

  // —— 首页：订阅账号与内置厂商 ——
  '使用本机登录信息': 'Uses local sign-in',
  '无法获取用量': 'Couldn’t load usage',
  '管理 {name}': 'Manage {name}',
  'dimensio 内置厂商': 'dimensio built-in vendors',
  '未配置 Key': 'Key not set',

  // —— 首页：成员 ——
  '我的服务': 'My providers',
  '最多 {n} 个服务': { one: 'Up to {n} provider', other: 'Up to {n} providers' },
  'dimensio 模型服务': 'dimensio model providers',
  '打开 dimensio 模型服务': 'Open dimensio model providers',

  // —— 浮层（HubOverlays）——
  '无法加载 Vertex 设置': 'Couldn’t load Vertex settings',
  '此服务器未安装 Media Studio': 'Media Studio isn’t installed on this server',

  // —— Vertex 上游（HubVertex）——
  '填写项目 ID 并保存凭据后，以下模型才可在 Claude 和 dimensio 中使用。': 'Enter a project ID and save the credentials to use these models in Claude and dimensio.',
  '提供给': 'Available to',
  '其他 Vertex 模型 ID，按 Enter 添加': 'Another Vertex model ID, press Enter to add',
  '模型 ID': 'Model ID',
  '保存失败': 'Couldn’t save',
  // 检测（2026-11-15）：拉 Vertex 目录、零成本探活，新发现的列进来不自动勾
  '检测': 'Detect',
  '检测失败': 'Detection failed',
  '新': 'New',
  '预览版': 'Preview',
  '不可用': 'Unavailable',
  '未发现新模型': 'No new models',
  '，': ', ',
  '新发现 {n} 个对话模型': { one: 'Found {n} new chat model', other: 'Found {n} new chat models' },
  '新发现 {n} 个媒体模型': { one: '{n} new media model', other: '{n} new media models' },
  '对话模型：{e}': 'Chat models: {e}',
  '媒体模型：{e}': 'Media models: {e}',
  '上次检测 {t}': 'Last detected {t}',

  // —— 老配置统一并进模型中心（2026-11-13）：首页待交接的行、Vertex 的媒体模型、本机图像模型卡（HubBuiltin / BuiltinModels）——
  '未接入模型中心': 'Not in Model Hub yet',
  '此媒体服务已不存在': 'This media service no longer exists',
  '此服务暂无模型': 'This provider has no models',
  '媒体模型': 'Media models',
  '添加 Vertex 媒体模型': 'Add Vertex media models',
  '正在添加…': 'Adding…',
  '已添加': 'Added',
  '添加失败': 'Couldn’t add',
  // 本机图像模型被「本机模型」插件接管（12-04 第二轮）
  '由「{name}」插件管理': 'Managed by the “{name}” plugin',
  '插件管理': 'Plugin-managed',
  // —— 服务端下发与运行时拼接的文案 ——
  '此服务中没有已启用的对话模型': 'This provider has no enabled chat models',
  '此媒体服务已由模型中心管理': 'This media provider is already managed by Model Hub',
  'model-hub::模型服务': 'Providers',
};
