// 外接模型的思考块怎么跟着 agy 的历史回来。
//
// Anthropic 协议在工具循环里要求把上一步的 thinking 块连签名原样带回（不带 400），DeepSeek / Kimi 这类要求回传推理原文；
// 可 agy 只认 Gemini 的形状，它的历史里留不下思考正文，只会把 functionCall part 上的 thoughtSignature 原样带回下一轮。
// 所以把这一步的思考块序列化后装进 thoughtSignature。这个字段在 agy 那边是 bytes（JSON 里是标准 base64），
// 装别的字符串它解析不了，必须是合法 base64。
//
// 认自己的：解码后是 {"m":"byok1", ...} 的 JSON。Google 的真签名解出来是二进制，不会撞上。

const MAGIC = 'byok1';
/** 编码结果的固定开头（'{"m":"byok1"' 正好 12 字节、编成 16 个字符，不受后面内容影响）：在请求体里一眼认出带没带这种签名。 */
export const SIG_MARK = Buffer.from(`{"m":"${MAGIC}"`).toString('base64');
// Google 那头遇到别家模型留下的调用时认的占位（官方迁移写法），见 src/runtime/claude-providers-gemini.mjs 的 SKIP_SIGNATURE
const SKIP = 'skip_thought_signature_validator';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** 这一步的思考块（[{ type:'thinking', thinking, signature } | { type:'redacted_thinking', data }]）→ thoughtSignature；没有就回 ''。 */
export function encodeThinking(blocks) {
  const b = (Array.isArray(blocks) ? blocks : []).filter((x) => x && (x.type === 'thinking' || x.type === 'redacted_thinking'));
  if (!b.length) return '';
  return Buffer.from(JSON.stringify({ m: MAGIC, b })).toString('base64');
}

/** thoughtSignature → 思考块数组；不是自己编的（含 Google 的真签名）回 null。 */
export function decodeThinking(sig) {
  if (typeof sig !== 'string' || !sig.startsWith(SIG_MARK)) return null;
  try {
    const j = JSON.parse(Buffer.from(sig, 'base64').toString('utf8'));
    if (!isObj(j) || j.m !== MAGIC || !Array.isArray(j.b)) return null;
    return j.b.filter((x) => isObj(x) && (
      (x.type === 'thinking' && typeof x.thinking === 'string')
      || (x.type === 'redacted_thinking' && typeof x.data === 'string')
    )).map((x) => (x.type === 'thinking'
      ? { type: 'thinking', thinking: x.thinking, signature: typeof x.signature === 'string' ? x.signature : '' }
      : { type: 'redacted_thinking', data: x.data }));
  } catch { return null; }
}

/**
 * 发给 Google 的请求里换掉这种签名：会话从外接模型换回 Gemini（或 agy 拿整段历史去做摘要）时，历史里的调用还带着它，
 * Google 会当成坏签名。换成官方给别家模型留下的调用用的占位。没带就原样返回 null（调用方不用改写请求体）。
 */
export function scrubForGoogle(rawBody, bodyObj) {
  if (!rawBody || !bodyObj || !rawBody.includes(SIG_MARK)) return null;
  let hit = false;
  const fix = (contents) => {
    for (const c of Array.isArray(contents) ? contents : []) {
      for (const p of Array.isArray(c?.parts) ? c.parts : []) {
        if (p && typeof p.thoughtSignature === 'string' && p.thoughtSignature.startsWith(SIG_MARK)) { p.thoughtSignature = SKIP; hit = true; }
      }
    }
  };
  fix(bodyObj.request?.contents);
  fix(bodyObj.contents);
  return hit ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
}
