// Public usage data only: never forward account IDs, credit handles or billing data.
const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const percent = (n) => finite(n) ? Math.min(100, n) : null;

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
