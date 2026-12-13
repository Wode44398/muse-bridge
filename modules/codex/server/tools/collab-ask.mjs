// 「先问我」（会话协作落地方案第 5 节）：这个 Codex 会话的目录在协作空间里、空间开着 askFirst 时，开会话 / 给别的会话发消息
// （bridge_sessions.start_session / send_message，以及 bridge.call 的 chat.send）先弹审批卡，不给「始终允许」（hub.mjs 的 mustAsk）。
// 协作空间外 collabPolicy 对 Codex 恒为 askFirst:false → 老行为（会话工具免卡，chat.send 照常按写操作问）。
// 每次工具调用都会判：collabPolicy 读协作空间登记有按文件 mtime 的缓存，常数级。

import { collabPolicy } from '@bridge/core/collab/spaces.mjs';

export function collabAskFirst(ctx, gen) {
  try { return collabPolicy(ctx, gen?.cwd || '', 'codex').askFirst === true; } catch { return false; }
}
