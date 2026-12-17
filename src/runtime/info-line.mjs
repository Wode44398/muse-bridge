// 对话流里的两种小标记，直播（agents/claude/frames.mjs）与历史重建（routes/sessions/history-parse.mjs）共用一份规则：
//
// ① 系统提示行：CLI 的 system/informational（官方终端里那行灰字）。level：info 只在终端的转录模式里出现，不显示；
//    notice 灰字；suggestion / warning 更醒目。tag 是功能标记（settings_not_in_effect、hook_no_verdict、
//    managed_hooks_not_loaded、managed_mcp_arrived、auto_compact_window…），不认识的照常显示。
//    直播帧与 transcript 里的 system/informational 记录同形（content / level / tag），但不是每一条都落盘——
//    落了的历史重开能还原，没落的只在当轮看得到。
// ② 半截回答：一条 assistant 消息流到一半断了（stop_reason 没来）。直播帧是 aborted:true，transcript 记录是
//    isAbortedMidStream:true。用户自己按停止也会这样标，那种不算——直播看本轮是不是我们打断的，历史看紧跟着的
//    「[Request interrupted by user]」。

const LEVELS = new Set(['notice', 'suggestion', 'warning']);
const MAX = 2000;

// → { level, tag, text, toolUseId } 或 null（不显示）。
export function infoLine(o) {
  if (!o || o.type !== 'system' || o.subtype !== 'informational') return null;
  const level = LEVELS.has(o.level) ? o.level : '';
  if (!level) return null;
  const text = String(o.content == null ? '' : o.content).replace(/\r\n/g, '\n').trim();
  if (!text) return null;
  return {
    level,
    tag: typeof o.tag === 'string' ? o.tag : '',
    text: text.length > MAX ? text.slice(0, MAX) + '…' : text,
    toolUseId: typeof o.tool_use_id === 'string' ? o.tool_use_id : '',
  };
}

// 这条 assistant 消息是不是流到一半断掉的、并且断之前已经流出了正文（只有思考或工具调用的不标——没有半截字可看）。
export function cutReply(o) {
  if (!o || o.type !== 'assistant' || !(o.aborted === true || o.isAbortedMidStream === true)) return false;
  const c = o.message && o.message.content;
  return Array.isArray(c) && c.some((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim());
}

export const USER_INTERRUPT_RE = /^\s*\[Request interrupted by user/;
