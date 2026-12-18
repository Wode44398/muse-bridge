// Antigravity 分页能力目录归一：模型按系列分组、按当前模型动态裁剪思考档位、运行模式元数据与斜杠命令过滤。

import { t } from '../i18n.js';
import { effectiveTier } from '../speedTier.js';

export function flattenSelectOptions(opt) {
  const out = [];
  for (const item of (opt?.options || [])) {
    if (Array.isArray(item?.options)) {
      const groupName = item.group || item.name || '';
      for (const sub of item.options) {
        if (sub && sub.value !== undefined) {
          out.push({
            id: String(sub.value),
            name: String(sub.name || sub.label || sub.value),
            description: String(sub.description || ''),
            group: groupName,
          });
        }
      }
    } else if (item && item.value !== undefined) {
      out.push({
        id: String(item.value),
        name: String(item.name || item.label || item.value),
        description: String(item.description || ''),
        group: '',
      });
    }
  }
  return out;
}

const KNOWN_MODEL_NAMES = Object.freeze({
  'antigravity-orchestrator': 'Antigravity Orchestrator',
  'gemini-helium': 'Gemini Helium',
  'gemini-4-helium': 'Gemini 4 Helium',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-pro-orchestrator': 'Orchestrator (Carbon)',
  'gemini-pro-orchestrator-neon': 'Orchestrator (Neon)',
  'gemini-pro-orchestrator-argon': 'Orchestrator (Argon)',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-3-8-flash': 'Gemini 3.8 Flash',
  'claude-opus-5-5-thinking': 'Claude Opus 5.5 (Thinking)',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5-thinking': 'Claude Sonnet 5.5 (Thinking)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-opus-4-6-thinking': 'Claude Opus 4.6 (Thinking)',
  'claude-opus-4-6': 'Claude Opus 4.6',
  'claude-sonnet-4-6-thinking': 'Claude Sonnet 4.6 (Thinking)',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6',
  'gpt-oss-120b': 'GPT-OSS 120B',
});

const AGY_MODEL_EFFORT_RE = /^(.*?)(?:-(?:tiered|thinking))?-(xhigh|high|medium|low|max|minimal)$/i;
// 外接模型（模型中心等勾给 agy 的，服务端 byok/）：byok-<模型简写>-<6 位哈希>[-<档位>]
const BYOK_ID_RE = /^(byok-.+-[0-9a-f]{6})(?:-([a-z0-9_]+))?$/;

/** 把 agy 转录里的原始模型 ID（如 gemini-4-hydrogen-tiered-high / gemini-4-neon-xhigh）拆成显示名与思考强度。 */
export function parseAgyModelAndEffort(rawModel = '', flatCatalog = [], { short = true } = {}) {
  const raw = String(rawModel || '').trim();
  if (!raw) return { raw: '', modelId: '', modelName: '', effort: '' };
  const m = AGY_MODEL_EFFORT_RE.exec(raw);
  const modelId = m && m[1] ? m[1].replace(/-tiered$/i, '') : raw;
  const effort = m && m[2] ? m[2].toLowerCase() : '';
  return {
    raw,
    modelId,
    modelName: modelDisplayName(modelId, flatCatalog, { short }),
    effort,
  };
}

// 统一模型显示名解析：优先取在线目录名，其次查已知映射并将带连字符的内部 ID 转为规范人类可读名
export function modelDisplayName(id = '', flatCatalog = [], { short = false } = {}) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  let label = Array.isArray(flatCatalog)
    ? (flatCatalog.find((m) => m && m.id === raw)?.name || '')
    : '';
  if (!label) label = KNOWN_MODEL_NAMES[raw.toLowerCase()] || '';
  if (!label) {
    // 外接模型：目录里有分组名就用它，没有就用 id 里的模型简写（去掉前缀和哈希）
    const b = BYOK_ID_RE.exec(raw);
    if (b) label = (Array.isArray(flatCatalog) && flatCatalog.find((m) => m && m.id === b[1])?.name) || b[1].replace(/^byok-/, '').replace(/-[0-9a-f]{6}$/, '');
  }
  if (!label) {
    if (raw.includes(' ') || !raw.includes('-')) {
      label = raw;
    } else {
      const thinking = /-thinking$/i.test(raw);
      const base = raw.replace(/-thinking$/i, '');
      const formatted = base
        .replace(/^gpt-oss-(\d+b)$/i, (_, sz) => `GPT-OSS ${sz.toUpperCase()}`)
        .replace(/^(claude-(?:opus|sonnet|haiku))-(\d+)-(\d+)$/i, (_, head, maj, min) => `${head}-${maj}.${min}`)
        .replace(/^gemini-(\d+)-(\d+)-(.*)$/i, (_, maj, min, rest) => `gemini-${maj}.${min}-${rest}`)
        .split('-')
        .map((seg) => (/^gpt$/i.test(seg) ? 'GPT' : /^oss$/i.test(seg) ? 'OSS' : seg.charAt(0).toUpperCase() + seg.slice(1)))
        .join(' ');
      label = thinking ? `${formatted} (Thinking)` : formatted;
    }
  }
  return short ? label.replace(/\s*\(Thinking\)/i, '') : label;
}

