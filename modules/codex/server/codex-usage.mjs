// Public usage data only: never forward account IDs, credit handles or billing data.
const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const percent = (n) => finite(n) ? Math.min(100, n) : null;

// last 只包含一次模型调用，total 跨轮累计。首份回报用 last 起算，后续取计数器差值，
// 这样重复通知、重连重放都不会多算，也不受上下文压缩后窗口占用变小的影响。
export function turnUsageMeter(startedAt) {
  let previous, snapshot;
  return (usage, now = Date.now()) => {
    const { last, total } = usage || {};
    if (!finite(last?.totalTokens)) return snapshot;
    const delta = (key) => {
      const before = previous?.[key], after = total?.[key];
      if (finite(before) && finite(after) && after >= before) return after - before;
      return finite(last[key]) ? last[key] : null;
    };
    const tokens = delta('totalTokens'), output = delta('outputTokens');
    previous = total;
    if (!tokens && snapshot) return snapshot;
    snapshot = {
      totalTokens: (snapshot?.totalTokens ?? 0) + tokens,
      outputTokens: output == null || snapshot?.outputTokens === null ? null : (snapshot?.outputTokens ?? 0) + output,
      elapsedMs: now > startedAt ? now - startedAt : null,
    };
    return snapshot;
  };
}

export function normalizeRateLimits(response, now = Date.now()) {
  const entries = Object.entries(response?.rateLimitsByLimitId || {});
  if (!entries.length && response?.rateLimits) entries.push([response.rateLimits.limitId || 'codex', response.rateLimits]);
  entries.sort(([a], [b]) => a === 'codex' ? -1 : b === 'codex' ? 1 : a.localeCompare(b));
  const buckets = entries.map(([id, value]) => ({
    id, name: value.limitName || (id === 'codex' ? 'Codex' : id),
    windows: ['primary', 'secondary'].flatMap((key) => {
      const w = value[key];
      if (!w) return [];
      const usedPercent = percent(w.usedPercent);
      return [{ id: key, usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent,
        durationMins: finite(w.windowDurationMins) ? w.windowDurationMins : null,
        resetsAt: finite(w.resetsAt) ? w.resetsAt : null }];
    }),
  }));
  return { available: buckets.some((b) => b.windows.some((w) => w.usedPercent !== null)), buckets, updatedAt: now };
}

export function normalizeContextUsage(usage, now = Date.now()) {
  const last = usage?.last;
  if (!last || !finite(last.totalTokens)) return null;
  const window = finite(usage.modelContextWindow) && usage.modelContextWindow > 0 ? usage.modelContextWindow : null;
  return { usedTokens: last.totalTokens, windowTokens: window,
    usedPercent: window ? Math.min(100, last.totalTokens / window * 100) : null,
    inputTokens: finite(last.inputTokens) ? last.inputTokens : null,
    outputTokens: finite(last.outputTokens) ? last.outputTokens : null,
    updatedAt: now };
}
