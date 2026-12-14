// 工具说明、工具返回、转给 agy 的会话消息都是照 Claude 写的（mcp__<服务>__<工具>、AskUserQuestion……），
// 原样给 agy，模型会去找不存在的工具。这里统一改成 agy 这边实际的名字（模型看到的是 mcp_bridge_<下面的名字>）。

const SESS_NAMES = Object.freeze({
  start_session: 'sessions(action:"start")',
  send_message: 'sessions(action:"send")',
  list_sessions: 'sessions(action:"list")',
  read_session: 'sessions(action:"read")',
  dismiss_task: 'sessions(action:"dismiss")',
  configure_session: 'sessions(action:"configure")',
  stop_session: 'sessions(action:"stop")',
  manage_session: 'sessions(action:"manage")',
});
const WORDING = [
  [/[；，]?另开并行会话优先用 `?mcp__sessions__start_session`?[；。]?/g, (m) => (m.endsWith('。') ? '。' : m.startsWith('；') && m.endsWith('；') ? '；' : '')],
  [/操作手机用 `?mcp__phoneControl__\*`?(，读写手机文件用 `?mcp__phone__\*`?)?(，这两组只在可用时才有)?/g, '操作手机用 phone_control，读写手机上已授权的文件用 phone_files（这两样只在可用时才有）'],
  [/mcp__phoneControl__phone_([a-z_]+)/g, 'phone_control(action:"$1")'],
  [/mcp__phoneControl__\*/g, 'phone_control'],
  [/mcp__sessions__(start_session|send_message|list_sessions|read_session|dismiss_task|configure_session|stop_session|manage_session)/g, (m, n) => SESS_NAMES[n]],
  [/mcp__sessions__([a-z_]+)/g, '$1'],
  [/mcp__pr__(get_status|bind_pr|unbind_pr|set_monitor|set_auto_merge|sync_with_base_branch)/g, (m, n) => PR_NAMES[n]],
  [/mcp__project__memory_([a-z]+)/g, 'project_memory(action:"$1")'],
  [/mcp__media__generate_(image|video|speech|music)/g, 'media(action:"$1")'],
  [/mcp__media__\*/g, 'media'],
  [/mcp__media__/g, 'media_'],
  [/mcp__device__/g, 'device_'],
  [/mcp__visualize__/g, 'visualize_'],
  [/mcp__bridge__(manual|call)/g, '$1'],
  [/mcp__(browser|terminal|workspace)__\1/g, '$1'],
  [/mcp__(browser|terminal|workspace)__\*/g, '$1'],
  [/mcp__phone__(list|read|write|scan|delete)/g, 'phone_files(action:"$1")'],
  [/mcp__phone__/g, 'phone_'],
];
// 拉取请求组在 agy 这边的名字（groups/pr.mjs 的六样，对 agy 合并成一个 pr 工具，见 catalog.mjs）
export const PR_NAMES = Object.freeze({
  get_status: 'pr(action:"status")', bind_pr: 'pr(action:"bind")', unbind_pr: 'pr(action:"unbind")',
  set_monitor: 'pr(action:"set_monitor")', set_auto_merge: 'pr(action:"set_auto_merge")', sync_with_base_branch: 'pr(action:"sync_base")',
});
// 不带 mcp__ 前缀、但同样只在 Claude 分页成立的说法（工具名、界面位置）
const WORDING_PLAIN = [
  // 会话协作对 agy 合并成了 sessions 一个工具：核心回执里不带前缀的成员名（如「用 list_sessions 看 id」）也换掉。
  // send_message 不换：agy 自带同名工具（发给它自己的子代理），裸写时分不清指的是哪个。
  [/(?<![\w.])(start_session|list_sessions|read_session|dismiss_task|configure_session|stop_session|manage_session)(?![\w(])/g, (m, n) => SESS_NAMES[n]],
  // manage_session 自己的 action 参数在合并工具里写作 op（catalog.mjs renames）：核心文案里「manage_session action:"answer"」「manage_session 的 action」跟着换
  [/sessions\(action:"manage"\)\s*action:\s*"([a-z_]+)"/g, 'sessions(action:"manage", op:"$1")'],
  [/sessions\(action:"manage"\)\s*的\s*action/g, 'sessions(action:"manage") 的 op'],
  [/先用 AskUserQuestion 确认/g, '先在对话里问用户、得到同意再做'],
  [/用 AskUserQuestion 确认/g, '在对话里问用户确认'],
  [/prefer your own Bash tool/g, 'prefer your own command tool'],
  // 侧边浏览器「用户现在看不到」的提示：Antigravity 页没有 Ctrl+Shift+B，手机上也没有眼睛键
  [/桌面端按 Ctrl\+Shift\+B 或点工作台的浏览器卡片，手机上点顶栏的眼睛键/g, '点右上角侧边工作区里的「浏览器」卡片（手机上先点顶栏的工作区按钮）'],
];

function reword(text) {
  let s = text;
  if (s.includes('mcp__')) for (const [re, to] of WORDING) s = s.replace(re, to);
  for (const [re, to] of WORDING_PLAIN) s = s.replace(re, to);
  return s;
}

// 会话协作信封的开标签（<session-message …> / <note …>）原样跳过：属性里的标题、名字是别的会话起的，可能正好含
// list_sessions 这类词，改写会塞进带双引号的 sessions(action:"list")，把属性截断、信封就坏了。
// 属性值里的尖括号已被内核换成 ‹ ›（session-family/envelopes.mjs attr），所以 [^>]* 一定止于这个标签自己的 >。
const ENVELOPE_OPEN = /<(?:session-message|note)\b[^>]*>/g;

/** 把照 Claude 写的工具名改成 agy 这边实际的名字（工具说明、返回文字都过一遍）。信封开标签里的属性不动。 */
export function agyWording(text) {
  const s = String(text ?? '');
  if (!s.includes('<session-message') && !s.includes('<note')) return reword(s);
  let out = '';
  let last = 0;
  for (const m of s.matchAll(ENVELOPE_OPEN)) {
    out += reword(s.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + reword(s.slice(last));
}

export function rewordResult(result) {
  if (!result || !Array.isArray(result.content)) return result;
  return { ...result, content: result.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: agyWording(c.text) } : c)) };
}
