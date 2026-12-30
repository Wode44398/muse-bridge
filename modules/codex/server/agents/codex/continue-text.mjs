// 一轮没跑成（额度用尽、登录失效、断了）之后接着跑时交给 Codex 的话，以及认出「这条用户消息其实是它」。
// 用户的原话已经在 Codex 的历史里，再发一遍就成了两条，所以只请它接着做；对用户来说还是同一轮，历史、日志、桌面同步、回退都并回前一轮。
// 纯函数，不 import 驱动：上面那几处都要用。前端 web/src/lib/codex/continue.js 按同一个样子认，改这里要一起改（单测核对两边一致）。

import { isAskReply } from './ask-text.mjs';

const WHY = { limit: '因为额度用尽', auth: '因为账号登录失效' };

/** why：'limit' | 'auth' | ''；moved：已经换到另一个账号。说「前面的消息」：撞限额时排着队的几条可能也一起没跑成。 */
export const continueText = ({ why = '', moved = false } = {}) =>
  `（前面的消息${WHY[why] || ''}没有完成${moved ? '，已换到另一个账号' : ''}。请从中断的地方接着完成。）`;

// 「上一条消息…请接着完成上面那条消息。」是以前的写法，老会话的记录里有
const SHAPE = /^（(?:前面的|上一条)消息(?:因为额度用尽|因为账号登录失效)?没有完成(?:，已换到另一个账号)?。请(?:从中断的地方接着完成|接着完成上面那条消息)。）$/;
export const isContinue = (text) => SHAPE.test(String(text || '').trim());

/** 这条用户消息开出来的轮，对用户来说是前一轮的后半段（提问的答复、接着跑），不是新的一轮。 */
export const joinsPrevious = (text) => isAskReply(text) || isContinue(text);
