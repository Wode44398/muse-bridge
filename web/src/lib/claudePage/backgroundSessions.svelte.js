// Claude 页·侧栏「后台」分组：agent 或插件开的后台会话。默认收起，展开才取行；取数与合并的规则在 ./backgroundRows.js。

import { api } from '../api.js';
import { arch } from '../sessionArchive.svelte.js';
import { createBackgroundRows } from './backgroundRows.js';

const OPEN_LS = 'bridge-claude-background-open';

/** @param {any} pc 页面上下文：各区段经它互相取用（getter / setter，见 ClaudePage.svelte） */
export function createBackgroundSessions(pc) {
  const state = $state({ rows: [], count: 0, more: false, busy: false, open: (() => { try { return localStorage.getItem(OPEN_LS) === '1'; } catch { return false; } })() });
  const list = createBackgroundRows(state, {
    load: async (offset, limit) => {
      const from = Date.now();
      const d = await api.backgroundSessions(offset, limit);
      return { ...d, sessions: pc.applyFlags(d?.sessions || [], from) };
    },
    onSwitch: () => pc.restartPaging(),
  });
  // 刚归档、服务端还没反映的先藏起来（同主列表）
  const rows = $derived(state.rows.filter((s) => !arch.hidden[s.id]));
  const count = $derived(Math.max(0, state.count - (state.rows.length - rows.length)));
  return {
    background: {
      ...list,
      get rows() { return rows; },
      get count() { return count; },
      get more() { return state.more; },
      get busy() { return state.busy; },
      get open() { return state.open; },
      toggle() {
        const open = !state.open;
        try { localStorage.setItem(OPEN_LS, open ? '1' : '0'); } catch {}
        return list.setOpen(open);
      },
      showMore: () => list.showMore().catch(() => {}),
    },
  };
}
