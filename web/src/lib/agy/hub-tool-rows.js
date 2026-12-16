// Antigravity 设置 › Bridge 工具：服务端工具中枢（modules/agy/server/mcp/hub.mjs）各组的开关行。
// 桌面设置分区与手机设置子页共用；plugin = 对应的扩展中心功能插件（没开时该组不会挂载，开关置灰）。
import { t } from '../i18n.js';

export const AGY_HUB_TOOL_ROWS = [
  { key: 'browser', plugin: 'browser', title: t('侧边浏览器') },
  { key: 'terminal', plugin: 'terminal', title: t('共享终端') },
  { key: 'workspace', plugin: 'workspace-tools', title: t('工作区协同') },
  { key: 'bridgeOps', plugin: 'agent-api', title: t('Bridge 手册与操作') },
  { key: 'device', plugin: '', title: t('操作我的电脑') },
  { key: 'visualize', plugin: 'visualize', title: t('内嵌图表') },
  { key: 'sessions', plugin: 'session-tools', title: t('会话协作') },
  { key: 'phoneControl', plugin: 'phone-control', title: t('操控我的手机') },
  { key: 'pr', plugin: 'pr', title: t('拉取请求') },
  { key: 'projectMemory', plugin: '', title: t('项目记忆') },
  { key: 'pluginTools', plugin: '', title: t('插件工具') },
  { key: 'remoteConnectors', plugin: '', title: t('远程连接器') },
];
