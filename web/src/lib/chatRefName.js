// 「引用对话」存盘名的前端认法（服务端 src/runtime/chat-ref.mjs 的 parseChatRef 同款，改一边要改另一边）：
//   新格式  <时间戳>-chatref-<agent>~<会话 id>--<标题>.md   带被引的是哪一家
//   旧格式  <时间戳>-chatref-<会话 id>--<标题>.md            来源 = 当时写它的那一家（fallbackAgent）
//           <时间戳>-chatref-<36 位 UUID>-<标题>.md          Claude
// 单独放一个不带 rune 的文件：node --test 里也引得动（lib/sessionRef.svelte.js 转出它）。
export const REF_AGENTS = Object.freeze(['claude', 'codex', 'agy', 'dimensio']);
export const isRefAgent = (a) => REF_AGENTS.includes(a);

const NEW_RE = /^\d+-chatref-(claude|codex|agy|dimensio)~([A-Za-z0-9_-]{1,80}?)--(.*)\.md$/;
const DASH_RE = /^\d+-chatref-([A-Za-z0-9_-]{4,80}?)--(.*)\.md$/;
const UUID_RE = /^\d+-chatref-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-(.*)\.md$/;

/** 存盘名或带目录的路径 → { agent, id, title }；不是引用对话回 null */
export function parseChatRefName(file, fallbackAgent = '') {
  const f = String(file || '').split(/[\\/]/).pop();
  let m = NEW_RE.exec(f);
  if (m) return { agent: m[1], id: m[2], title: m[3] || '' };
  m = DASH_RE.exec(f);
  if (m) return { agent: isRefAgent(fallbackAgent) ? fallbackAgent : '', id: m[1], title: m[2] || '' };
  m = UUID_RE.exec(f);
  if (m) return { agent: 'claude', id: m[1], title: m[2] || '' };
  return null;
}
