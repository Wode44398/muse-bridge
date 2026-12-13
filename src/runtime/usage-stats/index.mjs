// 设置 › 用量（GET /api/usage/stats）：把各 agent 的原始记录汇成「UTC 小时 × (agent, 模型)」的行，
// 前端按查看者本地时区自己聚合，所以这里不碰时区。返回形状见 routes/usage-stats.mjs。
//
// 每家一个解析器（同目录 claude / codex / agy / dimensio / studio），都产出「单文件汇总」（cells.mjs），这里只编排与合并。
// 扩展（Codex / agy / dimensio / Media Studio）的原始记录在哪由扩展自己经注册表的 usage 钩子说（核心不静态引扩展），
// 解析与缓存留在核心：口径、缓存版本、窗口截断一处管，扩展换版本也不用跟着改解析。钩子返回的描述：
//   codex    { roots: [CODEX_HOME…] }                          只有管理员有
//   agy      { dataDirs: [agy 数据目录…], models: { 会话 id: 模型 } }
//   dimensio { sessionsDir }
//   studio   { mediaDir }
// 返回 null / { unavailable } / 扩展没装 / 这个身份没开这个 agent → 该来源 ok:false，别的照出。
//
// 三层缓存（同 code-stats.mjs）：同一身份 5 分钟内复用结果；同一身份同时只算一次（force 也并进进行中的那次）；
// 单文件汇总按 (路径, mtime, 大小) 落盘（memo.mjs）。读文件全是流式 / 异步、限并发，单块处理完就让出事件循环。
import { stat } from 'node:fs/promises';
import { mapLimited } from '../code-stats.mjs';
import { moduleUsageSources } from '../../modules/registry.mjs';
import { HOUR_MS, hourOfMs } from './cells.mjs';
import { openMemo, memoGet, memoKey, memoPrune, memoPut, saveMemo } from './memo.mjs';
import { claudeSource, claudeDesc } from './claude.mjs';
import { codexSource } from './codex.mjs';
import { agySource } from './agy.mjs';
import { dimensioSource } from './dimensio.mjs';
import { studioSource } from './studio.mjs';

export const WINDOW_DAYS = 372;
const RESULT_TTL_MS = 300000;
const SOURCES = [claudeSource, codexSource, agySource, dimensioSource, studioSource];
const TOKEN_AGENTS = ['claude', 'codex', 'agy', 'dimensio'];
// 会上报缓存写入的：Claude（cache_creation_input_tokens）、dimensio（Anthropic 线路的 cacheWrite）。别家实测出现非零也补进来
const CACHE_WRITE_AGENTS = ['claude', 'dimensio'];
// 同时打开的文件数：Claude 转录多且大；其余来源文件小
const CONCURRENCY = { claude: 12 };
const DEFAULT_CONCURRENCY = 8;

const finished = new Map();   // 身份键 → { payload, at }
const inflight = new Map();   // 身份键 → 进行中的 Promise

const identityKey = (ctx) => String(ctx?.key || ctx?.kind || 'anon') + '\u0000' + String(ctx?.dataDir || '');

export function getUsageStats(ctx, options = {}) {
  const key = identityKey(ctx);
  const last = finished.get(key);
  if (!options.force && last && Date.now() - last.at < RESULT_TTL_MS) return Promise.resolve(last.payload);
  const running = inflight.get(key);
  if (running) return running;
  const job = computeUsageStats(ctx, options).then((payload) => {
    finished.set(key, { payload, at: Date.now() });
    return payload;
  });
  inflight.set(key, job);
  const release = () => { if (inflight.get(key) === job) inflight.delete(key); };
  job.then(release, release);
  return job;
}

// 服务起来后在后台给这个身份（管理员）先算一遍，第一次打开设置 › 用量不用干等首扫。返回撤销函数。
export function warmUsageStats(ctx, { delayMs = 90000 } = {}) {
  const t = setTimeout(() => {
    getUsageStats(ctx).catch((e) => console.warn('[usage-stats] 预热失败：', e?.message || e));
  }, delayMs);
  t.unref?.();
  return () => clearTimeout(t);
}

export function _resetUsageStatsForTest() { finished.clear(); inflight.clear(); }

// options.hooks：测试直接给各扩展的描述（不经注册表）；options.now：测试钉住「现在」
export async function computeUsageStats(ctx, options = {}) {
  const now = options.now ?? Date.now();
  const nowHour = hourOfMs(now);
  const hour0 = nowHour - WINDOW_DAYS * 24;
  const maxHour = nowHour + 24;     // 时钟错乱写出来的未来时间不收
  const memo = openMemo(ctx?.dataDir);
  await memo.ready;
  const hooks = options.hooks ?? await moduleUsageSources(ctx);
  const results = await Promise.all(SOURCES.map((src) => runSource(src, ctx, hooks, memo, hour0 * HOUR_MS)));
  await saveMemo(memo);
  return assemble(results, { now, hour0, maxHour });
}

