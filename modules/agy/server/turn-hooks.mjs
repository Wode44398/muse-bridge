// Antigravity 一轮的两个时点给别的功能挂钩：真人发了一条（onAgyUserTurn）、一轮跑完（onAgyTurnEnd）。
// 会话协作要在真人发话时清零「连续自动续」、拉取请求要在轮末从回复里认 <pr-created>——
// 这些功能各在自己的文件里登记，agents/agy.mjs 只在两个时点各调一次，不知道谁挂了什么。
// 钩子一律隔离：抛错只记日志，不影响这一轮。

const userHooks = new Set();
const startHooks = new Set();
const endHooks = new Set();
const passiveHooks = new Set();
const settledHooks = new Set();

/** fn(ctx, sessionId)：真人在这个会话里发了一条（新会话还没有 id 时不调）。 */
export function onAgyUserTurn(fn) { userHooks.add(fn); return () => userHooks.delete(fn); }
/** fn(ctx, gen)：一轮开工、已经有会话 id（续聊开跑时；新会话在拿到 id 时）。gen.family 有值 = 不是真人发起的（会话协作 / 后台唤醒）。 */
export function onAgyTurnStart(fn) { startHooks.add(fn); return () => startHooks.delete(fn); }
/** fn(ctx, gen, { status, text })：一轮收尾（completed / interrupted / failed），text = 最终回复。 */
export function onAgyTurnEnd(fn) { endHooks.add(fn); return () => endHooks.delete(fn); }
/**
 * fn(ctx, gen, { status, text })：后台监视挂的被动轮（本体说完后 agy 自己接着干的那一段，subagent-monitor.mjs）收尾。
 * 和 onAgyTurnEnd 分开：拉取请求等只看真轮的钩子不该被它触发；会话协作要它（自动续跑的结果也要回报给派活的会话，集成修补 E1）。
 */
export function onAgyPassiveEnd(fn) { passiveHooks.add(fn); return () => passiveHooks.delete(fn); }

/**
 * fn(ctx, sessionId)：这个会话「本体说完、后台在干活」可能停下了（后台真停了、被动轮收尾、监视器撤了、到了封顶，subagent-monitor.mjs）。
 * 不带结果，只让会话协作里等它的那方重新判一次（collab.mjs → 内核 familyAgentSettled）。
 */
export function onAgyBackgroundSettled(fn) { settledHooks.add(fn); return () => settledHooks.delete(fn); }

export function runAgyBackgroundSettledHooks(ctx, sessionId) {
  if (!ctx || !sessionId) return;
  for (const fn of settledHooks) {
    try { fn(ctx, sessionId); } catch (e) { console.error('[agy] 后台停下钩子出错：', e?.message || e); }
  }
}

export function runAgyUserTurnHooks(ctx, sessionId) {
  if (!sessionId) return;
  for (const fn of userHooks) {
    try { fn(ctx, sessionId); } catch (e) { console.error('[agy] 发话钩子出错：', e?.message || e); }
  }
}

export function runAgyTurnStartHooks(ctx, gen) {
  if (!gen?.sessionId) return;
  for (const fn of startHooks) {
    try { fn(ctx, gen); } catch (e) { console.error('[agy] 开工钩子出错：', e?.message || e); }
  }
}

export function runAgyPassiveEndHooks(ctx, gen, info = {}) {
  if (!gen?.sessionId) return;
  for (const fn of passiveHooks) {
    try { fn(ctx, gen, info); } catch (e) { console.error('[agy] 被动轮收尾钩子出错：', e?.message || e); }
  }
}

export function runAgyTurnEndHooks(ctx, gen, info = {}) {
  if (!gen?.sessionId) return;
  for (const fn of endHooks) {
    try {
      const r = fn(ctx, gen, info);
      if (r && typeof r.catch === 'function') r.catch((e) => console.error('[agy] 轮末钩子出错：', e?.message || e));
    } catch (e) { console.error('[agy] 轮末钩子出错：', e?.message || e); }
  }
}
