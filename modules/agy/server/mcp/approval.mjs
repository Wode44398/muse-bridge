// agy 调 bridge 自家工具时的审批口径（与 Claude 分页 src/runtime/permissions.mjs 的 ownMcp 同一取舍）。
//
// agy 对 MCP 工具一律发 session/request_permission（readOnlyHint 也不认，11-19 探针实测），而 bridge 就是 ACP 客户端、
// 审批本来就由它答——所以没有对外副作用的那几样直接替用户点允许，不弹卡：
//   免审批：媒体生成、界面协同、手机文件的只读三样、侧边浏览器、工作区协同、内嵌图表、查 bridge 手册、只读的 bridge 操作、
//           看电脑（列设备 / 看屏幕 / 设备自己那个浏览器）、会话协作里只看的几样（列会话 / 读汇报 / 撤卡）与管会话里撤得回的
//           （改模型 / 推理强度、停下这一轮、改名 / 归档 / 替它答卡：和用户在界面上点一样，做错了能改回来）、
//           手机操控里只看 / 只问 / 只记经验的动作、PR 状态、项目记忆（只碰 bridge 自己的数据目录）、插件声明为只读的工具。
//   照常审批：共享终端（在用户看着的 shell 里敲命令）、会改东西的 bridge 操作、动手操作电脑、写 / 删手机文件、
//           开子会话与发消息、会动手机的操控动作、改 PR 绑定 / 设置 / 分支、远程连接器（ext_*）、插件的写工具。
//   一定上卡（完全放行、插件放行都不越过，也不给「始终允许」）：管会话里要用户点头的——彻底删除会话、改权限类设置（needsConsent）。
//           这张卡就是用户的同意：工具认作内核要的确认已经给过（内核 runtime/session-family/manage.mjs 的 confirm）。
// 扩展中心的 stdio 连接器（mcp_<别的服务名>_*）不在这里放行，交给用户。

import { getOp } from '@bridge/core/agent-api/registry.mjs';
import { isDynamicReadOnly } from './auto-allow.mjs';
import { memberToolName, expandFamilyCall } from './catalog.mjs';
import { consentNeeded } from '@bridge/core/mcp/session-tools/consent.mjs';

// 操作表由服务端（agent-api/http.mjs）登记；这里不 import ops/index.mjs——它会挂常驻句柄，ACP 客户端的单测进程就退不出了。
// 操作表还没登记时查不到 → 一律按「要审批」处理（偏保守）。
//
// 只认工具名字段、整串匹配，绝不看标题：agy 跑命令（run_command）时审批的 title 就是命令原文，
// 标题里出现 mcp_bridge_browser 字样不代表这是 bridge 的工具（11-19 实测：按标题匹配会让带这串字的命令免审批直接执行）。
// 审批请求里的 name 一定有值（mcp_bridge_<工具>）。agy 给「同名但配置不同」的服务起的哈希名
//（mcp_bridge_<8 位哈希>_<工具>）不在放行之列——那不一定是 bridge 自己这一份，交给用户点。
const BRIDGE_TOOL_RE = /^mcp_bridge_([a-z0-9_]+)$/;

/** 从 agy 的审批请求里认出 bridge 工具名（只看 name，如 mcp_bridge_browser → browser）；不是返回 ''。 */
export function bridgeToolOf(toolCall = {}) {
  const m = BRIDGE_TOOL_RE.exec(String(toolCall?.name || '').trim());
  return m ? m[1] : '';
}

const ALWAYS = new Set([
  'media_image', 'media_video', 'media_speech', 'media_music', 'media_models', 'media_result',
  'ui_view', 'ui_open', 'ui_toast',
  'phone_list', 'phone_read', 'phone_scan',
  'browser', 'workspace', 'visualize_read_me', 'visualize_show_widget', 'web_search',
  'manual', 'tool_docs',
  'device_devices', 'device_inspect', 'device_browser',
  'list_sessions', 'read_session', 'dismiss_task', 'stop_session',
  'pr_status',
  'project_memory_read', 'project_memory_write', 'project_memory_delete',
]);
// 没人看着的一轮（插件代跑）只免这几样：出图配音、画图表、搜网、查手册。话是外人递进来的（群聊、网页），
// 看别的会话、看电脑屏幕、经 call 读 bridge 的数据都等于把这个账号的东西交出去。插件要用就自己写审批策略放行。
const UNATTENDED = new Set(['media_image', 'media_video', 'media_speech', 'media_music', 'media_models', 'media_result', 'visualize_read_me', 'visualize_show_widget', 'web_search', 'manual', 'tool_docs']);
// 手机操控（groups/phone.mjs）里只看 / 只问 / 只记经验的动作；与那边的 PHONE_READ_ACTIONS 同一张表（这里不 import 它：那边引了整套手机工具）
const PHONE_READ = new Set(['devices', 'screen', 'clipboard_get', 'recall', 'learn', 'wait', 'confirm']);

