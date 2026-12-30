// 连接器工具的公共件：连接上下文（conn）、影子轮、工具名改口、结果截断与小工具。
//
// conn（每个 HTTP 请求现拼，见 endpoint.mjs）：
//   { ctx, identity, owner, scope: 'full'|'bridge', grant: { id, clientName, clientHost, via, device }, client: 显示名, origin, settings }
//
// 影子轮：bridge 原有的进程内工具（设备、浏览器、终端、工作区、媒体）都要一个「这一轮」（gen）——取会话 id、往对话流里推活动。
// 连接器没有 bridge 会话，拿不到 gen 时它们会退回 getCurrentGen()，也就是用户此刻正在跑的某个对话：浏览器活动、生成的媒体会串进那个对话。
// 所以每条授权给一个不登记进 gen 表的影子轮：会话 id 是 connector-<授权>，推给它的事件没人订阅、每次调用后清空。

export const MAX_TEXT = 60_000;   // claude.ai 单个工具结果上限约 25k token：文本留在这以内

const shadows = new Map();   // grantId → gen
export function shadowGen(conn) {
  const id = conn?.grant?.id || 'anon';
  let g = shadows.get(id);
  if (!g) {
    g = {
      sessionId: 'connector-' + id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40), userText: '', events: [], subscribers: new Set(),
      abort: new AbortController(), done: false, startedAt: Date.now(), connector: true, turnOrigin: null, turnClient: null,
    };
    shadows.set(id, g);
    while (shadows.size > 200) shadows.delete(shadows.keys().next().value);
  }
  g.cwd = conn?.ctx?.cwd || '';
  g.userText = conn?.client || '';
  return g;
}
export function scrubShadow(conn) {
  const g = shadows.get(conn?.grant?.id || 'anon');
  if (g) g.events.length = 0;
}

// 原工具说明是照 Claude 分页写的（mcp__<服务>__<工具>、Read / Write / Bash），改成连接器里实际的名字
const WORDING = [
  [/mcp__phoneControl__phone_([a-z_]+)/g, 'phone(action:"$1")'],
  [/mcp__phoneControl__\*/g, 'phone'],
  [/mcp__phone__\*/g, 'phone'],
  [/mcp__device__devices/g, 'devices'],
  [/mcp__device__\*/g, 'device_*'],
  [/mcp__device__([a-z_]+)/g, 'device_$1'],
  [/mcp__(browser|terminal|workspace)__\1/g, '$1'],
  [/mcp__media__\*/g, 'generate_*'],
  [/mcp__media__([a-z_]+)/g, '$1'],
  [/mcp__bridge__manual/g, 'bridge_manual'],
  [/mcp__bridge__call/g, 'bridge_call'],
  [/mcp__sessions__\*/g, 'delegate'],
  [/mcp__sessions__start_session/g, 'delegate'],
  [/Claude 自己的 Read \/ Write \/ Bash/g, 'read_file / write_file / run_command'],
  [/(?<![\w/])Read \/ Write \/ Bash(?![\w/])/g, 'read_file / write_file / run_command'],
  [/prefer your own Bash tool/g, 'prefer run_command'],
  [/用 AskUserQuestion 确认/g, '在对话里问用户确认'],
  // 设备工具里讲的是 bridge 会话的「输入框下方的设备芯片」：连接器没有，对应的是 devices 的 use 与设置里的默认设备
  [/会话连接的那台（输入框下方的设备芯片）/g, '这条授权连接的那台（devices 的 use 选过的，或 设置 › Agent 接入 › MCP 接入 里的默认设备）'],
  [/请用户在输入框下方的设备芯片里选一台，或者调 devices\(use=设备名\) 连上/g, '调 devices(use:"设备名") 连上一台，或请用户在 设置 › Agent 接入 › MCP 接入 里设默认设备'],
  [/请在输入框下方的设备芯片里重新选/g, '调 devices(use:"设备名") 重新选一台'],
  [/输入框下方的设备芯片/g, 'devices 的 use'],
  [/这条消息发自：未知（这一轮没有记到发送端）/g, '这条消息发自：bridge 连接器（对方的客户端，不是用户登记的某台设备；用户此刻在用哪台电脑要问他）'],
  [/看这条消息发自哪台客户端，再定操作哪台/g, '看有哪几台、默认是哪台，再定操作哪台'],
  [/先用 AskUserQuestion 确认/g, '先在对话里问用户、得到同意再做'],
];
export function reword(text) {
  let s = String(text ?? '');
  for (const [re, to] of WORDING) s = s.replace(re, to);
  return s;
}
export function rewordResult(r) {
  if (!r || !Array.isArray(r.content)) return r;
  return { ...r, content: r.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: reword(c.text) } : c)) };
}

export const text = (t) => ({ content: [{ type: 'text', text: clip(String(t)) }] });
export const fail = (t) => ({ content: [{ type: 'text', text: clip(String(t)) }], isError: true });
export function clip(s, max = MAX_TEXT) {
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n…（结果太长，截在前 ${max} 字；缩小范围或分段再取）`;
}
/** 工具结果整体截断：文本块按总量截，图片原样（claude.ai 能看图）。 */
export function capResult(r) {
  if (!r || !Array.isArray(r.content)) return r;
  let budget = MAX_TEXT;
  const out = [];
  for (const c of r.content) {
    if (c && c.type === 'text' && typeof c.text === 'string') {
      if (budget <= 0) continue;
      const t = c.text.length > budget ? c.text.slice(0, budget) + '\n…（结果太长，后面截掉了）' : c.text;
      budget -= t.length;
      out.push({ ...c, text: t });
    } else out.push(c);
  }
  return { ...r, content: out };
}

export const oneLine = (s, n = 200) => {
  const v = String(s ?? '').replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n) + '…' : v;
};
export function briefArgs(args, n = 300) {
  try { return oneLine(JSON.stringify(args ?? {}), n); } catch { return ''; }
}

/** MCP 工具名：只用字母数字下划线连字符，≤64。 */
export const safeToolName = (s) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);

export function _resetShadowsForTest() { shadows.clear(); }
