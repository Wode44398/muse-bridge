// 引用对话的存盘文件（四个分页共用）：把一条会话拖进任何一家的输入栏 = 被引的那一家把这段对话整理成 Markdown，
// 落进用户自己的 uploads（四家同一个目录，identity.mjs 的 ctx.uploads），当附件挂进去；发送时路径进提示词，模型按需读。
//
// 存盘名就是类型标记，重开历史时靠它认回「对话卡」、知道点了该去哪一家打开：
//   新格式  <时间戳>-chatref-<agent>~<会话 id>--<标题>.md      （12-13 起四家都写这一种）
//   旧格式  <时间戳>-chatref-<会话 id>--<标题>.md               （Codex / Antigravity 早先写的，来源 = 当时那一家自己）
//           <时间戳>-chatref-<36 位 UUID>-<标题>.md             （Claude 早先写的）
// 会话 id 里的连续连字符写盘前压成一个，所以「--」一定是 id 与标题的分界。
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sanitizeName } from './paths.mjs';

export const REF_AGENTS = Object.freeze(['claude', 'codex', 'agy', 'dimensio']);
export const REF_AGENT_NAMES = Object.freeze({ claude: 'Claude', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio' });
const isRefAgent = (a) => REF_AGENTS.includes(a);

const NEW_RE = /^\d+-chatref-(claude|codex|agy|dimensio)~([A-Za-z0-9_-]{1,80}?)--(.*)\.md$/;
const DASH_RE = /^\d+-chatref-([A-Za-z0-9_-]{4,80}?)--(.*)\.md$/;
const UUID_RE = /^\d+-chatref-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-(.*)\.md$/;

/** 认存盘名（只看文件名，不带目录）。fallbackAgent：旧「--」格式没写来源，按当时写它的那一家算。 */
export function parseChatRef(file, fallbackAgent = '') {
  const f = String(file || '');
  let m = NEW_RE.exec(f);
  if (m) return { agent: m[1], id: m[2], title: m[3] || '' };
  m = DASH_RE.exec(f);
  if (m) return { agent: isRefAgent(fallbackAgent) ? fallbackAgent : '', id: m[1], title: m[2] || '' };
  m = UUID_RE.exec(f);
  if (m) return { agent: 'claude', id: m[1], title: m[2] || '' };
  return null;
}

/** 带目录的路径也行（提示词里的绝对路径） */
export const parseChatRefPath = (p, fallbackAgent = '') => parseChatRef(String(p || '').split(/[\\/]/).pop(), fallbackAgent);

const BRACKETS = { '（': '）', '(': ')', '【': '】', '[': ']', '《': '》', '「': '」', '『': '』', '“': '”' };
const CLOSERS = new Set(Object.values(BRACKETS));

// 有没有只开没合的括号 / 引号
function hasOpenBracket(chars) {
  const want = [];
  for (const c of chars) {
    if (BRACKETS[c]) want.push(BRACKETS[c]);
    else if (CLOSERS.has(c) && want.includes(c)) want.length = want.lastIndexOf(c);
  }
  return want.length > 0;
}

/**
 * 引用对话的标题：压空白、限长，断在半句上的收拾干净并补省略号。
 * 标题常常在来源那一家就已经截过（拿首条消息的前几十个字当标题），长度上看不出来，所以没超长也要看括号是否落单、末尾是否停在逗号上：
 * 存盘名以「……（.md」收尾时，模型会以为路径或正文被截断。
 */
export function trimRefTitle(s, max = 80) {
  const chars = Array.from(String(s || '').replace(/\s+/g, ' ').trim());
  const over = chars.length > max;
  if (!over && !hasOpenBracket(chars) && !/[，、：；,:;]$/.test(chars.at(-1) || '')) return chars.join('');
  const head = chars.slice(0, max - 1).join('').replace(/[\s，、：；。,:;.…（(【[《「『“]+$/, '');
  return head ? head + '…' : '';
}

const NAME_MAX_BYTES = 180;

/** 存盘名：{ file, name }。name 是清洗 / 截断后的标题——接口回它，直播气泡与重开历史时解出来的名字一致。 */
export function chatRefFileName({ agent, id, title = '', at = Date.now() }) {
  if (!isRefAgent(agent)) throw new Error('unknown agent: ' + agent);
  const safeId = String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/--+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'x';
  // 斜杠先换掉：sanitizeName 按路径取末段，「A/B 方案对比」会只剩「B 方案对比」
  const flat = String(title || '').replace(/[\\/]+/g, ' ');
  let max = 60;
  let short = trimRefTitle(flat, max);
  // Linux 的文件名上限是 255 字节，表情一个占 4 字节：标题连同前面的时间戳与 id 不能超出去
  while (Buffer.byteLength(short) > NAME_MAX_BYTES) short = trimRefTitle(flat, --max);
  const name = (short && sanitizeName(short).replace(/[.\s]+$/, '')) || 'conversation';
  return { file: `${at}-chatref-${agent}~${safeId}--${name}.md`, name };
}

/** 整理稿开头的消息条数：四家的整理稿都写这一行，接收方拼提示词时读出来告诉模型 */
export const refCountLine = (n) => `messages: ${n}`;

/** 从整理稿正文读回条数；没写的（旧整理稿）回 0。只看开头的 --- 区块，正文里碰巧有同样一行的不算。 */
export function refCountOf(body) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(body || ''));
  return Number((head && /^messages: (\d+)\r?$/m.exec(head[1]))?.[1]) || 0;
}

/** 通用的整理格式：turns = [{ role: 'user' | 'assistant', text }]（只要双方正文） */
export function chatRefMarkdown(turns = [], { agent = '', id = '', title = '', at = new Date() } = {}) {
  const dt = at instanceof Date ? at : new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  const iso = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  const who = REF_AGENT_NAMES[agent] || agent || 'AI';
  const lines = [
    '---',
    `title: "${String(title).replace(/"/g, '\\"')}"`,
    `session_id: ${id}`,
    `agent: ${agent}`,
    refCountLine(turns.length),
    `exported_at: "${iso}"`,
    `source: "claude-bridge 引用对话（${who}）"`,
    '---',
    '',
    `# ${title || ('会话 ' + String(id).slice(0, 8))}`,
    '',
    `> 这是用户从另一段 ${who} 对话里拖过来的【引用】，下面是那段对话的完整记录（只含双方正文，工具调用过程已略去）。把它当作这次对话的背景材料，结合用户这条消息作答；用户没问到的部分不必复述。`,
    '',
  ];
  for (const t of turns) lines.push(t.role === 'user' ? '## 我' : '## ' + who, '', t.text, '');
  return lines.join('\n');
}

/** 规整前端交来的正文（dimensio 那边由页面从 harness 取来）：只留双方、去空、限量 */
export function cleanRefTurns(raw, { maxTurns = 2000, maxChars = 2_000_000 } = {}) {
  const out = [];
  let total = 0;
  for (const t of Array.isArray(raw) ? raw.slice(0, maxTurns) : []) {
    if (!t || (t.role !== 'user' && t.role !== 'assistant')) continue;
    const text = String(t.text ?? '').trim();
    if (!text) continue;
    total += text.length;
    if (total > maxChars) break;
    out.push({ role: t.role, text });
  }
  return out;
}

/** 写进 ctx.uploads，回接口同形的 { ok, path, name, file, count, id, agent } */
export async function writeChatRef(ctx, { agent, id, title, body, count }) {
  mkdirSync(ctx.uploads, { recursive: true });
  const { file, name } = chatRefFileName({ agent, id, title });
  const dest = path.join(ctx.uploads, file);
  await writeFile(dest, body, 'utf8');
  return { ok: true, path: dest, name, file, count, id: String(id), agent };
}
