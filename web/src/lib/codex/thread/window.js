// 长线程分段画：打开线程只画最后几轮，更早的空闲时、或往上翻到附近时再一轮轮补（components/codex/Thread.svelte）。
// 一次全建完在手机上要冻一秒多（2026-12-26 折叠屏实测），而你先看到的只有末尾那一屏。
//
// 从哪一轮开始画，记的是那一轮的 key，不是序号：往前翻出更早的一页会插在最前面，序号会变，key 不会。
// 同一条线程重读历史时 key 会全换，这时改按轮的 id 认；都认不出（没有 id 的轮）才按画着几轮算。

export const FIRST = 4;      // 打开线程先画几轮
export const STEP = 1;       // 空闲时一次补几轮

/**
 * 此刻该从哪一轮开始画。
 * @param turns  整条线程的轮
 * @param from   { id, key, tid, count }：上一次的线程 id、起点那一轮的 key 与轮 id、画着几轮
 * @param id     线程 id
 * @returns 起点序号（0 = 全画）
 */
export function startIndex(turns, from, id) {
  const n = turns.length;
  if (!n) return 0;
  const least = Math.max(0, n - FIRST);     // 起码画末尾这几轮：先挂上在跑的那一轮、历史后到时，不能只剩它
  if (from.id !== id || !from.key) return least;
  let i = turns.findIndex((x) => x.key === from.key);
  if (i < 0 && from.tid) i = turns.findIndex((x) => x.id === from.tid);
  if (i < 0) i = Math.max(0, n - from.count);
  return Math.min(i, least);
}
