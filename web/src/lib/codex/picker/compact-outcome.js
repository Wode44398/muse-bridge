// 手动压缩占的那一轮收尾没有（不碰 Svelte，有单测；轮的样子见 lib/codex/turns.js）。

/** 压之前最后一轮的编号：之后的头一轮就是压缩那一轮（开压时线程必须空闲，服务端守着）。 */
export const lastTurnId = (turns) => turns?.findLast((x) => x.id)?.id || '';

/** → null 没看到那一轮 | { phase:'busy' } 还在压 | { phase:'ok' } | { phase:'err', error } | { phase:'' } 被停掉了 */
export function compactOutcome(turns, prevId) {
  const at = (turns || []).findIndex((x) => x.id === prevId || x.parts?.includes(prevId));
  const turn = at < 0 ? null : turns.slice(at + 1).find((x) => x.id);
  if (!turn) return null;
  if (turn.live || turn.status === 'exec') return { phase: 'busy' };
  if (turn.status === 'error') return { phase: 'err', error: turn.error?.message || '' };
  return { phase: turn.status === 'stopped' ? '' : 'ok' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 等到有结果。长线程要压几分钟，所以看得到那一轮在压就一直等。
 *   thread()  此刻的线程；alive() 还要不要等（不要了回 null）；reload() 重读历史（在跑的会顺带接上）
 *   gap       没有轮在跑时隔这么久读一次历史：压得太快、或那会儿连接断了，页面接不上那一轮，结果只在历史里
 *   maxQuiet  一直没看到那一轮就不猜了，回 { phase:'' }。总线说它在跑不作数：断线时漏掉收尾那一条，会一直以为在跑
 */
export async function waitCompact({ thread, prevId, alive, reload, tick = 250, gap = 3000, maxQuiet = 30000 }) {
  let seen = Date.now(), read = seen;
  while (alive()) {
    const th = thread(), end = compactOutcome(th?.turns, prevId);
    if (end && end.phase !== 'busy') return end;
    if (end) seen = Date.now();
    else if (Date.now() - seen > maxQuiet) return { phase: '' };
    if (!th?.running && Date.now() - read > gap) {
      await reload();
      read = Date.now();
    } else await sleep(tick);
  }
  return null;
}
