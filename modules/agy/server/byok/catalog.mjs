// 外接模型（模型中心等勾给 agy 的模型服务）在 agy 里叫什么、长什么样。
//
// agy 的模型目录全由它启动时拉的 fetchAvailableModels 决定；往里加一个新 id（agy 并不校验它认不认得），
// ACP 的模型选项里就有了，选中后请求体的 model 就是这个 id。所以这里给每个外接模型编一个稳定的 id，
// 塞进目录，请求到了再按 id 找回服务与模型（serve.mjs）。
//
// id：byok-<模型 id 的简写>-<服务与模型的短哈希>。有思考档位的模型每档一个 <id>-<档位 id>。agy 只认五个档位后缀
// （low / medium / high / xhigh / max，实测；别的后缀它当成另一个模型）：模型里这几档 ≥2 个就照 agy 自己的写法分组——
// groupedModels[id] 列出档位，ACP 里就是一个模型 + 一个「思考深度」选项，排在最前的那一档是切过去时的默认档（实测）；
// 别的档（关闭、开启……）各自成一个模型，名字后面带档位名。
//
// agy 对每个模型条目还有几条硬校验（不过就「failed to construct executor」，整轮发不出去）：
//   · model 是它的枚举名，只认 MODEL_PLACEHOLDER_M0–M1650 这类定义过的，编个不存在的会被当成 MODEL_UNSPECIFIED；
//   · 压缩线 max_token_limit ≤ 窗口 − maxOutputTokens。
//
// 能见范围：主机进程看全部勾给 agy 的服务；注册成员的进程只看共享给成员的（members）。
//
// 速度档（Fast / Ultrafast，12-12）：agy 的请求体里没有地方放 service_tier，会话用哪档只能落在模型 id 上。
// 模型中心给了 speeds 的模型（只有官方 OpenAI 服务上的），每档再登记一份隐藏的别名：id 照常规写法编
// （byok-<同一个简写>-<另一个哈希>，agy 已经认过这种形状），档位、窗口、名字都和本体一样；会话选了速度档就把模型
// 设成别名，请求到了 resolveByok 认出是哪一档，call.mjs 把发往网关的型号名写成 <型号>@fast / <型号>@ultrafast。
// 别名要排进 agentModelSorts（ACP 的模型选项只列排了序的，set_config_option 只收选项里有的），
// bridge 的界面按 byokFallbackModels 的清单过滤，菜单里不出现，读回来的别名也换回本体（web/src/lib/agy/catalog.js）。
import { createHash } from 'node:crypto';
import { modelServices, modelServicesRev } from '@bridge/core/runtime/model-services.mjs';
import { providerFromModelService } from '@bridge/core/runtime/claude-providers.mjs';
import { isOffTier } from '@bridge/core/model-knowledge/knowledge.mjs';

export const BYOK_PREFIX = 'byok-';
export const SCOPES = Object.freeze(['host', 'member']);
// 速度档（与 src/runtime/model-hub/pro-mode.mjs 的 SPEED_TIERS 同序）；Standard 就是本体，不登记别名
export const SPEED_TIERS = Object.freeze(['fast', 'ultrafast']);
// agy 认的思考档位后缀（它显示的名字也是自己定的：Low / Medium / High / Extra / Max）
const AGY_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
// 档位 id 要拼进 agy 的模型 id 当后缀：只收这种干净的，有一档不干净的模型就不拆档（用它的默认档）
const TIER_ID_RE = /^[a-z0-9_]{1,24}$/;
// 单独成模型的那几档在名字里怎么写：照厂商英文原名，中文界面也不译
const TIER_NAME = { off: 'Off', none: 'None', disabled: 'Off', on: 'On', enabled: 'On', minimal: 'Minimal', adaptive: 'Adaptive', auto: 'Auto' };
// 只放图片：外接模型经 Anthropic / OpenAI 协议收不了 agy 能塞进来的音视频、Office 文件
const IMAGE_MIMES = Object.freeze({ 'image/png': true, 'image/jpeg': true, 'image/webp': true, 'image/gif': true });
// agy 自己的模型里压缩线是窗口的一半到八成（Gemini 4：100 万窗口压在 51.2 万）。外接模型按八成算，再封顶 51.2 万：
// 按 token 计费的接口，每轮都带着几十万的上下文太贵
const COMPACT_RATIO = 0.8, COMPACT_CAP = 512_000;
// 告诉 agy 的输出上限：它把这个数原样当每次请求的 maxOutputTokens，还要从窗口里扣掉它才算压缩线，
// 所以不照模型的真上限给满（DeepSeek 报 39 万），取窗口的四分之一、最多 13 万
const OUT_SHARE = 0.25, OUT_CAP = 131_072, OUT_MIN = 4096;
// 外接模型用的枚举段：agy 定义到 M1650，Google 自己的模型眼下用到七百多，从高处取、躲开目录里已经用了的
const ENUM_LO = 1000, ENUM_HI = 1650;

