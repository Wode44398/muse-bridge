// 会话页的草稿：按（人、对象、会话）分开存，写给甲的不会留在乙的输入框里。放在模块里，换页、换标签回来还在。
export function createDrafts() {
  /** @type {Map<string, string>} */
  const all = new Map();
  const key = (who, sid) => JSON.stringify([who, sid || '']);
  return {
    /** 离开时存。空的不留 @param {string} who @param {string | null} sid @param {string} text */
    put(who, sid, text) {
      if (String(text || '').trim()) all.set(key(who, sid), text); else all.delete(key(who, sid));
    },
    /** 取出就不再存着：此后以输入框为准，发送后不会又冒出来 @param {string} who @param {string | null} sid */
    take(who, sid) { const k = key(who, sid), s = all.get(k) || ''; all.delete(k); return s; },
    has: (who, sid) => all.has(key(who, sid)),
  };
}
