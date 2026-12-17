// 模型中心那个 Codex 进程的模型资料表（config 的 model_catalog_json）。
// 模型中心的模型在 Codex 里叫「<服务>/<模型>」，Codex 自带的资料里查不到这个名字，就退回一份通用资料并报
// 「Model metadata for … not found」：上下文上限、自动压缩时机、推理档都可能不对。这里按名字登记每个模型：
// 内容优先抄同型号的官方条目（各号 home 里 Codex 拉下来的 models_cache.json），抄不到就拿一条 GPT 条目当模板，
// 再填上模型中心报的上下文与强度档。资料表会整个替换掉这个进程的模型列表——hub 进程本来就只跑模型中心的模型。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { homesRoot } from '../pool/homes.mjs';
import { cleanSpeeds, speedSlug } from '../models/speed.mjs';

const EFFORT_DESC = {
  none: 'No reasoning', minimal: 'Minimal reasoning', low: 'Fast responses with lighter reasoning',
  medium: 'Balances speed and reasoning depth', high: 'Greater reasoning depth for complex problems',
  xhigh: 'Extra high reasoning depth', max: 'Maximum reasoning depth', ultra: 'Ultra reasoning depth',
  persistent: 'Persistent reasoning',
};

// Codex 认的推理强度是固定枚举：资料表里填了枚举外的值
//（模型中心 / 插件档位表里的 off、on……）整张 model_catalog 都解析不了。网关那头 none 认回「关」档（responses/request.mjs effortFor）
const CODEX_EFFORTS = new Set(Object.keys(EFFORT_DESC));
const OFF_IDS = new Set(['off', 'none', 'disabled']);
// 只有「开 / 关」两档的模型：「开」写成 high（网关 effortFor → tierForLevel 会把 high 换回这家唯一的开档），不然到 Codex 里只剩 none、再也打不开思考
const ON_IDS = new Set(['on', 'enabled', 'think', 'thinking']);
/** 一个档位 id → Codex 认得的强度名；认不出回 ''。 */
export function codexEffortOf(x) {
  const id = String(typeof x === 'string' ? x : x?.id || x?.value || '').toLowerCase();
  if (OFF_IDS.has(id)) return 'none';
  if (ON_IDS.has(id)) return 'high';
  return CODEX_EFFORTS.has(id) ? id : '';
}
/** 档位表（[{ id } | 字符串]）→ Codex 认得的强度名（去重、保序；off / disabled 写成 none、on 写成 high，别的不认的丢掉）。 */
export function codexEfforts(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const id = codexEffortOf(x);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// App Server 会将 Ultra 和 Persistent 分别改写为 xhigh 和 disabled。
// 仅为订阅目录与当前配置共同声明的档位保留原值，避免误改真正的 xhigh。
export function planAliases(spec) {
  if (!Array.isArray(spec?.reasoningLevels)) return [];
  const enabled = codexEfforts(spec.efforts);
  return ['ultra', 'persistent'].filter((id) => spec.reasoningLevels.includes(id) && enabled.includes(id));
}

/** 本机能找到的官方模型条目（slug -> 条目）：各号 home 与 ~/.codex 的 models_cache.json。 */
export function officialModels(dirs = cacheDirs()) {
  const out = new Map();
  for (const dir of dirs) {
    try {
      const d = JSON.parse(readFileSync(path.join(dir, 'models_cache.json'), 'utf8'));
      for (const m of Array.isArray(d?.models) ? d.models : []) if (m?.slug && !out.has(m.slug)) out.set(m.slug, m);
    } catch {}
  }
  return out;
}

function cacheDirs() {
  const dirs = [process.env.CODEX_HOME || path.join(os.homedir(), '.codex')];
  try { for (const e of readdirSync(homesRoot(), { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(homesRoot(), e.name)); } catch {}
  return dirs.filter((d) => existsSync(d));
}

const norm = (s) => String(s || '').toLowerCase().replace(/[\s_.]+/g, '-');

/** 给模型挑模板：同名的官方条目 > 去掉前缀 / 日期后同名 > 列表里第一条能对外用的 GPT 条目。 */
function templateFor(model, official) {
  const want = norm(model);
  for (const [slug, m] of official) if (norm(slug) === want) return m;
  for (const [slug, m] of official) if (want.endsWith(norm(slug)) || want.startsWith(norm(slug) + '-')) return m;
  const list = [...official.values()];
  return list.find((m) => /^gpt-/.test(m.slug) && m.visibility !== 'hide') || list.find((m) => /^gpt-/.test(m.slug)) || list[0] || null;
}

/**
 * 资料表 { models:[…] }。services 的形状同 modelServices('codex')：[{ tag, models:[{ id, label, contextWindow?, efforts? }], defaultModel }]。
 * 一条模板都找不到（这台机器从没跑过 Codex）返回 null：不写资料表，照旧用 Codex 的通用资料。
 */
export function buildHubCatalog(services, official = officialModels()) {
  if (!official.size) return null;
  const models = [];
  let priority = 0;
  for (const s of services) {
    for (const m of s.models || []) {
      const base = templateFor(m.id, official);
      if (!base) continue;
      const e = JSON.parse(JSON.stringify(base));
      e.slug = `${s.tag}/${m.id}`;
      e.display_name = m.label || m.id;
      e.visibility = 'list';
      e.priority = priority++;
      e.upgrade = null;
      // 速度档不走 Codex 自己的 service_tier（App Server 只认 priority / default，没有 Ultrafast）：
      // 一律清空，选了速度档就换用下面登记的「…@fast / …@ultrafast」别名（见 models/speed.mjs）
      e.service_tiers = [];
      e.additional_speed_tiers = [];
      if (Number.isFinite(m.contextWindow) && m.contextWindow > 0) e.context_window = m.contextWindow;
      if (m.maxContextWindow) {
        e.max_context_window = m.maxContextWindow;
        // 模板的压缩阈值可能属于另一个窗口，按实际选中的窗口由 Codex 重新计算。
        e.auto_compact_token_limit = null;
      }
      if (m.inputModalities?.length) e.input_modalities = [...m.inputModalities];
      const efforts = codexEfforts(m.efforts);
      if (efforts.length) {
        e.supported_reasoning_levels = efforts.map((effort) => ({ effort, description: EFFORT_DESC[effort] || effort }));
        // 默认档：服务给了就照它（插件里迁移来的 Qwen 默认 xhigh）；没给、或模板的默认档不在表里，取 medium，再不行取第一个能思考的
        const want = codexEffortOf(m.effortDefault);
        if (want && efforts.includes(want)) e.default_reasoning_level = want;
        else if (!efforts.includes(e.default_reasoning_level)) e.default_reasoning_level = efforts.includes('medium') ? 'medium' : (efforts.find((x) => x !== 'none') || efforts[0]);
      }
      models.push(e);
      const variants = [e.slug, ...planAliases(m).map((id) => `${e.slug}@effort-${id}`)];
      // 有速度档的型号（只官方 OpenAI 的服务给 speeds）：每档登记一条隐藏别名，内容同本体、只改名字。
      // Codex 按名字查资料（上下文、强度档），别名不登记就退回通用资料；visibility 'hide' 不进 model/list
      for (const name of variants) {
        for (const tier of [null, ...cleanSpeeds(m.speeds)]) {
          if (name === e.slug && !tier) continue;
          models.push({ ...e, slug: speedSlug(name, tier), visibility: 'hide', priority: priority++ });
        }
      }
    }
  }
  return models.length ? { models } : null;
}