const sha = (s) => createHash('sha1').update(s).digest('hex');
const slugOf = (id) => String(id).toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'model';

/** 这个服务与模型在 agy 里的模型 id（分组模型就是分组 id）。服务改名、模型改显示名都不变。 */
export function byokIdOf(serviceKey, modelId) {
  return `${BYOK_PREFIX}${slugOf(modelId)}-${sha(`${serviceKey}\n${modelId}`).slice(0, 6)}`;
}

/**
 * 速度档别名的 id：简写和本体一样（界面认不出时按 id 还原的名字也一样），哈希换成「模型@档」的。
 * 不会以「本体 id + '-'」开头，resolveByok 按前缀认档位时不会把它当成本体的某一档。
 */
export function byokSpeedIdOf(serviceKey, modelId, speed) {
  return `${BYOK_PREFIX}${slugOf(modelId)}-${sha(`${serviceKey}\n${modelId}@${speed}`).slice(0, 6)}`;
}

// 模型中心发布的规格里的 speeds（normalizeModel 不认它，要回原始记录里按 id 取）：只留认得的档，按固定顺序
function speedsOf(s, modelId) {
  const raw = (Array.isArray(s.models) ? s.models : []).find((m) => m && typeof m === 'object' && m.id === modelId)?.speeds;
  return Array.isArray(raw) ? SPEED_TIERS.filter((t) => raw.includes(t)) : [];
}

// 分组时切过去默认哪一档：模型配了默认档且在组里就用它；没配（= 厂商默认）时 agy 总得带一档，挑 high / medium，再不行第一个
function pickDefaultLevel(levels, dflt) {
  if (levels.some((t) => t.id === dflt)) return dflt;
  for (const id of ['high', 'medium']) if (levels.some((t) => t.id === id)) return id;
  return levels[0].id;
}

const tierLabel = (t) => TIER_NAME[t.id] || (/^[\x20-\x7e]+$/.test(t.name || '') ? t.name : t.id);

function entriesOf(s) {
  const { provider, skipped, error } = providerFromModelService(s);
  if (skipped.length) console.error(`[agy-byok] 模型服务「${s.name}」里 ${skipped.length} 个模型用不了（id 或规格不合），已跳过：${skipped.slice(0, 5).join('、')}`);
  if (error) console.error(`[agy-byok] 模型服务「${s.name}」用不了：`, error);
  if (!provider) return [];
  const out = [];
  for (const model of provider.models) {
    if (!model.enabled || model.kind !== 'chat') continue;
    const raw = (model.efforts || []).map((t) => ({ id: t.id, name: tierLabel(t) }));
    // 只有一档、或有不干净的档位 id：不拆档，跑模型的默认档
    const tiers = raw.length >= 2 && raw.every((t) => TIER_ID_RE.test(t.id)) ? raw : [];
    const levels = tiers.filter((t) => AGY_LEVELS.includes(t.id));
    const grouped = levels.length >= 2;
    const ctx = model.contextWindow;
    const maxOut = Math.max(Math.min(model.maxOutput, Math.max(OUT_MIN, Math.floor(ctx * OUT_SHARE)), OUT_CAP), 256);
    const speeds = speedsOf(s, model.id);
    out.push({
      id: byokIdOf(s.key, model.id),
      speeds,                                  // 能选的速度档：[] / ['fast'] / ['fast', 'ultrafast']
      speedIds: Object.fromEntries(speeds.map((t) => [t, byokSpeedIdOf(s.key, model.id, t)])),   // 档 → 别名 id
      // 每一档的别名 id（含这个模型眼下没有的档）：只给 resolveByok 认人用——模型中心撤了某档、agy 还拿着旧别名时
      // 照样认出是这个模型，按 Standard 发（call.mjs 的 speedWireModel 只拼还在的档），不报「已撤掉」
      aliasIds: SPEED_TIERS.map((t) => [byokSpeedIdOf(s.key, model.id, t), t]),
      label: model.label || model.id,
      service: { key: s.key, name: s.name, logo: s.logo || '', members: s.members === true },
      provider, model, apiKey: s.apiKey || '',
      tiers,                                   // 全部档位：每档一个 <id>-<档位> 条目
      levels: grouped ? levels : [],           // 能在 agy 里并成一个模型的那几档
      defaultLevel: grouped ? pickDefaultLevel(levels, model.effortDefault) : '',
      contextWindow: ctx,
      maxOutput: maxOut,
      compactAt: Math.max(1024, Math.min(Math.floor(ctx * COMPACT_RATIO), ctx - maxOut, COMPACT_CAP)),
      vision: model.vision !== false,
      thinks: model.thinking !== 'none' || !!model.alwaysThinks,
    });
  }
  return out;
}

