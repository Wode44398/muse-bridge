// 异步提问（request_user_input_async）停下来等回答。
// 这个工具发出去就立刻返回，模型接着往下做；Codex 没有让它等的开关，也不再把会等的 request_user_input 发给这些型号。
// 所以由 bridge 来等：收到提问后，等这一次采样和它带的工具都收工就打断 Codex 的轮，弹提问卡，拿到答复再在同一个 bridge 轮里续一轮。
// 卡等 Codex 停稳了才弹：同一次采样里的命令可能还要审批，一个会话同时只摆得下一张卡。
// 对用户来说这一轮从没结束过：停止、断线重连、待回答提醒都照旧。

import { askQuestionCard } from '../../approvals/bridge.mjs';
import { askReplyText } from './ask-text.mjs';

const isQuestion = (item) => item?.type === 'agentMessage' && item.delivery === 'async'
  && Array.isArray(item.questions) && item.questions.length > 0;

/**
 * @param {object} ctx 身份
 * @param {{ gen:any, send:(ev:object)=>void, enabled:()=>boolean }} o
 */
export function askWait(ctx, { gen, send, enabled }) {
  const signal = gen.abort.signal;
  const items = new Set();   // 要弹成卡的提问（itemId）：正文不再当中途消息发一遍
  let waiting = [];          // 还没答的提问：{ threadId, turnId, itemId, questions }
  let card = null;           // 正摆着的那一张
  let paused = false;
  let gone = false;          // 等的时候这条线程上开了别的轮
  let held = null;           // { server, threadId, mark }：线程在哪个进程上算「占着」

  const release = () => {
    if (held && held.server.holds?.get(held.threadId) === held.mark) held.server.holds.delete(held.threadId);
    held = null;
  };
  const hold = (server, threadId) => {
    if (held?.server === server && held.threadId === threadId) return;
    release();
    held = { server, threadId, mark: { supersede: () => { gone = true; card?.close(); } } };
    server.holds?.set(threadId, held.mark);
  };
  gen.settled?.then(release, release);

  return {
    holds: (itemId) => items.has(itemId),
    /** 换号之前放开旧进程上的占位（迁移不动占着的线程）；还有没答的提问，换过去一有动静就重新占上。 */
    release,

    /** 这一轮的原始通知（要先于正文映射）。 */
    note(server, method, params) {
      const item = params?.item;
      if (method === 'item/completed' && isQuestion(item) && !items.has(item.id) && !signal.aborted && enabled()) {
        items.add(item.id);
        waiting.push({ threadId: params.threadId, turnId: params.turnId, itemId: item.id, questions: item.questions });
        hold(server, params.threadId);
        return;
      }
      if (!waiting.length) return;
      hold(server, params.threadId);
      // 用量是一次采样连同它带的工具都收工后才报的：在这之前打断，会把和提问同时发出的命令一起掐掉。
      // 没报用量的提供方，等到模型又开口了再打断
      const sampled = method === 'thread/tokenUsage/updated'
        || (method === 'item/started' && (item?.type === 'reasoning' || (item?.type === 'agentMessage' && !isQuestion(item))));
      if (paused || !sampled) return;
      paused = true;
      server.pauseTurn(params.threadId);
    },

    /** Codex 的一轮开跑了（续上的，或换号重跑的——后一种提问可能还没答，照样要再停一次）。 */
    started() { paused = false; if (!waiting.length) release(); },

    /**
     * Codex 的一轮收了：有提问就弹卡等答复。
     * @returns {Promise<{ text?:string, stopped?:true }|null>} text = 拿它在同一线程续一轮；stopped = 等的时候用户停了；null = 没有要等的
     */
    async next(result) {
      if (!waiting.length) return null;
      const asks = waiting;
      waiting = [];
      if (result?.isError || !(result?.status === 'completed' || result?.status === 'interrupted')) { release(); return null; }
      const outs = [];
      for (const q of asks) {
        if (gone || signal.aborted) break;
        card = askQuestionCard(ctx, { getGen: () => gen, send, signal }, q);
        outs.push({ questions: card.questions, out: await card.done });
        card = null;
      }
      if (signal.aborted) return { stopped: true };
      // 线程上开了别的轮（排队的消息等）：提问作废，让它先走
      if (gone || outs.some(({ out }) => out.why === 'closed')) { release(); return null; }
      return { text: askReplyText(outs) };
    },
  };
}