async function runSource(src, ctx, hooks, memo, fromMs) {
  const t0 = Date.now();
  const fail = (reason) => ({ src, status: { ok: false, reason } });
  const agents = Array.isArray(ctx?.agents) ? ctx.agents : [];
  if (!agents.includes(src.id)) return fail('这个身份没有开 ' + src.id);
  let desc;
  if (src.id === 'claude') desc = claudeDesc(ctx);
  else if (!hooks || !Object.hasOwn(hooks, src.id)) return fail('扩展没装或没加载');
  else desc = hooks[src.id];
  if (!desc) return fail('这个身份没有该来源的记录');
  if (desc.unavailable) return fail(String(desc.unavailable));

  try {
    const cands = await src.list(desc);
    const tag = `${src.id}.${src.version}`;
    const seen = new Set();
    let read = 0;
    const got = await mapLimited(cands, CONCURRENCY[src.id] || DEFAULT_CONCURRENCY, async (cand) => {
      let st = cand.st;
      if (!st) { try { st = await stat(cand.file); } catch { return null; } }
      if (!st.isFile() || st.mtimeMs < fromMs) return null;   // 最后一次写在窗口之前：里面不可能有窗口内的记录
      cand.st = st;
      const key = memoKey(tag, cand.file);
      seen.add(key);
      const hit = memoGet(memo, key, st);
      if (hit) return hit.sum ? { cand, sum: hit.sum } : null;
      let sum;
      try { sum = await src.summarize(cand.file, cand); }
      catch { seen.delete(key); return null; }               // 读到一半出错：本轮当空，不进缓存
      memoPut(memo, key, st, sum ?? null);
      read++;
      return sum ? { cand, sum } : null;
    });
    memoPrune(memo, src.id + '.', seen);
    return { src, items: got.filter(Boolean), status: { ok: true, files: cands.length, read, ms: Date.now() - t0 } };
  } catch (e) {
    return { src, status: { ok: false, reason: String(e?.message || e), ms: Date.now() - t0 } };
  }
}

function assemble(results, { now, hour0, maxHour }) {
  const lanes = [];
  const laneIdx = new Map();
  const laneOf = (agent, model) => {
    const k = agent + '\u0000' + model;
    let i = laneIdx.get(k);
    if (i === undefined) { i = lanes.length; lanes.push({ agent, model }); laneIdx.set(k, i); }
    return i;
  };
  const cells = new Map();      // 小时 → Map(车道 → [7 项])
  const cellOf = (hour, lane) => {
    let byLane = cells.get(hour);
    if (!byLane) { byLane = new Map(); cells.set(hour, byLane); }
    let c = byLane.get(lane);
    if (!c) { c = [0, 0, 0, 0, 0, 0]; byLane.set(lane, c); }
    return c;
  };
  const media = new Map();      // 小时 → [4 项]
  const inWindow = (h) => Number.isInteger(h) && h >= hour0 && h <= maxHour;
  const sources = {};
  const cacheWrite = new Set(CACHE_WRITE_AGENTS);

  for (const { src, items, status } of results) {
    sources[src.id] = status;
    if (!status.ok) continue;
    let approx = 0;
    for (const { cand, sum } of items) {
      const modelOf = (m) => String(m || cand.model || 'unknown');
      if (TOKEN_AGENTS.includes(src.id)) {
        for (const c of sum.c || []) {
          if (!inWindow(c[0])) continue;
          const acc = cellOf(c[0], laneOf(src.id, modelOf(c[1])));
          for (let i = 0; i < 5; i++) acc[i] += c[2 + i];
          if (c[4] > 0) cacheWrite.add(src.id);
        }
        if (sum.s && !cand.sub && inWindow(sum.s[0])) cellOf(sum.s[0], laneOf(src.id, modelOf(sum.s[1])))[5] += 1;
        if (sum.approx) approx += sum.approx;
      }
      for (const m of sum.m || []) {
        if (!inWindow(m[0])) continue;
        let acc = media.get(m[0]);
        if (!acc) { acc = [0, 0, 0, 0]; media.set(m[0], acc); }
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
  const mediaRows = [...media.keys()].sort((a, b) => a - b).map((h) => [h, ...media.get(h)]);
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
