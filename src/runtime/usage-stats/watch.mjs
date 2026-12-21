import { watch } from 'node:fs';
import path from 'node:path';
import { computeUsageStats } from './index.mjs';

function directories(desc) {
  const dirs = [];
  if (desc.claude?.configDir) dirs.push(['claude', path.join(desc.claude.configDir, 'projects')]);
  for (const root of desc.codex?.roots || []) for (const name of ['sessions', 'archived_sessions'])
    dirs.push(['codex', path.join(root, name)]);
  for (const root of desc.agy?.dataDirs || []) dirs.push(['agy', path.join(root, 'brain')]);
  if (desc.dimensio?.sessionsDir) dirs.push(['dimensio', desc.dimensio.sessionsDir]);
  if (desc.studio?.mediaDir) dirs.push(['studio', desc.studio.mediaDir]);
  return dirs;
}

const patterns = {
  claude: /\.jsonl$/,
  codex: /rollout-.*\.jsonl(\.zst)?$/,
  agy: /transcript(_full)?\.jsonl$/,
  dimensio: /\.json$/,
  studio: /\.json$/,
};

// 监听原始记录能同时覆盖外部客户端、子代理和长轮次。持续写入也要定期提交，不能一直等到安静。
export function watchUsage(context, { delay = 1500 } = {}) {
  const handles = new Map();
  let pending = new Set(), timer, busy = false, stopped = false, full = false;
  function changed(agent) {
    if (stopped) return;
    if (agent) pending.add(agent);
    else full = true;
    if (timer || busy) return;
    timer = setTimeout(flush, full ? 0 : delay);
    timer.unref?.();
  }
  function attach(desc, ctx) {
    if (stopped) return;
    const wanted = new Set();
    for (const [agent, dir] of directories(desc)) {
      if (!ctx.agents.includes(agent)) continue;
      wanted.add(dir);
      if (handles.has(dir)) continue;
      try {
        const w = watch(dir, { recursive: agent !== 'studio', persistent: false }, (_, file) => {
          if (!file || patterns[agent].test(file)) changed(agent);
        });
        w.on('error', () => { w.close(); handles.delete(dir); });
        handles.set(dir, w);
      } catch { /* 首次使用前目录可能还不存在，定期对账时重试 */ }
    }
    for (const [dir, w] of handles) if (!wanted.has(dir)) { w.close(); handles.delete(dir); }
  }
  async function flush() {
    timer = null;
    if (stopped || busy) return;
    busy = true;
    const only = full ? null : pending;
    pending = new Set(); full = false;
    try {
      const ctx = context();
      if (!ctx) return stop();
      await computeUsageStats(ctx, { only, onSources: desc => attach(desc, ctx) });
    } catch (e) { console.warn('[usage-stats] 同步失败', e.message); }
    finally {
      busy = false;
      if (full || pending.size) changed(full ? null : pending.values().next().value);
    }
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    for (const w of handles.values()) w.close();
    handles.clear();
  }
  changed();
  return { stop, reconcile: () => changed() };
}