let cache = { rev: -1, all: [] };
function allEntries() {
  const rev = modelServicesRev();
  if (cache.rev === rev) return cache.all;
  const all = [];
  const seen = new Set();
  for (const s of modelServices('agy')) {
    for (const e of entriesOf(s)) {
      if (seen.has(e.id)) continue;   // 同一服务里重复的模型 id（规整前去过重，这里只是兜底）
      seen.add(e.id);
      all.push(e);
    }
  }
  // 两个服务给了同名的模型（同一个型号接了两家）：都带上服务名，菜单里分得清
  const count = new Map();
  for (const e of all) count.set(e.label, (count.get(e.label) || 0) + 1);
  for (const e of all) e.displayName = count.get(e.label) > 1 ? `${e.label} · ${e.service.name}` : e.label;
  cache = { rev, all };
  return all;
}

/** 这个范围（'host' 主机进程 / 'member' 注册成员的进程）能看到的外接模型。 */
export function byokModels(scope = 'host') {
  const all = allEntries();
  return scope === 'member' ? all.filter((e) => e.service.members) : all;
}

/**
 * 一个外接模型在 agy 目录里的全部条目 → [{ id, tier, name }]。分组时默认档在最前，接着组里别的档，最后是单独成模型的档；
 * 不拆档的就一条（tier = ''）。speed：给了就是这一档速度别名的条目（id 换成别名的，名字和本体一样）。
 */
export function variantsOf(e, speed = '') {
  const base = speed ? e.speedIds?.[speed] : e.id;
  if (!base) return [];
  if (!e.tiers.length) return [{ id: base, tier: '', name: e.displayName }];
  const inGroup = new Set(e.levels.map((t) => t.id));
  const order = [
    ...(e.defaultLevel ? [e.defaultLevel] : []),
    ...e.levels.map((t) => t.id).filter((id) => id !== e.defaultLevel),
    ...e.tiers.map((t) => t.id).filter((id) => !inGroup.has(id)),
  ];
  return order.map((id) => ({ id: `${base}-${id}`, tier: id, name: `${e.displayName} (${e.tiers.find((t) => t.id === id).name})` }));
}

/** 本体加各速度档别名的全部条目 → [{ id, tier, name, speed }]（speed = '' 是本体）。 */
function allVariantsOf(e) {
  return ['', ...e.speeds].flatMap((speed) => variantsOf(e, speed).map((v) => ({ ...v, speed })));
}

/**
 * 请求里的 model → { entry, tier, speed }（tier：这次用哪一档；'' = 模型自己的默认档。speed：速度档别名的那一档，
 * '' = 本体 / Standard）；不是这个范围里的外接模型回 null。
 * 档位后缀认不出（档位表变了、agy 还拿着旧 id）时按默认档跑，不报错。
 */
export function resolveByok(agyModel, scope = 'host') {
  const id = String(agyModel || '');
  if (!id.startsWith(BYOK_PREFIX)) return null;
  const list = byokModels(scope);
  const heads = (e) => [[e.id, ''], ...e.aliasIds];
  for (const e of list) {
    for (const [head, speed] of heads(e)) if (head === id) return { entry: e, tier: e.defaultLevel || '', speed };
  }
  for (const e of list) {
    if (!e.tiers.length) continue;
    for (const [head, speed] of heads(e)) {
      if (!id.startsWith(head + '-')) continue;
      const suffix = id.slice(head.length + 1);
      return { entry: e, tier: e.tiers.some((t) => t.id === suffix) ? suffix : e.defaultLevel || '', speed };
    }
  }
  return null;
}