export function modelSeriesOf(id = '', explicitGroup = '') {
  if (explicitGroup) return explicitGroup;
  const lower = String(id).toLowerCase();
  // 服务端没给它的服务名（状态还没刷新）的外接模型：放一组，别按 id 里的 claude / gpt 字样混进 agy 自己的系列
  if (lower.startsWith('byok-')) return t('外接模型');
  if (lower.startsWith('gemini-3')) return 'Gemini 3.8';
  // Helium 起 Google 不再写 -4-（gemini-helium）；非 1/2/3 代的 gemini-* 与 orchestrator 同归这一组
  if (lower.startsWith('gemini-4') || lower.includes('orchestrator') || (lower.startsWith('gemini-') && !/^gemini-[123](?:[.-]|$)/.test(lower))) return 'Gemini 4';
  if (lower.includes('claude')) return 'Claude';
  if (lower.includes('gpt')) return 'GPT-OSS';
  return t('其他模型');
}

export function modelDescriptionOf() {
  return '';
}

// —— 速度档（12-12）——
// 外接模型里有速度档的（模型中心只在官方 OpenAI 服务上给），服务端给 agy 每档登记了一份隐藏的别名模型
// （modules/agy/server/byok/catalog.mjs）：fallbackCapabilities 里本体那条带 speeds 与 speedIds（档 → 别名 id）。
// 界面上始终是本体：发送、改已有会话的模型时换成生效档的别名（wireModelOf），agy 读回来的别名换回本体（baseModelOf）；
// 别名不进菜单（groupModels 只列 fallback 清单里有的外接模型）。

const byokRows = (fallbackModels) => (Array.isArray(fallbackModels) ? fallbackModels : []).filter((m) => m && m.family === 'byok');

/** 速度档别名 → { base, speed }；本体、agy 自己的模型、认不出的 → null。 */
export function speedAliasOf(id = '', fallbackModels = []) {
  const raw = String(id || '');
  if (!raw.startsWith('byok-')) return null;
  for (const m of byokRows(fallbackModels)) {
    if (!m.speedIds || typeof m.speedIds !== 'object') continue;
    for (const [speed, aid] of Object.entries(m.speedIds)) if (aid === raw) return { base: String(m.id), speed };
  }
  return null;
}

/** 界面上用的模型 id：别名换回本体，别的原样。 */
export function baseModelOf(id = '', fallbackModels = []) {
  return speedAliasOf(id, fallbackModels)?.base || String(id || '');
}

/** 这个模型能选的速度档（服务端的 speeds：[] / ['fast'] / ['fast', 'ultrafast']）。 */
export function modelSpeedsOf(id = '', fallbackModels = []) {
  const base = baseModelOf(id, fallbackModels);
  const row = byokRows(fallbackModels).find((m) => String(m.id) === base);
  return Array.isArray(row?.speeds) ? row.speeds : [];
}

/** 想要的档（want）在这个模型上实际生效的档（往下就近；没有速度档 = standard）。 */
export function agySpeedOf(id = '', want = 'standard', fallbackModels = []) {
  return effectiveTier(want, modelSpeedsOf(id, fallbackModels));
}

/** 发给 agy 的模型 id：生效档不是 Standard 就换成那一档的别名（别名缺了就按本体发）。 */
export function wireModelOf(id = '', want = 'standard', fallbackModels = []) {
  const base = baseModelOf(id, fallbackModels);
  const tier = agySpeedOf(base, want, fallbackModels);
  if (tier === 'standard') return base;
  const row = byokRows(fallbackModels).find((m) => String(m.id) === base);
  return row?.speedIds?.[tier] || base;
}

