// 插件（ctx.chat.run({ agent:'agy' })）带给模型的说明：运行环境、回复格式、插件自己的 prompt。
// agy 的系统提示只在挂载会话时带一次，同一段会话里用户和插件又会轮流说话，所以每一轮跟在那句话后面发。
// 放在后面、包成一段：agy 按开头给会话起标题，放前面几十条标题就全是同一句；显示、搜索、对历史时靠标签整段剥掉。
const OPEN = '<bridge-plugin-note>', CLOSE = '</bridge-plugin-note>';
// 那句话是外人递进来的：里面照抄标签的话，会被当成插件的说明，或把后面的内容从界面上藏起来
const defang = (s) => String(s || '').replace(/<(\/?)bridge-plugin-note>/gi, '‹$1bridge-plugin-note›');

export function withPluginNote(message, note) {
  if (!String(note || '').trim()) return String(message ?? '');
  return `${defang(message)}\n\n${OPEN}\n${defang(note).trim()}\n${CLOSE}`.trimStart();
}

export function stripPluginNote(text) {
  const s = String(text ?? ''), end = s.trimEnd();
  if (!end.endsWith(CLOSE)) return s;
  const at = end.lastIndexOf(OPEN);
  return at < 0 ? s : end.slice(0, at).trimEnd();
}

/** agy 可能拿整段提示词的开头当标题：话短的时候会带上说明的一截，连半个标签一起去掉。 */
export function stripNoteFromTitle(title) {
  const s = String(title ?? '');
  const full = s.indexOf(OPEN), last = s.lastIndexOf('<');
  const at = full >= 0 ? full : last >= 0 && OPEN.startsWith(s.slice(last).replace(/(?:…|\.{3})$/, '')) ? last : -1;
  return at < 0 ? s : s.slice(0, at).trimEnd();
}

/** 历史里的用户消息剥掉说明。只对插件开的会话做：别处来的消息带着这个标签，照原样显示给用户看。 */
export function stripPluginNotes(messages, meta) {
  if (meta?.origin?.kind !== 'plugin') return messages;
  for (const m of messages) {
    if (m?.role !== 'user' || !String(m.text || '').includes(CLOSE)) continue;
    // 停在半路的两句话会并成一条消息，前一句的说明在中间：按段剥，正文按 events.mjs 的拼法重拼
    m.blocks = (m.blocks || []).map((b) => (b?.type === 'text' ? { ...b, text: stripPluginNote(b.text) } : b)).filter((b) => b?.type !== 'text' || b.text);
    m.text = m.blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  }
  return messages;
}
