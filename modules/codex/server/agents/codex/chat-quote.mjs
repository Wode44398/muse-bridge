// 引用的对话（任何一家的会话拖进 Codex 输入栏）：附件是被引那一家整理出的 Markdown，落在 uploads 的
// <ts>-chatref-<agent>~<id>--<标题>.md（存盘名格式见 @bridge/core/runtime/chat-ref.mjs）。
//   · 侧车里记 kind:'chat' + 被引的是哪一家的哪条会话：重开线程时气泡照样画成对话卡、点了去那一家打开；
//     前端没带这几个字段的（无头转来的轮、老前端）按存盘名认回来。
//   · 提示词里给这类路径加「引用的对话」标注（同 src/agents/claude/turn-input.mjs）：让模型知道那是另一段对话的完整记录，先读再答。

import { REF_AGENTS, parseChatRefPath } from '@bridge/core/runtime/chat-ref.mjs';

const MAX_ID = 80;

/**
 * 请求里一条附件的引用字段 → { quote: true, quoteId, quoteAgent }；不是引用的对话返回 {}。
 * kind:'chat' 的照前端给的认（quoteAgent 只收四家、quoteId 截 80），缺的从存盘名补；没写 kind 的只看存盘名。
 */
export function quoteFieldsOf(item) {
  if (!item || typeof item.path !== 'string') return {};
  const ref = parseChatRefPath(item.path, 'codex');
  if (item.kind !== 'chat' && !ref) return {};
  const agent = REF_AGENTS.includes(item.quoteAgent) ? item.quoteAgent : (ref?.agent || 'codex');
  const id = (typeof item.quoteId === 'string' && item.quoteId.trim() ? item.quoteId.trim() : (ref?.id || '')).slice(0, MAX_ID);
  if (!id) return {};
  return { quote: true, quoteId: id, quoteAgent: agent };
}

/** 是不是引用的对话（只看存盘名） */
export const isQuotePath = (p) => !!parseChatRefPath(p, 'codex');

/** 本轮附件说明（只列已过守卫的路径）：引用的对话行尾标注，并补一句先读它再答。没有附件回 ''。 */
export function attachmentNote(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return '';
  const anyQuote = list.some(isQuotePath);
  return '本轮附件（只处理这些已授权路径）'
    + (anyQuote ? '；标注「引用的对话」的是用户从另一段对话拖过来的完整记录（Markdown），先读它了解那段对话的来龙去脉，再结合用户这条消息作答' : '')
    + '：\n' + list.map((p) => (isQuotePath(p) ? `- ${p}  ← 引用的对话` : '- ' + p)).join('\n') + '\n\n';
}