export function groupModels(configOptions = [], fallbackModels = []) {
  const modelOpt = (Array.isArray(configOptions) ? configOptions : [])
    .find((c) => c && (c.id === 'model' || c.category === 'model'));
  let items = flattenSelectOptions(modelOpt);
  const asItem = (m) => ({
    id: String(m.id || m.value),
    name: String(m.name || m.label || m.id),
    description: '',
    group: '',
  });
  // 外接模型按服务分组、画服务的品牌标（服务端 /api/agy/status 的 fallbackCapabilities 里带着 series / logo）；排在 agy 自己的后面
  const byok = new Map((Array.isArray(fallbackModels) ? fallbackModels : [])
    .filter((m) => m && m.family === 'byok').map((m) => [String(m.id), m]));
  if (!items.length && Array.isArray(fallbackModels)) {
    items = fallbackModels.map(asItem);
  } else if (items.length) {
    // agy 手里的目录是它进程起来时拉的，模型中心刚改过的外接模型以服务端这份为准：撤掉的不列、新加的补上
    //（选了没在 agy 目录里的，新建会话时服务端按新目录设上）
    items = items.filter((m) => !m.id.startsWith('byok-') || byok.has(m.id));
    for (const [id, m] of byok) if (!items.some((x) => x.id === id)) items.push(asItem(m));
  }
  const order = ['Gemini 4', 'Gemini 3.8', 'Claude', 'GPT-OSS', t('其他模型')];
  const buckets = new Map();
  for (const m of items) {
    const meta = byok.get(m.id);
    const series = meta?.series || modelSeriesOf(m.id, m.group);
    if (!buckets.has(series)) buckets.set(series, { models: [], logo: meta?.logo || '' });
    buckets.get(series).models.push({
      id: m.id,
      name: m.name,
      series,
      description: modelDescriptionOf(m.id, m.description),
      ...(meta?.logo ? { logo: meta.logo } : {}),
      // 本机模型（插件标了 local）：此刻加载没有，菜单行右端小字写「已加载 / 用时加载」
      ...(meta?.local ? { local: true, loaded: !!meta.loaded } : {}),
    });
  }

  const groups = [];
  for (const key of order) {
    if (buckets.has(key)) {
      groups.push({ series: key, ...buckets.get(key) });
      buckets.delete(key);
    }
  }
  for (const [series, b] of buckets.entries()) {
    groups.push({ series, ...b });
  }

  return {
    // 会话正跑在速度档别名上：显示本体
    current: modelOpt?.currentValue ? baseModelOf(modelOpt.currentValue, fallbackModels) : (items[0]?.id || ''),
    flat: groups.flatMap((g) => g.models),
    groups,
  };
}

// 思考档位展示保持真实调用名（low / medium / high / xhigh），不翻成中文
export function thoughtLabelOf(val = '') {
  return String(val || '').trim().toLowerCase();
}

// 在线会话已有 configOptions 时严格以 ACP 返回的 thought_level 项为准（不支持的模型不返回该项）；
// 新对话尚未握手时按 capabilities 里该模型的 efforts 列表动态裁剪。
export function extractThoughtOptions(configOptions = [], fallbackEfforts = [], selectedModel = '', fallbackModels = []) {
  const hasLiveConfig = Array.isArray(configOptions) && configOptions.length > 0;
  const opt = hasLiveConfig
    ? configOptions.find((c) => c && (c.id === 'thought_level' || c.category === 'thought_level'))
    : null;

  if (hasLiveConfig) {
    const liveModel = baseModelOf(configOptions.find((c) => c && (c.id === 'model' || c.category === 'model'))?.currentValue || '', fallbackModels);
    // 若用户在已有会话上刚点了另一个模型而服务端新 configOptions 尚未回包，按目标模型裁剪避免闪旧档位
    if (!selectedModel || !liveModel || selectedModel === liveModel) {
      if (!opt) return { current: '', options: [] };
      const list = flattenSelectOptions(opt).map((o) => ({
        id: o.id,
        name: thoughtLabelOf(o.id),
        rawName: o.name,
      }));
      return {
        current: opt.currentValue ? String(opt.currentValue) : (list[0]?.id || ''),
        options: list,
      };
    }
  }

  const modelMeta = Array.isArray(fallbackModels) && selectedModel
    ? fallbackModels.find((m) => m && m.id === selectedModel)
    : null;
  if (modelMeta && Array.isArray(modelMeta.efforts)) {
    if (!modelMeta.efforts.length) return { current: '', options: [] };
    const allow = new Set(modelMeta.efforts);
    // 外接模型的档位不一定都在 agy 自己的档位表里（比如 max）：按模型自己的列
    const base = modelMeta.family === 'byok'
      ? modelMeta.efforts.map((id) => (Array.isArray(fallbackEfforts) && fallbackEfforts.find((e) => e.id === id)) || { id, name: id })
      : (Array.isArray(fallbackEfforts) && fallbackEfforts.length)
        ? fallbackEfforts.filter((e) => allow.has(e.id))
        : modelMeta.efforts.map((id) => ({ id, name: id }));
    const list = base.map((e) => ({
      id: String(e.id),
      name: thoughtLabelOf(e.id),
      rawName: String(e.name || e.id),
    }));
    const dflt = list.some((x) => x.id === modelMeta.effortDefault) ? modelMeta.effortDefault : '';
    return { current: dflt || list.find((x) => x.id === 'medium')?.id || list[0]?.id || '', options: list };
  }

  const list = (Array.isArray(fallbackEfforts) ? fallbackEfforts : []).map((e) => ({
    id: String(e.id),
    name: thoughtLabelOf(e.id),
    rawName: String(e.name || e.id),
  }));
  return {
    current: list.find((x) => x.id === 'medium')?.id || list[0]?.id || 'medium',
    options: list,
  };
}

