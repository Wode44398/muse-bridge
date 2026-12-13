// 详情卡上的看板摘要（计划的前几行 + 最近决定）按组缓存。
// 为什么：看板要另发一个请求，原来是点开详情才取——卡先按没有看板的高度长好，看板到了再长第二截。
// 第二截是整段重排 + 玻璃重画，2026-12-10 维护者录屏里最卡的就是它。现在主页上有块时就按版本预取（CollabHome），
// 点开时先用缓存定出最终高度、一次长到位；缓存的版本和推送来的一致、又不旧，就不再取。
const cache = new Map();      // 组 id → { rev, board, at }
const inflight = new Map();   // 组 id|版本 → Promise
const MAX = 32;

/** 缓存里这个组的看板（没有为 null） */
export function cachedBoard(gid) { return cache.get(gid)?.board || null; }

/**
 * 取看板：缓存的版本等于 rev、且不比 maxAge 毫秒旧时直接用缓存，否则经 fetcher(gid) 取（同一组同一版本同时只发一个）。
 * 返回 Promise<board | null>；取失败时拒绝。
 */
export function loadBoard(fetcher, gid, rev, { maxAge = Infinity } = {}) {
  const c = cache.get(gid);
  if (c && c.rev === rev && Date.now() - c.at <= maxAge) return Promise.resolve(c.board);
  const k = gid + '|' + rev;
  let p = inflight.get(k);
  if (p) return p;
  p = Promise.resolve().then(() => fetcher(gid)).then((r) => {
    const b = r && r.board ? r.board : null;
    if (b) {
      // 内容没变就留着原来那个对象：详情卡拿到同一个引用不会重算、不会补一次形变
      const keep = c && JSON.stringify(c.board) === JSON.stringify(b) ? c.board : b;
      cache.delete(gid);
      cache.set(gid, { rev, board: keep, at: Date.now() });
      while (cache.size > MAX) cache.delete(cache.keys().next().value);
      return keep;
    }
    return null;
  }).finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

/** 预取（主页上有块时调）：版本没变就什么都不做，出错不管 */
export function prefetchBoard(fetcher, gid, rev) {
  if (!fetcher || !gid) return;
  loadBoard(fetcher, gid, rev).catch(() => {});
}