// 会话协作里会派活 / 发消息的两样：「先问我」开着才要卡（协作空间外恒为开，老口径）
const COLLAB_WRITE = new Set(['start_session', 'send_message']);

// 要用户点头的管会话调用：规则只在核心写一份（mcp/session-tools/consent.mjs，Codex 的审批层同用）
export { consentNeeded as needsConsent };

// agy 审批请求里的工具 → { tool: 原工具名, args: 原工具的参数 }（合并工具按 action 展开，改过名的参数换回原名）
function memberCall(toolCall = {}) {
  const name = bridgeToolOf(toolCall);
  const x = expandFamilyCall(name, toolCall?.args);
  if (x) return { tool: x.member || name, args: x.args };
  return { tool: name, args: toolCall?.args && typeof toolCall.args === 'object' ? toolCall.args : {} };
}

/** 这张审批卡是不是管会话里要用户点头的那几样（acp/client.mjs 据此一定上卡、不给「始终允许」，agent 也不能替用户答）。 */
export function isConsentTool(toolCall = {}) {
  return !!consentCallOf(toolCall);
}

/**
 * 这张卡只能用户本人答吗：插件的审批策略标了 userOnly，或是管会话里要用户点头的那几样。
 * 不列给助手、助手也不能代答；判断出错时按「只能本人答」。anyone = 弹卡时设置里关着「敏感操作须本人批准」，谁都能答。
 */
export function userOnlyCard(perm) {
  if (perm?.anyone === true) return false;
  try { return perm?.userOnly === true || isConsentTool(perm?.toolCall || {}); } catch { return true; }
}

/** 要用户点头的卡 → { tool: 原工具名, args: 原工具的参数 }（用户答应后按它记一笔同意，见 consent-approvals.mjs）；不是回 null。 */
export function consentCallOf(toolCall = {}) {
  const c = memberCall(toolCall);
  return c.tool && consentNeeded(c.tool, c.args) ? c : null;
}

/**
 * 会话协作里派活 / 发消息的调用吗：开会话、发消息（合并工具按 action 认），以及经 call 调 chat.send。
 * 协作空间里开着「先问我」时这几样一定上卡、完全放行也不越过（acp/client.mjs _routePermission，整分支审查 M2）。
 */
export function isCollabAskTool(toolCall = {}) {
  const tool = memberToolName(bridgeToolOf(toolCall), toolCall?.args);
  if (COLLAB_WRITE.has(tool)) return true;
  return tool === 'call' && String(toolCall?.args?.op || '') === 'chat.send';
}

// 审批选项里「始终允许」那一类（kind 是 allow_always，或 optionId 写着 always 的允许项）：严格「先问我」时不给
export function isAlwaysAllowOption(o) {
  const kind = String(o?.kind || '');
  if (kind === 'allow_always') return true;
  return kind.startsWith('allow') && /always/i.test(String(o?.optionId || ''));
}

/**
 * 这次调用要不要替用户直接允许。args = agy 带来的工具参数（rawInput）。
 * askFirst：这一轮所在文件夹的「先问我」（collabPolicy(ctx, 工作目录, 'agy').askFirst，由 runAgyChat 算好挂在 turn 上）；
 * 缺省 true = 开会话、发消息照旧弹卡。
 * unattended：没人看着的一轮，免审批的范围缩到 UNATTENDED，外加发起这一轮的插件（plugin）自己登记的只读工具；
 * 别的插件的只读工具也可能读出私人数据（收件箱、通讯录），照样要审批。
 */
export function bridgeToolAutoAllow(toolCall = {}, { askFirst = true, unattended = false, plugin = '' } = {}) {
  // 合并工具（pr / project_memory / phone_files）按 action 换回原工具名再判，口径与合并前一样；action 不认识就按合并名判（要审批）
  const tool = memberToolName(bridgeToolOf(toolCall), toolCall?.args);
  if (!tool) return false;
  if (unattended) return UNATTENDED.has(tool) || (!!plugin && tool.startsWith('plugin_') && isDynamicReadOnly(tool, plugin));
  if (ALWAYS.has(tool)) return true;
  if (COLLAB_WRITE.has(tool)) return askFirst === false;
  // 管会话：撤得回的免卡，要用户点头的上卡
  if (tool === 'manage_session' || tool === 'configure_session') return !consentNeeded(tool, memberCall(toolCall).args);
  if (tool === 'call') {
    const name = String(toolCall.args?.op || '');
    // 调试模式记反馈：只往服务端的反馈文件夹里写一份说明（只给主机管理员），每记一条都弹审批的话调试模式没法用
    if (name === 'feedback.harness' || name === 'feedback.collab') return true;   // 协作调试记反馈同理（12-09）
    const op = getOp(name);
    return !!op && op.access === 'read';
  }
  if (tool === 'phone_control') return PHONE_READ.has(String(toolCall.args?.action || ''));
  if (tool.startsWith('plugin_')) return isDynamicReadOnly(tool);
  return false;
}
