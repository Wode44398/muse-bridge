// 公开模型目录（2026-12-02）：型号表里没有的新模型，按公开目录补上下文 / 输出上限 / 识图 / 思考档位。
// 两个来源，都是不用 Key 的公开 JSON：
//   OpenRouter  https://openrouter.ai/api/v1/models   —— 唯一给思考档位的（reasoning.supported_efforts / mandatory / default_effort）
//   models.dev  https://models.dev/api.json           —— 开源目录，按服务商分（官方直连、各家聚合站），给窗口 / 输出 / 输入模态
// 这里只有纯函数（解析、聚合、查询入口），不联网、不碰盘：拉取与缓存在 src/runtime/model-public-catalog.mjs（只在 bridge 服务端），
// 它起来时经 setPublicSource 把查询挂进来；没挂（网页、dimensio 进程、单测）时 publicLookup 一律回 null，知识层照旧。
//
// 聚合规则：
//   - 有「第一方」记录（models.dev 里厂商自己的服务商条目，如 zhipuai / google / deepseek）就只用第一方，否则用全部记录；
//   - 窗口取中位数；输出上限先丢掉 > 窗口 75% 的（OpenRouter 常把窗口 × 0.9 / 0.8 当输出上限报，比如 943718）再取中位数；
//   - 识图 / 视频 / 音频按多数票（一半以上的记录说能才算能）；
//   - 思考档位只有 OpenRouter 给，原样取它的。

// models.dev 里算「第一方」的服务商 id（厂商自己的 API / 套餐）
export const FIRST_PARTY = Object.freeze(new Set([
  'openai', 'anthropic', 'google', 'google-vertex', 'google-vertex-anthropic', 'xai', 'mistral', 'deepseek',
  'zhipuai', 'zai', 'zhipuai-coding-plan', 'zai-coding-plan', 'moonshotai', 'moonshotai-cn', 'kimi-for-coding',
  'alibaba', 'alibaba-cn', 'xiaomi', 'tencent', 'minimax', 'minimax-cn', 'meta', 'stepfun', 'baidu', 'bytedance', 'volcengine',
]));

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const posInt = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; };

/** 查询用的键：小写、去掉 vendor/ 前缀、:free 之类的后缀、~ 前缀与 [1m]。和 knowledge.mjs 的 bareModelId 同口径。 */
export function publicKey(id) {
  return String(id || '').toLowerCase().trim().replace(/\[1m\]$/, '').replace(/:[a-z0-9-]+$/, '').split('/').pop().replace(/^~/, '');
}

/** OpenRouter 的 /models 响应 → [key, 记录][]（不出文字的模型不要）。 */
export function recordsFromOpenRouter(j) {
  const list = Array.isArray(j && j.data) ? j.data : [];
  const out = [];
  for (const m of list) {
    if (!m || typeof m.id !== 'string') continue;
    const arch = m.architecture || {};
    const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities : ['text'];
    if (!outMods.includes('text')) continue;
    const inMods = Array.isArray(arch.input_modalities) ? arch.input_modalities : [];
    const r = { src: 'openrouter', first: false, ctx: posInt(m.context_length), out: posInt(m.top_provider && m.top_provider.max_completion_tokens),
      vision: inMods.includes('image'), video: inMods.includes('video'), audio: inMods.includes('audio') };
    const rs = m.reasoning && typeof m.reasoning === 'object' ? m.reasoning : null;
    if (rs && Array.isArray(rs.supported_efforts)) {
      const got = new Set(rs.supported_efforts.map((s) => String(s).toLowerCase()));
      const ids = EFFORT_ORDER.filter((s) => got.has(s));
      if (ids.length) {
        r.efforts = ids;
        r.effortOff = got.has('none') && rs.mandatory !== true;
        if (typeof rs.default_effort === 'string' && ids.includes(rs.default_effort.toLowerCase())) r.effortDefault = rs.default_effort.toLowerCase();
      }
      if (rs.mandatory === true) r.alwaysThinks = true;
      r.reasoning = true;
    } else if (Array.isArray(m.supported_parameters)) {
      r.reasoning = m.supported_parameters.includes('reasoning') || m.supported_parameters.includes('reasoning_effort');
    }
    out.push([publicKey(m.id), r]);
  }
  return out;
}