/** 请求的 model 是不是外接模型的写法（不管这个范围里还在不在）：不在的要回「已撤掉」，不能转去 Google。 */
export const looksByok = (agyModel) => String(agyModel || '').startsWith(BYOK_PREFIX);

/** 影响 agy 模型目录的那部分（id、名字、窗口、档位……）的指纹：变了 agy 进程要重新拉目录（watch.mjs）。 */
export function byokSignature(scope = 'host') {
  const list = byokModels(scope).map((e) => [e.id, e.displayName, e.contextWindow, e.maxOutput, e.vision, e.thinks, e.tiers.map((t) => t.id + ':' + t.name).join(','), e.levels.length, e.defaultLevel, e.speeds.join(',')]);
  return list.length ? sha(JSON.stringify(list)).slice(0, 16) : '';
}

/**
 * 给前端的（新对话还没握手时的模型清单、菜单里按服务分组与品牌标；agy 手里的目录比模型中心旧时也以这份为准）：
 * [{ id, name, family, series, logo, efforts, effortDefault?, local?, loaded?, speeds?, speedIds? }]。
 * 分组的给分组 id 与组里的档；单独成模型的档各一条。
 * 有速度档的带 speeds（['fast'] / ['fast', 'ultrafast']）与 speedIds（档 → 这一条对应的别名 id）：
 * 别名本身不单列，前端靠 speedIds 发送时换成别名、读回来时换回本体。
 */
export function byokFallbackModels(scope = 'host') {
  const out = [];
  for (const e of byokModels(scope)) {
    // 本机模型（插件标了 local）：带上此刻加载没有，菜单行小字写「已加载 / 用时加载」。
    // 只进这份给前端的清单，不进 byokSignature（那份按固定字段算指纹）——加载 / 卸载不该让 agy 进程重启
    const base = { family: 'byok', series: e.service.name, logo: e.service.logo, ...(e.model.local === true ? { local: true, loaded: !!e.model.loaded } : {}) };
    // 这一条（本体 id 或单独成模型的档）在各速度档上的别名
    const speedOf = (id) => (e.speeds.length
      ? { speeds: [...e.speeds], speedIds: Object.fromEntries(e.speeds.map((t) => [t, e.speedIds[t] + id.slice(e.id.length)])) }
      : {});
    if (e.levels.length) out.push({ id: e.id, name: e.displayName, ...base, efforts: e.levels.map((t) => t.id), effortDefault: e.defaultLevel, ...speedOf(e.id) });
    for (const v of variantsOf(e)) {
      if (e.levels.some((t) => t.id === v.tier)) continue;
      out.push({ id: v.id, name: v.name, ...base, efforts: [], ...speedOf(v.id) });
    }
  }
  return out;
}

// —— 塞进 fetchAvailableModels 的应答 ——

// 模板：agy 默认的那个 Gemini 模型。apiProvider 留 Gemini——实测这样 agy 发来的请求就是验证过的 Gemini 形状
function templateOf(models, defaultId) {
  const isGem = (m) => m && typeof m === 'object' && m.apiProvider === 'API_PROVIDER_GOOGLE_GEMINI';
  if (isGem(models[defaultId])) return models[defaultId];
  return Object.values(models).find((m) => isGem(m) && m.supportsThinking) || Object.values(models).find(isGem) || null;
}

// 枚举：按 id 的哈希落在 [ENUM_LO, ENUM_HI]，被占了就往后找（目录里 Google 的模型用了的、前面的外接条目拿走的都算占了）。
// 按 id 排序后分配，外接模型不变时每次拉目录结果一样
function assignEnums(ids, models) {
  const used = new Set(Object.values(models).map((m) => m && m.model).filter(Boolean));
  const span = ENUM_HI - ENUM_LO + 1;
  const out = new Map();
  for (const id of [...ids].sort()) {
    let n = parseInt(sha(id).slice(0, 8), 16) % span;
    for (let k = 0; k < span; k++, n = (n + 1) % span) {
      const name = `MODEL_PLACEHOLDER_M${ENUM_LO + n}`;
      if (!used.has(name)) { used.add(name); out.set(id, name); break; }
    }
  }
  return out;
}

