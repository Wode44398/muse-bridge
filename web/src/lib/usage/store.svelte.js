// 用量页的数据：拉 /api/usage/stats（服务端 runtime/usage-stats，按 UTC 小时 × (agent, 模型) 出行），
// 换成按「本地」日期与小时排好的账本，给 query.js 按范围现算。时区以看的人为准，服务端不管。
import { api } from '../api.js';
import { me } from '../state.svelte.js';
import { modelName } from './models.js';

export const SPAN = 371;                 // 年历带 53 周
export const AGENTS = ['claude', 'codex', 'agy', 'dimensio'];
export const AGENT_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio' };


export const usage = $state({ loading: false, error: '', at: 0, who: '' });
// 账本本身几千行，别让 $state 一行行包成代理：整份替换、只追踪引用
let ds = $state.raw(null);
/** 当前的账本（没拉过 / 换了人 = null）。在 $derived / 模板里调用。 */
export const usageData = () => usage.who === whoNow() ? ds : null;
const whoNow = () => (me.kind === 'none' ? '' : me.kind + ':' + (me.uid || me.user || ''));
let inflight = null;

/** 重新进入时先展示同一账户的旧数据，同时读最新账本。失败时保留上一份，error 写原因。 */
export function loadUsage({ force = false } = {}) {
  const who = whoNow();
  if (!who) return Promise.resolve(null);
  if (usage.who !== who) { ds = null; usage.at = 0; }
  if (inflight) return inflight;
  usage.loading = true; usage.error = '';
  inflight = api.get('/api/usage/stats' + (force ? '?force=1' : ''))
    .then((raw) => {
      if (whoNow() !== who) return null;
      ds = build(raw); usage.at = Date.now(); usage.who = who;
      return ds;
    })
    .catch((e) => { usage.error = String(e?.body?.error || e?.message || e); return null; })
    .finally(() => { usage.loading = false; inflight = null; });
  return inflight;
}

const DAY = 86400000;
function localMidnight(ms) { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

/**
 * 原始返回 → 账本：
 *   rec[i] = [本地小时序号(天*24+时), 线序号, 输入, 缓存读取, 缓存写入, 输出, 请求, 会话]
 *   lanes[i] = { a: agent, m: 模型显示名 }，models / agents 是固定顺序（颜色跟着名字走，不跟排名）。
 */
export function build(raw, now = Date.now()) {
  const today0 = localMidnight(now);
  let firstMs = now;
  for (const rows of [raw?.rows, raw?.media]) {
    for (const r of rows || []) if (Number.isInteger(r[0]) && r[0] > 0) firstMs = Math.min(firstMs, r[0] * 3600000);
  }
  // 日历只显示最近的若干周，查询与导出必须覆盖完整历史。
  const span = Math.max(SPAN, 1 + Math.round((today0 - localMidnight(firstMs)) / DAY));
  const day0 = new Date(today0); day0.setDate(day0.getDate() - (span - 1));
  const dateOf = (d) => { const x = new Date(day0); x.setDate(x.getDate() + d); return x; };
  // UTC 小时 → (本地天, 本地时)；同一个小时会被很多行用到，记下来
  const memo = new Map();
  const place = (hour) => {
    let v = memo.get(hour);
    if (v === undefined) {
      const t = new Date(hour * 3600000);
      const d = Math.round((localMidnight(t.getTime()) - day0) / DAY);
      v = d < 0 || d >= span ? -1 : d * 24 + t.getHours();
      memo.set(hour, v);
    }
    return v;
  };
  const srcLanes = Array.isArray(raw?.lanes) ? raw.lanes : [];
  const laneIdx = new Map(), lanes = [], remap = [];
  srcLanes.forEach((l, i) => {
    const a = String(l?.agent || ''), m = modelName(l?.model) || String(l?.model || '?');
    if (!AGENTS.includes(a)) { remap[i] = -1; return; }
    const k = a + '|' + m;
    if (!laneIdx.has(k)) { laneIdx.set(k, lanes.length); lanes.push({ a, m }); }
    remap[i] = laneIdx.get(k);
  });
  // 并行：同一 (本地小时, 线) 合成一行（模型改名并线、夏令时回拨那一小时都会撞上）
  const cell = new Map();
  for (const r of Array.isArray(raw?.rows) ? raw.rows : []) {
    const lane = remap[r[1]];
    if (lane == null || lane < 0) continue;
    const h = place(r[0]);
    if (h < 0) continue;
    const k = h * 4096 + lane;
    const c = cell.get(k);
    if (c) { for (let j = 2; j < 8; j++) c[j] += +r[j] || 0; }
    else cell.set(k, [h, lane, +r[2] || 0, +r[3] || 0, +r[4] || 0, +r[5] || 0, +r[6] || 0, +r[7] || 0]);
  }
  const rec = [...cell.values()].sort((x, y) => x[0] - y[0]);
  const daily = new Float64Array(span);
  for (const r of rec) daily[(r[0] / 24) | 0] += r[2] + r[3] + r[4] + r[5];
  let first = -1; for (let d = 0; d < span; d++) if (daily[d] > 0) { first = d; break; }
  // 模型的色位：按整本账的用量排一次，前七个各占一位，其余并进「其他」
  const tot = new Map();
  for (const r of rec) { const m = lanes[r[1]].m; tot.set(m, (tot.get(m) || 0) + r[2] + r[3] + r[4] + r[5]); }
  const models = [...tot.entries()].sort((x, y) => y[1] - x[1]).map(([id], i) => ({ id, name: id, slot: i < 7 ? i + 1 : 0 }));
  // agent 的色位固定（Claude 永远是第一位），只列有记录的
  const agents = AGENTS.map((id, i) => ({ id, name: AGENT_NAME[id], slot: i + 1 })).filter((a) => lanes.some((l) => l.a === a.id));
  const media = { img: new Float64Array(span), vid: new Float64Array(span), tts: new Float64Array(span), mus: new Float64Array(span) };
  for (const r of Array.isArray(raw?.media) ? raw.media : []) {
    const h = place(r[0]); if (h < 0) continue;
    const d = (h / 24) | 0;
    if (first < 0 || d < first) first = d;
    media.img[d] += +r[1] || 0; media.vid[d] += +r[2] || 0; media.tts[d] += +r[3] || 0; media.mus[d] += +r[4] || 0;
  }
  const cw = new Set(Array.isArray(raw?.caps?.cacheWrite) ? raw.caps.cacheWrite : []);
  return { span, today: span - 1, nowHour: new Date(now).getHours(), dateOf, lanes, rec, daily, first, models, agents, media, cacheWrite: cw, sources: raw?.sources || {} };
}
