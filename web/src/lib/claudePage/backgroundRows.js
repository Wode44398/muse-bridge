// 侧栏「后台」分组的数据规则：后台会话（agent 或插件开的）不进主列表，单独一份，按位置翻页。
// 状态对象与取数由调用方传入，这里不碰 Svelte。

import { placeTouched } from '../sessionsOrder.js';

export const PAGE = 20;    // 每次放出来几条
export const MAX = 200;    // 服务端一次最多给几条

/**
 * @param {{rows: any[], count: number, more: boolean, busy: boolean, open: boolean}} state
 * @param {{load: (offset: number, limit: number) => Promise<any>, onSwitch?: () => void}} io onSwitch：用户开关了后台会话
 */
export function createBackgroundRows(state, { load, onSwitch }) {
  // 总线或响应说过是后台的会话。收起时行没取回来，也得认得它们
  const known = new Set();
  let seq = 0;
  let on = null;   // 上一次响应里有没有数量（= 开着没有）；null = 还没拿到过

  async function fetchPage(offset, limit) {
    const my = ++seq;
    state.busy = offset > 0 || !state.rows.length;   // 跟着主列表的刷新是静默的，不闪「加载中」
    try {
      const d = await load(offset, limit);
      if (my !== seq) return;
      const page = Array.isArray(d?.sessions) ? d.sessions : [];
      const got = new Set(page.map((s) => s.id));
      // 从头取：换掉这一段，已经放出来的更后面的留着。接着往后取：接缝处可能重复
      state.rows = offset ? [...state.rows, ...page.filter((s) => !state.rows.some((x) => x.id === s.id))]
        : [...page, ...(page.length === limit ? state.rows.slice(limit).filter((s) => !got.has(s.id)) : [])];
      state.count = Number(d?.backgroundCount) || 0;
      state.more = !!d?.more && state.rows.length < state.count;
      for (const id of got) known.add(id);
    } finally {
      if (my === seq) state.busy = false;
    }
  }
  // 按整页取：已经全部放出来时新增一条，直接补上
  const refresh = () => fetchPage(0, Math.min(MAX, Math.max(1, Math.ceil(state.rows.length / PAGE)) * PAGE));

  return {
    refresh,
    showMore: () => fetchPage(state.rows.length, PAGE),
    /** 主列表刚拉回来（d = 它的响应）。收起时只记数量；strays = 主列表里有来历不明的临时行，要取一次才分得清。 */
    async align(d, strays = false) {
      state.count = Number(d?.backgroundCount) || 0;
      // 没给数量 = 用户关闭了后台会话（或老服务端）：以前认得的都是普通会话了，留着会挡住它们在主列表里插行
      const now = Number.isFinite(d?.backgroundCount);
      if (!now) known.clear();
      // 比对响应而不是听总线：断线期间拨动的也认得出来
      if (on !== null && on !== now) onSwitch?.();
      on = now;
      for (const s of d?.sessions || []) if (!s.background) known.delete(s.id);
      if (!state.count) { seq++; state.rows = []; state.more = false; state.busy = false; return; }
      if (state.busy) return;   // 正在取：那次的响应同样带最新数量，插一次刷新会把它作废
      if (state.open || state.rows.length || strays) { try { await refresh(); } catch {} }
    },
    async setOpen(open) {
      state.open = open;
      if (open) { try { await refresh(); } catch {} }
    },
    has: (id) => known.has(id),
    /** 总线说这条是后台会话。头一次听说返回 true（数量该更新了）。 */
    note(id) {
      if (!id || known.has(id)) return false;
      known.add(id);
      return true;
    },
    patch(id, patch) {
      if (!state.rows.some((s) => s.id === id)) return false;
      state.rows = state.rows.map((s) => (s.id === id ? { ...s, ...patch } : s));
      return true;
    },
    touch(id, mtime) {
      const next = placeTouched(state.rows, id, mtime);
      if (next && next !== state.rows) state.rows = next;
    },
    /** 不再是后台会话，或已删除：摘掉并返回那一行，没取回来过的返回 null。 */
    take(id) {
      known.delete(id);
      const row = state.rows.find((s) => s.id === id);
      if (!row) return null;
      state.rows = state.rows.filter((s) => s.id !== id);
      state.count = Math.max(0, state.count - 1);
      return row;
    },
    reset() {
      seq++; known.clear(); on = null;
      state.rows = []; state.count = 0; state.more = false; state.busy = false;
    },
  };
}
