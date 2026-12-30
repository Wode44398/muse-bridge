// 哪些行要动、动成什么样。先在字节上找标记，命中才解析：转录里最大的行是内嵌图片的工具结果，全部解析一遍要好几秒。
import { lineObj } from '../session-jsonl.mjs';

export const isDeadThinking = (b) =>
  b && (b.type === 'thinking' || b.type === 'redacted_thinking') &&
  !((b.thinking || b.text || '').length) && (b.signature || b.data);

// 正文里引用到这两个词时，引号在 JSON 里带反斜杠，不会命中。
const THINKING = Buffer.from('"thinking"');
const REDACTED = Buffer.from('"redacted_thinking"');
const PARENT = Buffer.from('"parentUuid"');

/** 这一行有死掉的思考块 → { o, rest }（rest = 剩下的内容块，空 = 整行都该删）；没有回 null。 */
export function deadLine(line) {
  if (!line.includes(THINKING) && !line.includes(REDACTED)) return null;
  const o = lineObj(line);
  const content = o && o.message && o.message.content;
  if (!Array.isArray(content) || !content.some(isDeadThinking)) return null;
  return { o, rest: content.filter((b) => !isDeadThinking(b)) };
}

// 行里有没有一个 "parentUuid":"…" 指向被删的行（嵌套在里层的也算命中，由 cleanLine 解析后再认顶层的）。
function mentionsDropped(line, drop) {
  const skipBlank = (i) => { while (line[i] === 32 || line[i] === 9) i++; return i; };
  for (let at = line.indexOf(PARENT); at >= 0; at = line.indexOf(PARENT, at + PARENT.length)) {
    let i = skipBlank(at + PARENT.length);
    if (line[i] !== 58) continue;
    i = skipBlank(i + 1);
    if (line[i] !== 34) continue;
    const end = line.indexOf(34, i + 1);
    if (end > 0 && drop.has(line.toString('utf8', i + 1, end))) return true;
  }
  return false;
}

// 连着删了几行时，一路接到最近还在的那条祖先。
function survivor(uuid, drop) {
  const seen = new Set();
  let x = uuid;
  while (x != null && drop.has(x) && !seen.has(x)) { seen.add(x); x = drop.get(x); }
  return x;
}

/**
 * 一行清理后的样子：null = 整行删掉；原样返回同一个 Buffer = 不用动（按原字节写出，不重新序列化）。
 * dead = deadLine(line) 的结果；drop = 被删的 uuid → 它的 parentUuid。
 */
export function cleanLine(line, dead, drop) {
  if (dead && !dead.rest.length) return null;
  if (!dead && !(drop.size && mentionsDropped(line, drop))) return line;
  const o = dead ? dead.o : lineObj(line);
  if (!o) return line;
  const relink = o.parentUuid != null && drop.has(o.parentUuid);
  if (!dead && !relink) return line;
  if (dead) o.message.content = dead.rest;
  if (relink) o.parentUuid = survivor(o.parentUuid, drop);
  return Buffer.from(JSON.stringify(o) + (line[line.length - 1] === 13 ? '\r' : ''));
}
