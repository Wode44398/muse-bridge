// 设置 › dimensio › 运行组件（核心 runtime/harness-version/ 的 dimensio 实现）。
// dimensio 是 bridge 自己的 harness，代码就在 bridge 里，没有单独的版本，跟着 bridge 服务端一起更新：
// 版本、查新版、更新都转给核心的服务端更新（runtime/server-update.mjs，和设置 › 关于 › 服务端更新是同一件事）。
import { serverUpdateStatus, startServerUpdate } from '@bridge/core/runtime/server-update.mjs';
import { drainHarnesses } from './routes/harness.mjs';

let checkedAt = null;

function shape(st) {
  const job = st.restart
    ? { phase: st.restart.phase === 'going' ? 'installing' : 'waiting', version: st.restart.version || '', live: st.restart.live ?? null, at: Date.now() }
    : st.script?.running ? { phase: 'installing', at: Date.now() }
    : st.job?.result?.status === 'downloading' ? { phase: 'installing', version: st.job.version || '', at: st.job.at }
    : null;
  return {
    current: st.current || st.app || null,
    latest: st.latest || null,
    newer: !!st.newer,
    checkedAt,
    checkError: st.feed && st.feed.ok === false ? String(st.feed.error || '无法获取最新版本') : null,
    source: 'server',
    update: st.oneClick ? { can: true, restart: true } : { can: false, how: st.how || '' },
    job,
  };
}

export const dimensioHarness = {
  name: 'dimensio',
  async status() { return shape(await serverUpdateStatus()); },
  async check() { await serverUpdateStatus({ refresh: true }); checkedAt = Date.now(); },
  async update() {
    const r = await startServerUpdate({ drain: async () => { try { await drainHarnesses(); } catch {} } });
    return r.error ? { error: r.error, status: r.status || 400 } : { ok: true };
  },
};
