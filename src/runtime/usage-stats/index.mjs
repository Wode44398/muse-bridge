// 读页面只读已提交的账本。首次导入、手动刷新、后台采集和删除前补记共用同一个写入队列。
import { hourOfMs } from './cells.mjs';
import { openLedger } from './ledger.mjs';
import { records, synchronize } from './sync.mjs';
import { legacySide } from './legacy.mjs';

const TOKEN_AGENTS = ['claude', 'codex', 'agy', 'dimensio'];
const CACHE_WRITE_AGENTS = ['claude', 'dimensio'];
const finished = new Map(), writing = new Map(), refresh = new Map();
const identity = ctx => JSON.stringify([ctx.dataDir, ctx.key, ctx.agents]);
export function _resetUsageStatsForTest() { finished.clear(); writing.clear(); refresh.clear(); }

function publish(ctx, results, now = Date.now()) {
  const payload = assemble(results, { now, legacy: legacySide(ctx) });
  for (const key of finished.keys()) if (JSON.parse(key)[0] === ctx.dataDir) finished.delete(key);
  finished.set(identity(ctx), payload);
  return payload;
}

export function computeUsageStats(ctx, options = {}) {
  const key = ctx.dataDir;
  const job = (writing.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const { results, complete } = await synchronize(ctx, options);
    if (!complete) return assemble(results, { now: options.now ?? Date.now(), legacy: legacySide(ctx) });
    return publish(ctx, results, options.now);
  });
  writing.set(key, job);
  const release = () => { if (writing.get(key) === job) writing.delete(key); };
  job.then(release, release);
  return job;
}

export function getUsageStats(ctx, options = {}) {
  const key = identity(ctx);
  if (!options.force) {
    const payload = finished.get(key);
    if (payload) {
      // 没启用后台任务的独立实例也能追上外部写入，旧快照直接返回。
      if (!options.now && Date.now() - payload.generatedAt > 90_000 && !writing.has(ctx.dataDir))
        getUsageStats(ctx, { ...options, force: true }).catch(e => console.warn('[usage-stats]', e.message));
      return Promise.resolve(payload);
    }
    // 启动对账可能正在解析一个很大的文件，此时可直接读取上一笔已提交的快照。
    const ledger = openLedger(ctx.dataDir);
    try {
      if (ledger.initialized) return Promise.resolve(publish(ctx, records(ctx, ledger)));
    } finally { ledger.close(); }
    if (writing.has(ctx.dataDir) && !refresh.has(key)) {
      return writing.get(ctx.dataDir).then(() => getUsageStats(ctx, options));
    }
  }
  if (refresh.has(key)) return refresh.get(key);
  const job = computeUsageStats(ctx, options);
  refresh.set(key, job);
  const release = () => refresh.delete(key);
  job.then(release, release);
  return job;
}

// 删除动作不得和较早的扫描合并，后者可能还没读到最后一条用量。
export async function settleUsage(ctx, agent, sessionId) {
  if (!ctx?.dataDir || !ctx.agents?.includes(agent)) return;
  const restrict = sessionId ? cand => cand.file.includes(sessionId) : undefined;
  try {
    const out = await computeUsageStats(ctx, { only: new Set([agent]), restrict });
    if (!out.sources[agent]?.ok) console.warn('[usage-stats] 删除前未能完整补记', agent);
  } catch (e) {
    // 统计故障不能阻止用户删除聊天。已经入账的部分仍会保留。
    console.warn('[usage-stats] 删除前补记失败', agent, e.message);
  }
}

// legacy(agent, 模型) → 's' | 'o' | ''：没有来源记录的那些算谁的（legacy.mjs）；null = 不分（管理员）
function assemble(results, { now, legacy = null }) {
  const maxHour = hourOfMs(now) + 24;
  let hour0 = hourOfMs(now);
  const lanes = [];
  const laneIdx = new Map();
  const laneOf = (agent, model, side) => {
    const o = legacy ? side || legacy(agent, model) : '';
    const k = agent + '\u0000' + model + '\u0000' + o;
    let i = laneIdx.get(k);
    if (i === undefined) { i = lanes.length; lanes.push({ agent, model, ...(legacy ? { side: o } : {}) }); laneIdx.set(k, i); }
    return i;
  };
  const cells = new Map();      // 小时 → Map(车道 → [7 项])
  const cellOf = (hour, lane) => {
    hour0 = Math.min(hour0, hour);
    let byLane = cells.get(hour);
    if (!byLane) { byLane = new Map(); cells.set(hour, byLane); }
    let c = byLane.get(lane);
    if (!c) { c = [0, 0, 0, 0, 0, 0]; byLane.set(lane, c); }
    return c;
  };
  const media = new Map();      // `小时|谁的` → [4 项]
  const inWindow = (h) => Number.isInteger(h) && h > 0 && h <= maxHour;
  const sources = {};
  const cacheWrite = new Set(CACHE_WRITE_AGENTS);

  for (const { src, items, status } of results) {
    sources[src.id] = status;

    let approx = 0;
    for (const { cand, sum } of items) {
      const modelOf = (m) => String(m || cand.model || 'unknown');
      if (TOKEN_AGENTS.includes(src.id)) {
        for (const c of sum.c || []) {
          if (!inWindow(c[0])) continue;
          const acc = cellOf(c[0], laneOf(src.id, modelOf(c[1]), c[7]));
          for (let i = 0; i < 5; i++) acc[i] += c[2 + i];
          if (c[4] > 0) cacheWrite.add(src.id);
        }
        if (sum.s && !cand.sub && inWindow(sum.s[0])) cellOf(sum.s[0], laneOf(src.id, modelOf(sum.s[1]), sum.s[2]))[5] += 1;
        if (sum.approx) approx += sum.approx;
      }
      for (const m of sum.m || []) {
        if (!inWindow(m[0])) continue;
        hour0 = Math.min(hour0, m[0]);
        const o = legacy ? m[5] || legacy('studio', '') : '';
        const k = m[0] + '|' + o;
        let acc = media.get(k);
        if (!acc) { acc = [0, 0, 0, 0]; media.set(k, acc); }
        for (let i = 0; i < 4; i++) acc[i] += m[1 + i];
      }
    }
    if (approx) {
      status.approxRequests = approx;
      status.note = '有 ' + approx + ' 次请求记于逐小时分桶之前，没有时间，按会话最后更新的那个小时计';
    }
  }

  const rows = [];
  for (const hour of [...cells.keys()].sort((a, b) => a - b)) {
    const byLane = cells.get(hour);
    for (const lane of [...byLane.keys()].sort((a, b) => a - b)) rows.push([hour, lane, ...byLane.get(lane)]);
  }
  const mediaRows = [...media].map(([k, v]) => { const [h, o] = k.split('|'); return [Number(h), ...v, ...(legacy ? [o] : [])]; }).sort((a, b) => a[0] - b[0]);
  return {
    generatedAt: now,
    hour0,
    lanes,
    rows,
    media: mediaRows,
    caps: { cacheWrite: [...cacheWrite].filter((a) => TOKEN_AGENTS.includes(a)) },
    sources,
  };
}
