// 思考文字里挑哪一句给人看：前沿（Front.svelte）跟着写、工作记录（LogRow.svelte）写完后收成一行，都从这里取。
// 纯函数加一个计时小件（不碰 DOM / 文案），有单测。
//
// 上游给的思考有两种：
//   摘要  GPT、Gemini：每段以独占一行的「**小标题**」打头，好几秒才换一次，拿来就能当这一行的字
//   原文  DeepSeek 这类：一整段话逐字往外写，没有小标题。跟着每个字换，换字动画会一直从头重播、
//         后面的计时被推来推去，所以只认写完的整句，并且每句停够时间

/** 小标题必须独占一行：原文里句子中间的 **强调** 不算。 */
const TITLE = /^[ \t]*\*\*([^*\n]+)\*\*[ \t]*$/gm;

/** 最后一个小标题；没有给 ''。 */
export function thinkTitle(text) {
  const s = String(text || '');
  const all = [...s.matchAll(TITLE)];
  let last = all.pop();
  // 原文刚写到「**强调**」、后半句还没来时也像独占一行：不是以小标题开头的文字，等换了行才认
  if (last && last.index + last[0].length === s.length && !/^\s*\*\*/.test(s)) last = all.pop();
  return last ? last[1].trim() : '';
}

const plain = (s) => s.replace(/^[\s>#]*(?:(?:[-*+]|\d+[.)])\s+)?/, '').replace(/\*\*|`/g, '').trim();
const clip = (s, max) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

// 一句到哪儿为止：中文句末标点、后面跟着空白的英文句末标点（math.js、3.5 不断开）、换行。
// 粘连匹配（y）：结尾那半句配不上就停，不从它的每个字重试一遍——这段每来几个字就要算一次
const SENTENCE = /[^\n]*?(?:[。！？…]+["'”’」』）)]*|[.!?]+["'”’)*`]*(?=\s)|\n)/gy;

/** 原文思考里最后一句写完的话；还没写完一句给 ''。代码块里的不算话。 */
export function lastSentence(text, max = 100) {
  const s = String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '\n');
  let last = '';
  for (const [unit] of s.matchAll(SENTENCE)) {
    const line = plain(unit);
    if (/\p{L}/u.test(line)) last = line;   // 列表序号「1.」、分隔线这类没有字的跳过
  }
  return clip(last, max);
}

/** 写完的思考收成一行：最后一个小标题；没有就取最后一段的第一行。 */
export function thinkHead(text, max = 100) {
  const title = thinkTitle(text);
  if (title) return title;
  const paras = String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return clip(plain(String(paras.pop() || '').split('\n')[0]), max);
}

/** 除了收成的那一行还有没有别的内容（有才让展开）。 */
export function thinkHasBody(text, head) {
  const rest = plain(String(text || '').replace(TITLE, ''));
  return !!rest && rest !== head;
}

/** 一句至少停多久：换字动画 360ms，加上来得及扫一眼。 */
export const HOLD_MS = 2200;

/**
 * 停够再换：第一句立刻显示，之后每句至少停 ms，到点直接换成那时最新的一句（中间的跳过）。
 * push('') = 没有要写的了，马上清空，下一句重新立刻显示。
 */
export function holdLatest(show, ms = HOLD_MS) {
  let shown = '', next = '', until = 0, timer = null;
  const stop = () => { clearTimeout(timer); timer = null; };
  function put() {
    timer = null;
    if (next === shown) return;
    shown = next;
    until = Date.now() + ms;
    show(shown);
  }
  return {
    push(s) {
      next = s || '';
      if (!next) { stop(); until = 0; put(); until = 0; return; }
      if (timer || next === shown) return;
      const wait = until - Date.now();
      if (wait > 0) timer = setTimeout(put, wait);
      else put();
    },
    stop,
  };
}
