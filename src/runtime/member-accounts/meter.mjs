// 进沙箱的成员花了服主多少：按「门」上真实签出去的请求记，不信沙箱里的程序自己报的数——有命令行的成员改得了它，
// 也能在对话运行时自己拿门的地址去发请求。每个响应当场入账，额度因此也是实时的。
import { addSpend } from '../../users.mjs';
import { familyOf } from '../account-router/buckets.mjs';

// 每百万 token 的美元价（输入，输出；写缓存 1.25 倍、1 小时档 2 倍、读缓存 0.1 倍）。只用来估额度，和 Claude Code 自己报的花费同一个口径
const PRICE = { fable: [10, 50], opus: [5, 25], sonnet: [3, 15], haiku: [1, 5], other: [5, 25] };
const FAST = 2;
const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function spendOf(model, u) {
  if (!u || typeof u !== 'object') return { tokens: 0, costUsd: 0 };
  const [pi, po] = PRICE[familyOf(model)];
  const input = n(u.input_tokens), read = n(u.cache_read_input_tokens), write = n(u.cache_creation_input_tokens), output = n(u.output_tokens);
  const hour = Math.min(write, n(u.cache_creation?.ephemeral_1h_input_tokens));
  const usd = (pi * (input + 1.25 * (write - hour) + 2 * hour + 0.1 * read) + po * output) / 1e6 * (u.speed === 'fast' ? FAST : 1) + 0.01 * n(u.server_tool_use?.web_search_requests);
  return { tokens: input + read + write + output, costUsd: usd };
}

const books = new Map();   // `成员|会话` → 这一轮攒下的 { tokens, costUsd, acct }，收轮时写进用量事件
/** 门上每签出一个请求、读到用量时调。 */
export function noteLent({ member, sid, acct, model, usage }) {
  const s = spendOf(model, usage);
  if (!s.tokens) return;
  try { addSpend(member, s); } catch (e) { console.error('[member-accounts] 用量没记上：', e?.code || e?.message || e); }
  keep(member, sid, s, acct);
}
function keep(member, sid, s, acct = '') {
  const k = member + '|' + sid;
  const b = books.get(k) || { tokens: 0, costUsd: 0, acct: '' };
  b.tokens += s.tokens; b.costUsd += s.costUsd; b.acct = acct || b.acct;
  books.delete(k); books.set(k, b);
  if (books.size > 500) books.delete(books.keys().next().value);
}
/** 用了服主共享的第三方服务（主对话或子 agent）：价钱算不准，花费记 0，只记 token——和没进沙箱时同一个口径。 */
export function noteLentTokens({ member, sid, tokens }) {
  if (!(tokens > 0)) return;
  try { addSpend(member, { tokens, costUsd: 0 }); } catch (e) { console.error('[member-accounts] 用量没记上：', e?.code || e?.message || e); }
  keep(member, sid, { tokens, costUsd: 0 });
}
// 回答里模型写出来的字有多长：认这几个键下面的字符串，套在哪一层都算（delta 是 Responses 接口的写法，别家的 delta 是对象）
const SPOKEN = new Set(['delta', 'content', 'reasoning_content', 'reasoning', 'arguments', 'text', 'thinking', 'partial_json']);
const spoken = (v, key = '') => (typeof v === 'string' ? (SPOKEN.has(key) ? Buffer.byteLength(v) : 0)
  : Array.isArray(v) ? v.reduce((sum, x) => sum + spoken(x, key), 0)
    : v && typeof v === 'object' ? Object.entries(v).reduce((sum, [k, x]) => sum + spoken(x, k), 0) : 0);
/**
 * 边转发边读一个回答用了多少 token。几种接口的写法都认（OpenAI 的 usage、Responses 的 response.usage、Anthropic 的
 * message_start / message_delta、Gemini 的 usageMetadata），流式、整段都行。上游没报、或没等到就断开的，按收发的正文估，约 4 字节一个：OpenAI 的流式回答要请求里
 * 自己开口才带用量，有命令行的成员可以不开口。
 * @param {{ sse: boolean, sent?: number }} o sent = 请求体的字节数
 */
export function tokenMeter({ sse, sent = 0 }) {
  const dec = new TextDecoder();
  let buf = '', said = 0, input = 0, output = 0, final = false;   // final = 上游报过输出的总数了（Anthropic 开头那条报的不算）
  const see = (s) => {
    let list;
    try { list = [JSON.parse(s)].flat(); said += spoken(list); } catch { if (!/^\s*\[DONE\]/.test(s)) said += Buffer.byteLength(s); return; }   // 断在半路的：整段照字节数算
    for (const o of list) for (const u of [o?.usage, o?.response?.usage, o?.message?.usage, o?.usageMetadata]) {
      if (!u || typeof u !== 'object') continue;
      input = Math.max(input, n(u.prompt_tokens) || n(u.promptTokenCount) || n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens));
      output = Math.max(output, n(u.completion_tokens) || n(u.output_tokens) || n(u.candidatesTokenCount) + n(u.thoughtsTokenCount));
      if (output && u !== o.message?.usage) final = true;
    }
  };
  return {
    feed(chunk) {
      buf += dec.decode(chunk, { stream: true });
      if (sse) for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { const l = buf.slice(0, i); if (l.startsWith('data:')) see(l.slice(5)); }
      if (buf.length > 16 << 20) buf = '';
    },
    total() {
      if (!sse || buf.startsWith('data:')) { if (buf) see(sse ? buf.slice(5) : buf); }
      buf = '';
      return (input || Math.ceil(sent / 4)) + (final ? output : Math.max(output, Math.ceil(said / 4)));
    },
  };
}
/** 收轮：取走这个会话攒下的那份。 */
export function takeLent(member, sid) {
  const k = member + '|' + sid, b = books.get(k);
  books.delete(k);
  return b || { tokens: 0, costUsd: 0, acct: '' };
}
