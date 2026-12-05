import { createHash } from 'node:crypto';

// 追加系统提示（appendText）按段拼：plan.mjs 把各段排成 [[段名, 文本], …]，拼接结果与以前一条长表达式逐字相同。
// 分段只为日志：appendText 整段进 warmSig，签名对不上时以前只能报「append 变了」，说不出是哪一段——
// 每段各留一份摘要，admit.mjs 记「options changed: append(phoneFs+noPhone)」这样的明细，查冷起原因不用再猜。
// 摘要只用来比对、不参与签名（签名照旧用整段 appendText），所以加减段名不会让停放的 CLI 白白冷起。

const h16 = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

export const joinParts = (parts) => parts.map(([, text]) => text || '').join('');

// 空段不记：开关关着的段与「没有这一段」是一回事，比对时两边都是 undefined
export function partsDigest(parts) {
  const out = {};
  for (const [name, text] of parts) if (text) out[name] = h16(text);
  return out;
}

// 两份段摘要里变了的段名（新增、去掉、内容变了都算），按段名排序，方便日志检索
export function partsDiff(a, b) {
  if (!a || !b) return [];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
}
