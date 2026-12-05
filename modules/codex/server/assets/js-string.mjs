// 解 JS 单引号字符串字面量：桌面版把 Lottie 打成 `JSON.parse('…')` 塞在 rspack 分块里，
// 要按 JS 的转义规则还原成原文，才能交给 JSON.parse。

const SIMPLE = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
const isHex = (s) => /^[0-9a-fA-F]+$/.test(s);

/**
 * 从 src[start]（必须是开头的那个引号）读一个字符串字面量。
 * @returns {{ value:string, end:number } | null} end 是收尾引号之后的位置；字面量没收尾或转义坏了回 null。
 */
export function readJsStringLiteral(src, start) {
  const quote = src[start];
  if (quote !== "'" && quote !== '"') return null;
  let out = '';
  let i = start + 1;
  let run = i;
  while (i < src.length) {
    const ch = src[i];
    if (ch === quote) return { value: out + src.slice(run, i), end: i + 1 };
    // 字面量里不许裸换行（\u2028/\u2029 允许）
    if (ch === '\n' || ch === '\r') return null;
    if (ch !== '\\') { i++; continue; }
    out += src.slice(run, i);
    const next = src[i + 1];
    if (next === undefined) return null;
    if (Object.hasOwn(SIMPLE, next)) { out += SIMPLE[next]; i += 2; }
    else if (next === '\r') { i += src[i + 2] === '\n' ? 3 : 2; }
    else if (next === '\n' || next === '\u2028' || next === '\u2029') { i += 2; }
    else if (next === '0' && !/[0-9]/.test(src[i + 2] || '')) { out += '\0'; i += 2; }
    else if (next === 'x') {
      const hex = src.slice(i + 2, i + 4);
      if (hex.length !== 2 || !isHex(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16)); i += 4;
    } else if (next === 'u') {
      if (src[i + 2] === '{') {
        const close = src.indexOf('}', i + 3);
        const hex = close < 0 ? '' : src.slice(i + 3, close);
        const cp = hex && isHex(hex) ? parseInt(hex, 16) : NaN;
        if (!(cp <= 0x10ffff)) return null;
        out += String.fromCodePoint(cp); i = close + 1;
      } else {
        const hex = src.slice(i + 2, i + 6);
        if (hex.length !== 4 || !isHex(hex)) return null;
        out += String.fromCharCode(parseInt(hex, 16)); i += 6;
      }
    } else { out += next; i += 2; }
    run = i;
  }
  return null;
}

/** 在一段 JS 里找出所有 `JSON.parse('{…}')` 里的对象原文（已解转义）。 */
export function* embeddedJsonObjects(src) {
  const needle = 'JSON.parse(';
  let at = src.indexOf(needle);
  while (at >= 0) {
    const q = at + needle.length;
    if ((src[q] === "'" || src[q] === '"') && src[q + 1] === '{') {
      const lit = readJsStringLiteral(src, q);
      if (lit) { yield lit.value; at = src.indexOf(needle, lit.end); continue; }
    }
    at = src.indexOf(needle, q);
  }
}
