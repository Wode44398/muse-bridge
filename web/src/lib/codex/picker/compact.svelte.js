// 压缩上下文的进度（额度卡里那个键、托盘上下文环都读它）。放在卡片外面：压到一半关掉卡片再打开，
// 键还在原地转；托盘的环也能据此转圈。
//   phase: '' | 'busy' | 'ok' | 'err'；before / after 是压之前、之后的 { used, total, pct }。

import { codex, compactThread, errText, loadThread } from '../store.svelte.js';
import { codexApi } from '../api.js';
import { lastTurnId, waitCompact } from './compact-outcome.js';

export const compaction = $state({ id: '', phase: '', before: null, after: null, error: '', at: 0 });

const ctxNow = (id) => codex.threads[id]?.ctx || null;

/**
 * 压这条线程。服务端接了就开始压，压缩在 Codex 那边单独占一轮：等那一轮收尾才算压完，长线程要压几分钟，不能按时间猜。
 */
export async function startCompact(id) {
  if (!id || (compaction.id === id && compaction.phase === 'busy')) return;
  const before = ctxNow(id), prev = lastTurnId(codex.threads[id]?.turns);
  const mine = { id, phase: 'busy', before, after: null, error: '', at: Date.now() };
  Object.assign(compaction, mine);
  // 压的时候又去压了别的线程：这一条的结果不再往上写
  const settle = (patch) => { if (compaction.id === id && compaction.at === mine.at) Object.assign(compaction, patch); };
  try {
    await compactThread(id);
  } catch (e) {
    settle({ phase: 'err', error: errText(e) });
    return;
  }
  const end = await waitCompact({
    prevId: prev, thread: () => codex.threads[id], alive: () => compaction.id === id && compaction.at === mine.at,
    // 重读会把整条线程换一遍（展开的收起、翻出来的旧页没了）：先看历史里有没有新的一轮，有了才换
    reload: async () => { const h = await codexApi.turns(id).catch(() => null); if (h?.turns?.[0]?.id && h.turns[0].id !== prev) await loadThread(id); },
  });
  if (!end) return;
  const now = ctxNow(id);
  settle(end.phase === 'ok' ? { phase: 'ok', after: now && (!before || now.used < before.used) ? now : null } : end);
}

/** 卡片看完了：清掉「已压缩」的状态，下次打开是普通的键。 */
export function clearCompaction(id) {
  if (!id || compaction.id === id) {
    if (compaction.phase === 'busy') return;
    Object.assign(compaction, { id: '', phase: '', before: null, after: null, error: '' });
  }
}