// 模型级实验：压缩线换成这个模型的；去掉 Google 自己模型的安全监控（sonar：每步工具调用另发一次 Gemini 请求做旁路分类，
// agy 对它自家的 Claude 也不挂），外接模型的请求不该再拿 Google 的额度去旁听
function experimentsOf(tpl, e) {
  const ex = { ...(tpl.modelExperiments?.experiments || {}) };
  delete ex['allow-experimental-monitors'];
  const key = 'CASCADE_USE_EXPERIMENT_CHECKPOINTER';
  if (ex[key] && typeof ex[key].stringValue === 'string') {
    try {
      const c = JSON.parse(ex[key].stringValue);
      c.max_token_limit = String(e.compactAt);
      if (Number(c.max_output_tokens) > e.maxOutput) c.max_output_tokens = String(e.maxOutput);
      // 压缩完至少留多少（agy 自己的配比约是压缩线的两成）：窗口小的模型别让它比压缩线还大
      if (Number(c.token_threshold) > Math.floor(e.compactAt * 0.2)) c.token_threshold = String(Math.floor(e.compactAt * 0.2));
      ex[key] = { stringValue: JSON.stringify(c) };
    } catch { delete ex[key]; }
  }
  return ex;
}

function modelEntry(tpl, e, displayName, enumName) {
  const out = {
    ...tpl,
    displayName,
    model: enumName,
    maxTokens: e.contextWindow,
    maxOutputTokens: e.maxOutput,
    supportsImages: e.vision,
    supportsVideo: false,
    supportedMimeTypes: e.vision ? { ...IMAGE_MIMES } : {},
    supportsThinking: e.thinks,
    recommended: true,
    quotaInfo: { remainingFraction: 1 },
    modelExperiments: { experiments: experimentsOf(tpl, e) },
  };
  for (const k of ['tagTitle', 'tagDescription', 'iconDetails', 'vertexModelId', 'supportsAdaptiveThinking', 'modelExperimentIds']) delete out[k];
  return out;
}

/**
 * fetchAvailableModels 的应答（JSON 文本）→ 加上这个范围的外接模型后的文本；没有外接模型、或应答不是认得的形状回 null（原样转发）。
 */
export function patchModelCatalog(text, scope = 'host') {
  const list = byokModels(scope);
  if (!list.length) return null;
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j.models !== 'object' || Array.isArray(j.models) || !j.models) return null;
  const tpl = templateOf(j.models, j.defaultAgentModelId);
  if (!tpl) return null;
  // 速度档别名与本体同样进目录、同样排进模型列表（见文件头）
  const rows = list.flatMap((e) => allVariantsOf(e).map((v) => ({ e, v })));
  const enums = assignEnums(rows.map((r) => r.v.id), j.models);
  const ids = [];
  for (const { e, v } of rows) {
    j.models[v.id] = modelEntry(tpl, e, v.name, enums.get(v.id));
    ids.push(v.id);
  }
  for (const e of list) {
    if (!e.levels.length) continue;
    const group = {
      displayName: e.displayName,
      supportedThinkingLevels: e.levels.map((t) => ({ thinkingSuffix: t.id, thinkingDisplayName: t.name })),
    };
    for (const gid of [e.id, ...e.speeds.map((t) => e.speedIds[t])]) j.groupedModels = { ...(j.groupedModels || {}), [gid]: { ...group } };
  }
  // 排在 agy 自己的模型后面：默认模型、菜单开头都不变
  const sorts = Array.isArray(j.agentModelSorts) ? j.agentModelSorts : [];
  if (!sorts.length) j.agentModelSorts = [{ displayName: 'Recommended', groups: [{ modelIds: ids }] }];
  for (const s of sorts) {
    const g = Array.isArray(s?.groups) ? s.groups[0] : null;
    if (g && Array.isArray(g.modelIds)) g.modelIds = [...g.modelIds.filter((x) => !ids.includes(x)), ...ids];
  }
  return JSON.stringify(j);
}

export function _resetByokCatalogForTest() { cache = { rev: -1, all: [] }; }
