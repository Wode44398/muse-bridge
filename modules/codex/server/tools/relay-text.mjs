// 转来的消息（会话协作的信封、CI 事件）开的那一轮：开头那句协议原文，与从信封里读「谁发来的、说了什么」。
// 纯函数、不 import 驱动 / 号池：总线 codex.run（agents/codex/gen.mjs）也要用，放在 deliver.mjs 里会成环。

import { sourceOfEnvelope } from '@bridge/core/runtime/session-family/envelopes.mjs';
import { plainSummary } from '@bridge/core/runtime/notices.mjs';

// 送进去的话不是用户本人打的：开头一句说清，界面上那条「用户消息」也看得懂；会话协作据此认出「转来的轮」。
// 协议原文：前端（lib/codex 的转来消息识别）逐字认它，改这里要一起改。
export const RELAY_NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';

const OPEN_RE = /<(session-message|note)\b[^>]*>/;

/** 信封正文的一行摘要（第一个 <session-message> / <note> 里的正文，去掉 Markdown 与标签）；不是信封回 ''。 */
export function relayDigest(text, n = 199) {
  const s = String(text || '');
  const m = OPEN_RE.exec(s);
  if (!m) return '';
  const rest = s.slice(m.index + m[0].length);
  const end = rest.indexOf(`</${m[1]}>`);
  return plainSummary(end >= 0 ? rest.slice(0, end) : rest, n);
}

const cache = new WeakMap();   // gen → { text, v }（userText 不变就不重算：总线 codex.run 一轮会发好几次）
/**
 * 这一轮是会话协作转来的消息开的：{ source, digest }（source = sourceOfEnvelope 的结果，digest = 正文摘要）；
 * 不是转来的、或是转来的但不是会话信封（CI 事件等）回 null。
 */
export function relayOfGen(gen) {
  try {
    const text = String(gen?.userText || '');
    if (!text.startsWith(RELAY_NOTE)) return null;
    const hit = gen && typeof gen === 'object' ? cache.get(gen) : null;
    if (hit && hit.text === text) return hit.v;
    const source = sourceOfEnvelope(text);
    const v = source ? { source, digest: relayDigest(text) } : null;
    if (gen && typeof gen === 'object') cache.set(gen, { text, v });
    return v;
  } catch { return null; }
}
