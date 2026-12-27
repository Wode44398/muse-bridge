// 异步提问的答复怎么写给 Codex，以及认出「这条用户消息其实是答复」。纯函数，不 import 驱动：历史、日志、桌面同步都要用。

// 协议原文：前端（web/src/lib/codex/ask-reply.js）逐字认它，改这里要一起改（ask-wait.test.mjs 核对两边一致）。
export const ASK_NOTE = '（bridge 转达：用户对你刚才提问的答复。）';
const TAIL = '（刚才是为等待答复而暂停，不是用户叫停。请接着完成原来的任务。）';
const NO_ANSWER = '请按你的判断继续；离不开答案的部分先不要做，并在最后说明。';

export const isAskReply = (text) => String(text || '').startsWith(ASK_NOTE);

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function answerOf(a) {
  const picked = (Array.isArray(a?.selected) ? a.selected : []).map(String).filter(Boolean).join('、');
  const custom = a?.custom != null ? String(a.custom).trim().slice(0, 8000) : '';
  if (picked && custom) return `${picked}（补充：${custom}）`;
  return picked || custom || '（未作答）';
}

/**
 * @param {Array<{ questions:Array<{question:string}>, out:{ ans:any, why:string } }>} cards 这一次停下来问的全部提问卡与各自的结局
 */
export function askReplyText(cards) {
  const blocks = cards.map(({ questions, out }) => {
    if (out.why === 'timeout') return `长时间没有人作答。${NO_ANSWER}`;
    if (!out.ans || out.ans.cancelled) return `用户没有作答。${NO_ANSWER}`;
    const list = Array.isArray(out.ans.answers) ? out.ans.answers : [];
    return questions.map((q, i) => `问：${oneLine(q.question)}\n答：${answerOf(list[i])}`).join('\n\n');
  });
  return [ASK_NOTE, ...blocks, TAIL].join('\n\n');
}