export function modeMetaOf(id = '') {
  const v = String(id).toLowerCase();
  if (v === 'bypass') {
    return { label: t('完全放行'), desc: '' };
  }
  if (v === 'accept-edits' || v === 'accept_edits') {
    return { label: t('接受编辑'), desc: '' };
  }
  if (v === 'auto') {
    return { label: t('自动'), desc: '' };
  }
  if (v === 'plan') {
    return { label: t('计划'), desc: '' };
  }
  if (v === 'request-review' || v === 'request_review') {
    return { label: t('逐项确认'), desc: '' };
  }
  if (v === 'turbo') {
    return { label: 'Turbo', desc: '' };
  }
  return { label: t('默认'), desc: '' };
}

export function extractModeOptions(configOptions = [], modes = null, fallbackModes = []) {
  const opt = (Array.isArray(configOptions) ? configOptions : [])
    .find((c) => c && (c.id === 'mode' || c.category === 'mode'));
  let rawList = flattenSelectOptions(opt);
  if (!rawList.length && Array.isArray(modes?.availableModes)) {
    rawList = modes.availableModes.map((m) => ({
      id: String(m.id),
      name: String(m.name || m.id),
      description: String(m.description || ''),
    }));
  }
  if (!rawList.length && Array.isArray(fallbackModes)) {
    rawList = fallbackModes.map((m) => ({
      id: String(m.id),
      name: String(m.name || m.id),
      description: '',
    }));
  }
  // 「完全放行」是 bridge 自己加的模式（服务端自动允许审批，不依赖 agy 有没有 auto——auto 按账号灰度）；目录里没带就补上
  if (rawList.length && !rawList.some((m) => m.id === 'bypass')) {
    rawList = [...rawList, { id: 'bypass', name: 'bypass', description: '' }];
  }
  const options = rawList.map((m) => {
    const meta = modeMetaOf(m.id);
    return {
      id: m.id,
      name: meta.label,
      description: meta.desc,
    };
  });
  const current = opt?.currentValue
    ? String(opt.currentValue)
    : (modes?.currentModeId ? String(modes.currentModeId) : (options[0]?.id || 'default'));
  return { current, options };
}

export function filterSlashCommands(commands = [], inputText = '') {
  const raw = String(inputText ?? '');
  if (!raw.startsWith('/')) return [];
  if (raw.includes('\n')) return [];
  const afterSlash = raw.slice(1);
  if (/\s/.test(afterSlash)) return [];

  const needle = afterSlash.toLowerCase();
  const list = Array.isArray(commands) ? commands : [];
  const scored = [];
  for (const cmd of list) {
    if (!cmd || !cmd.name) continue;
    const name = String(cmd.name).replace(/^\/+/, '');
    const desc = String(cmd.description || '');
    const hint = String(cmd.input?.hint || cmd.argumentHint || '');
    const lower = name.toLowerCase();
    if (!needle) {
      scored.push({ name, description: desc, hint, rank: 1 });
    } else if (lower.startsWith(needle)) {
      scored.push({ name, description: desc, hint, rank: 0 });
    } else if (lower.includes(needle) || desc.toLowerCase().includes(needle)) {
      scored.push({ name, description: desc, hint, rank: 2 });
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return scored.slice(0, 12);
}
