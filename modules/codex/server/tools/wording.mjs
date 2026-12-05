// 工具说明、工具返回、转给 Codex 的会话消息都是照 Claude 写的（mcp__<服务>__<工具>、AskUserQuestion、Bash……），
// 原样给 Codex，模型会去找不存在的工具。这里统一改成 Codex 这边实际的名字：
//   mcp__bridge__<工具> → bridge.<工具>；mcp__<服务>__<工具> → bridge_<服务>.<工具>（中枢的命名空间与 Claude 的服务键一一对应）。
// 只改中枢里真有的那几组；别的服务（快照、Claude in Chrome、扩展中心连接器）在 Codex 这边不存在，保留原样。

// 中枢下发的组 = Claude 的这些服务键（hub.mjs 的 HUB_GROUPS 用同一份名字）
export const HUB_SERVER_KEYS = Object.freeze([
  'bridge', 'browser', 'terminal', 'workspace', 'device', 'visualize', 'media',
  'sessions', 'phone', 'phoneControl', 'pr', 'project',
]);
const KEYS = HUB_SERVER_KEYS.join('|');

/** Claude 的服务键 → Codex 的命名空间。 */
export function namespaceOf(serverKey) {
  return serverKey === 'bridge' ? 'bridge' : `bridge_${serverKey}`;
}

const WORDING = [
  [new RegExp(`mcp__(${KEYS})__\\*`, 'g'), (m, k) => `${namespaceOf(k)}.*`],
  [new RegExp(`mcp__(${KEYS})__([A-Za-z0-9_]+)`, 'g'), (m, k, t) => `${namespaceOf(k)}.${t}`],
  [new RegExp(`mcp__(${KEYS})__`, 'g'), (m, k) => `${namespaceOf(k)}.`],
];
// 不带 mcp__ 前缀、但同样只在 Claude 分页成立的说法（Claude 自带工具名、界面位置）
const WORDING_PLAIN = [
  [/先用 AskUserQuestion 确认/g, '先在对话里问用户、得到同意再做'],
  [/用 AskUserQuestion 确认/g, '在对话里问用户确认'],
  [/【务必】用 AskUserQuestion 让用户逐项确认/g, '【务必】先在对话里列出来让用户逐项确认'],
  [/用 AskUserQuestion 跟用户确认/g, '在对话里跟用户确认'],
  [/（主对话用 AskUserQuestion；子 agent 用 phone_confirm）/g, '（用 phone_confirm）'],
  [/子 agent 用它代替 AskUserQuestion。?/g, ''],
  [/AskUserQuestion/g, '在对话里问用户'],
  [/prefer your own Bash tool/g, 'prefer your own shell tool'],
  [/Read\/Write\/Edit\/Bash/g, '你自己的读写文件与命令工具'],
  [/Read\/Write\/Edit/g, '你自己的读写文件工具'],
  [/普通 Read\/Edit/g, '你自己的改文件工具'],
  [/你自己的 Bash/g, '你自己的命令工具'],
  [/你（Claude）/g, '你'],
  // 侧边浏览器「用户现在看不到」的提示：Codex 分页没有 Ctrl+Shift+B，手机上也没有眼睛键
  [/桌面端按 Ctrl\+Shift\+B 或点工作台的浏览器卡片，手机上点顶栏的眼睛键/g, '点侧边工作区里的「浏览器」卡片'],
];

/** 把照 Claude 写的工具名与说法改成 Codex 这边成立的（工具说明、返回文字、转来的消息都过一遍）。 */
export function codexWording(text) {
  let s = String(text ?? '');
  if (s.includes('mcp__')) for (const [re, to] of WORDING) s = s.replace(re, to);
  for (const [re, to] of WORDING_PLAIN) s = s.replace(re, to);
  return s;
}

/** MCP CallToolResult 里的文字段逐段改口（图片等原样）。 */
export function rewordResult(result) {
  if (!result || !Array.isArray(result.content)) return result;
  return { ...result, content: result.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: codexWording(c.text) } : c)) };
}
