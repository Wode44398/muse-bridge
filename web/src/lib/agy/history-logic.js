// 分页历史的纯逻辑：尾页与已加载内容的合并、整列签名。
// 消息上的 hi 是它在整条会话里的绝对下标；本机刚跑出来的那一轮没有 hi，等服务端定稿后由尾页取代。

/** 整列消息的内容签名：两列签名相同就不必换数组（换了会整列重排）。 */
export function agyMessagesSignature(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return list.map((m) => {
    if (!m) return '';
    if (m.role === 'user') return `u:${(m.text || '').length}:${(m.atts || []).length}`;
    const b = Array.isArray(m.blocks) ? m.blocks.length : 0;
    const a = Array.isArray(m.attachments) ? m.attachments.length : 0;
    return `a:${m.status || ''}:${(m.md || '').length}:${(m.thinking || '').length}:${b}:${a}:${m.stats?.ms ?? ''}`;
  }).join('|');
}

const bodyLength = (m) => String((m?.role === 'user' ? m?.text : m?.md) || '').length;

/**
 * 把新取到的尾页（从绝对下标 start 起）接到已加载的更早消息后面。
 * 只有 start 那条两边都有、且角色与文本长度一致才接：首条纯图的会话在跑与空闲时下标差 1，
 * 光看下标连续会重复或漏掉一条。接不上就只用新尾页，更早的可以再往前翻。
 */
export function mergeTail(current, tail, start) {
  const at = current.findIndex((m) => m?.hi === start);
  if (at <= 0 || !tail.length) return tail;
  const older = current.slice(0, at);
  if (older.some((m, k) => m?.hi !== start - at + k)) return tail;
  if (current[at].role !== tail[0].role || bodyLength(current[at]) !== bodyLength(tail[0])) return tail;
  return [...older, ...tail];
}
