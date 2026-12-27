/** 新的一条进横幅列表（最新的在最前，最多 max 张）。同一个会话沿用原来那张卡：key 不变、rev 换新，横幅只换字不换卡 */
export function stackNotice(list, n, seq, max = 3) {
  const same = n.sessionId ? list.find((b) => b.sessionId === n.sessionId) : null;
  return [{ ...n, key: same ? same.key : seq, rev: seq }, ...list.filter((b) => b !== same)].slice(0, max);
}
