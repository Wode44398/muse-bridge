// 中枢工具的免卡判定（与 Claude 分页 runtime/permissions.mjs 的 ownMcp 同一取舍，写删手机文件照 agy 的 mcp/approval.mjs 收紧）。
//
// 中枢的工具不经 Codex 自己的审批（动态工具 Codex 不问），所以由 bridge 判：没有对外副作用、或工具自己另有确认的直接执行，
// 其余经 approvals.askTool 问用户（会话策略 never 时那边直接放行）。
//   免卡：bridge 手册与只读操作、侧边浏览器、工作区协同、内嵌图表、媒体生成、看电脑（列设备 / 看屏幕 / 设备自己的浏览器）、
//         会话协作、手机文件的只读三样、手机操控（发短信 / 打电话自带确认）、拉取请求（开自动修复 / 自动合并工具自己逐次问）、
//         项目记忆、外部子智能体（许不许由调用策略管，它跑的命令照样按这一轮的审批策略问）、插件声明只读的工具。
//   要问：共享终端、会改东西的 bridge 操作、动手操作电脑（点按 / 命令 / 文件 / 端口）、写 / 删 / 拉手机文件、插件的写工具、
//         其余没认出来的。
// 判定只认 item/tool/call 里的 namespace + tool（bridge.call 再看 op 名）：这两个字段由 Codex 按冻结的清单填，
// 模型改不了；别看任何给人看的标题。

import { getOp } from '@bridge/core/agent-api/registry.mjs';

const ALWAYS = new Set([
  'bridge.manual',
  'bridge_browser.browser',
  'bridge_workspace.workspace',
  'bridge_visualize.read_me', 'bridge_visualize.show_widget',
  'bridge_device.devices', 'bridge_device.inspect', 'bridge_device.browser',
  'bridge_phone.phone_list', 'bridge_phone.phone_read', 'bridge_phone.phone_scan',
]);
// 整组免卡（同 Claude 的 OWN_MCP）：媒体花钱由 Media Studio 的放行与额度管；会话协作按用户的「新会话」设置；
// 手机操控的高危动作工具自己确认；拉取请求开长期授权的两样工具自己逐次问；项目记忆只碰 bridge 自己的数据目录
const ALWAYS_NS = new Set(['bridge_media', 'bridge_sessions', 'bridge_phoneControl', 'bridge_pr', 'bridge_project', 'bridge_search', 'bridge_agents']);

/**
 * 这次调用直接执行（true），还是先问用户（false）。
 * declaredReadOnly：组自己声明这个工具只读（插件工具的 access:'read'，名字随插件变，由插件组现查后传进来）。
 */
export function hubAutoAllow(namespace, tool, args = {}, { declaredReadOnly = false } = {}) {
  const ns = String(namespace || '');
  const t = String(tool || '');
  if (!ns || !t) return false;
  if (ALWAYS.has(`${ns}.${t}`) || ALWAYS_NS.has(ns)) return true;
  if (ns === 'bridge' && t === 'call') {
    const name = String(args?.op || '');
    // 调试模式记反馈：只往服务端的反馈文件夹写一份说明（只给主机管理员），每条都弹卡的话调试模式没法用
    if (name === 'feedback.harness' || name === 'feedback.collab') return true;   // 协作调试记反馈同理（12-09）
    const op = getOp(name);
    return !!op && op.access === 'read';
  }
  if (ns === 'bridge_plugins') return declaredReadOnly === true;
  return false;
}
