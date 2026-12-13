// agy 的通用 MCP 调用工具 call_mcp_tool：模型不直接调 mcp_<服务名>_<工具>，而是调它，在参数里写
// ServerName / ToolName / Arguments（Arguments 有时是一段 JSON 字符串）。bridge 各处的口径——成员进程的工具调用守卫、
// 审批免卡、插件审批策略、展示与协作在跑表——都是按 mcp_bridge_<工具> 写的，这里把「经它调 bridge 自己那份服务」的调用
// 还原成同名直调，各处只维护一份口径。只做解析，不 import 别的模块：守卫、事件转换都引它。

// bridge 注入给 agy 的 MCP 服务名（mcp/config.mjs buildAgyBridgeMcpServers）
export const AGY_BRIDGE_SERVER = 'bridge';
export const CALL_MCP_TOOL = 'call_mcp_tool';

// 参数名的比对口径：agy 是 Go 写的，它的 JSON 解码认字段名时不分大小写（还会把 ſ、开尔文符号 K 折成 s、k），
// 下划线写法也可能被认。所以 servername / Server_Name 这类写法都当成同一个字段；同一字段出现两次（值可能不同、
// 不知道 agy 取哪个）就认不出来。
const foldKey = (k) => String(k).replace(/ſ/g, 's').replace(/K/g, 'k').toLowerCase().replace(/_/g, '');

function pickField(args, want) {
  const hits = Object.keys(args).filter((k) => foldKey(k) === want);
  if (hits.length > 1) return { dup: true };
  return { value: hits.length ? args[hits[0]] : undefined };
}

/**
 * 解析一次 call_mcp_tool 的参数。
 * 返回 { server, tool, args, bridge, name }：bridge = 调的是 bridge 自己那份服务，name = 对应的直调名（mcp_bridge_<工具>）；
 * 认不出来返回 { error }（调用方据此拒绝或原样展示，不能当成 bridge 的工具放过）。
 */
export function parseCallMcpTool(rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
  if (!args) return { error: '认不出这次 call_mcp_tool 调用的参数，已拒绝。' };
  const s = pickField(args, 'servername');
  const t = pickField(args, 'toolname');
  const a = pickField(args, 'arguments');
  if (s.dup || t.dup || a.dup) return { error: 'call_mcp_tool 的参数里有重复的字段，已拒绝。' };
  const server = typeof s.value === 'string' ? s.value.trim() : '';
  const tool = typeof t.value === 'string' ? t.value.trim() : '';
  if (!server || !tool) return { error: 'call_mcp_tool 没有给出服务名或工具名，已拒绝。' };
  if (!/^[A-Za-z0-9_]+$/.test(tool)) return { error: `call_mcp_tool 的工具名「${tool.slice(0, 80)}」不合规范，已拒绝。` };

  let inner = a.value;
  if (typeof inner === 'string') {
    try { inner = JSON.parse(inner); } catch { return { error: 'call_mcp_tool 的 Arguments 不是合法的 JSON，已拒绝。' }; }
  }
  if (inner === undefined || inner === null) inner = {};
  if (typeof inner !== 'object' || Array.isArray(inner)) return { error: 'call_mcp_tool 的 Arguments 必须是一个对象，已拒绝。' };

  const lower = tool.toLowerCase();
  return { server, tool, args: inner, bridge: server === AGY_BRIDGE_SERVER, name: `mcp_bridge_${lower}` };
}

/**
 * 展示、审批、统计用：经 call_mcp_tool 调 bridge 自己那份服务的，还原成 { name: 'mcp_bridge_<工具>', args: 内层参数 }；
 * 别的服务、认不出来的、本来就不是 call_mcp_tool 的，原样返回（照常走审批卡，不会被当成 bridge 的工具免审批）。
 */
export function bridgeCallView(name, args) {
  if (String(name || '').trim().toLowerCase() !== CALL_MCP_TOOL) return { name, args };
  const c = parseCallMcpTool(args);
  if (c.error || !c.bridge) return { name, args };
  // agy 给每次调用加的一句摘要（toolSummary）写在外层：直调时它在参数里，展示靠它，搬进来（比对参数时各处本就忽略它）
  const summary = typeof args.toolSummary === 'string' ? args.toolSummary : '';
  return { name: c.name, args: summary && c.args.toolSummary === undefined ? { ...c.args, toolSummary: summary } : c.args };
}