/** models.dev 的 api.json → [key, 记录][]。 */
export function recordsFromModelsDev(j) {
  const out = [];
  if (!j || typeof j !== 'object') return out;
  for (const [pid, prov] of Object.entries(j)) {
    const models = prov && typeof prov === 'object' && prov.models && typeof prov.models === 'object' ? prov.models : null;
    if (!models) continue;
    const first = FIRST_PARTY.has(pid);
    for (const [mid, m] of Object.entries(models)) {
      if (!m || typeof m !== 'object') continue;
      const mods = m.modalities || {};
      const outMods = Array.isArray(mods.output) ? mods.output : ['text'];
      if (!outMods.includes('text')) continue;
      const inMods = Array.isArray(mods.input) ? mods.input : [];
      const lim = m.limit || {};
      out.push([publicKey(m.id || mid), { src: 'models.dev:' + pid, first, ctx: posInt(lim.context), out: posInt(lim.output),
        vision: inMods.includes('image'), video: inMods.includes('video'), audio: inMods.includes('audio'),
        ...(typeof m.reasoning === 'boolean' ? { reasoning: m.reasoning } : {}) }]);
    }
  }
  return out;
}

const median = (xs) => {
  const a = xs.filter((x) => x).sort((p, q) => p - q);
  if (!a.length) return null;
  return a[Math.floor((a.length - 1) / 2)];   // 偶数个取偏小的那个：宁可保守
};
const majority = (rs, k) => rs.filter((r) => r[k]).length * 2 > rs.length;

/**
 * 一个型号的全部记录 → 聚合后的能力 { ctx?, out?, vision, video, audio, reasoning?, efforts?, effortOff?, effortDefault?, alwaysThinks?, n, first }。
 * 记录都没有回 null。
 */
export function aggregateRecords(records) {
  const all = Array.isArray(records) ? records.filter(Boolean) : [];
  if (!all.length) return null;
  const firsts = all.filter((r) => r.first);
  const rs = firsts.length ? firsts : all;
  const ctx = median(rs.map((r) => r.ctx));
  // 输出上限 > 窗口 75% 的多半是「窗口 × 0.8 / 0.9」或窗口本身（OpenRouter 的 943718、209715 一类），一个合格值都没有就不给
  const out = median(rs.map((r) => r.out).filter((o) => o && (!ctx || o <= ctx * 0.75)));
  const agg = { n: all.length, first: firsts.length > 0, vision: majority(rs, 'vision'), video: majority(rs, 'video'), audio: majority(rs, 'audio') };
  if (ctx) agg.ctx = ctx;
  if (out) agg.out = out;
  // 思考：档位只有 OpenRouter 给；「会不会思考」任一来源说会就算会
  const orr = all.find((r) => r.efforts && r.efforts.length);
  if (orr) {
    agg.efforts = orr.efforts.slice();
    agg.effortOff = !!orr.effortOff;
    if (orr.effortDefault) agg.effortDefault = orr.effortDefault;
  }
  if (all.some((r) => r.alwaysThinks)) agg.alwaysThinks = true;
  if (orr || all.some((r) => r.reasoning === true)) agg.reasoning = true;
  else if (all.some((r) => r.reasoning === false)) agg.reasoning = false;
  return agg;
}

/** 两个目录的原始 JSON → { [key]: 聚合能力 }（任一个可以是 null）。 */
export function buildPublicIndex(openrouterJson, modelsDevJson) {
  const by = new Map();
  for (const [k, r] of [...recordsFromOpenRouter(openrouterJson), ...recordsFromModelsDev(modelsDevJson)]) {
    if (!k) continue;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const index = {};
  for (const [k, rs] of by) { const a = aggregateRecords(rs); if (a) index[k] = a; }
  return index;
}

// —— 查询入口（服务端挂进来；没挂 = 没有这一层）——
let source = null;
// 日期快照后缀 -YYYY-MM-DD（gpt-5-2025-08-07、o3-2025-04-16）：公开目录多半只收本体，本体的窗口 / 输出 / 识图就是快照的。
// 只认这一种写法——-2507、-0613 这类四位数后缀常常是另一个型号（qwen3-…-2507），不剥
const SNAPSHOT_RE = /-20\d{2}-[01]\d-[0-3]\d$/;
/** src: { lookup(key) → 聚合能力 | null, miss?(key) }；传 null 卸下。 */
export function setPublicSource(src) { source = src && typeof src.lookup === 'function' ? src : null; }
/** 这个型号在公开目录里的聚合能力；没挂来源或没收录回 null。 */
export function publicLookup(id) {
  if (!source) return null;
  try {
    const k = publicKey(id);
    const hit = source.lookup(k);
    if (hit) return hit;
    const base = k.replace(SNAPSHOT_RE, '');
    return (base !== k && source.lookup(base)) || null;
  } catch { return null; }
}
/** 告诉来源：碰到一个型号表和公开目录都没有的型号（来源决定要不要去拉一次）。 */
export function notePublicMiss(id) {
  if (!source || typeof source.miss !== 'function') return;
  try { source.miss(publicKey(id)); } catch {}
}
