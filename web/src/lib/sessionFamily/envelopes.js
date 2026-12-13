// Claude 页气泡里的信封：转调四个分页共用的 lib/collab/envelope.js（纯函数，无 rune，node:test 直接测）。
//
// 和共用解析的差别只有一处：看板块（<group-board>，规划者被唤醒时附在整包末尾的工作笔记）只给模型看，
// 这里认出来、从气泡里拿掉，不交给卡片——内容在工作组详情里看。
// part.agent 为 '' 表示「和收信的同一家」，在 Claude 页就是 Claude（调 openAgentSession 之前换成 'claude'，见 agentOfPart）。
import { hasEnvelope, parseEnvelopes } from '../collab/envelope.js';

/** 文字里有没有要换成卡片 / 要藏掉的信封（含 session-hint、group-board）。 */
export const hasSessionEnvelope = hasEnvelope;

/**
 * → { parts, rest }
 *   parts[i] = { kind: 'message', from, agent, name, title, relation, brief, call, body }
 *            | { kind: 'event', receipt, notes: [{ from, agent, name, title, status, call, driver?, receipt, text }] }
 *            | { kind: 'peer', from, name, fromSession, source, body }
 *   看板块不在 parts 里；rest = 用户自己打的字。
 */
export function parseSessionText(text) {
  const { parts, rest } = parseEnvelopes(text);
  return { parts: parts.filter((p) => p.kind !== 'board'), rest };
}

/** 信封里的 agent（'' = 同一家）→ Claude 页上的那一家。 */
export const agentOfPart = (agent) => agent || 'claude';

/** 这个 from 能不能点：没开成的别家会话回报里 from 是调用号（call_…），不是会话。 */
export const openableFrom = (from) => !!from && !/^call_/.test(String(from));
