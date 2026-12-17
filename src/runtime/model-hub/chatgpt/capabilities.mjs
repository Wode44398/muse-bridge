// 只保留调用需要的字段。原始目录还带有整段系统指令，不能随服务视图下发。
export function planCaps(m) {
  const out = {};
  if (m?.fastTier === 'priority' || m?.fastTier === 'fast') out.fastTier = m.fastTier;
  const max = Number(m?.maxContextWindow);
  if (Number.isInteger(max) && max >= Math.max(1024, Number(m.contextWindow) || 0) && max <= 4_000_000) out.maxContextWindow = max;
  if (Array.isArray(m?.inputModalities)) {
    const inputs = ['text', 'image', 'audio'].filter((x) => m.inputModalities.includes(x));
    if (inputs.length) out.inputModalities = inputs;
  }
  if (Array.isArray(m?.reasoningLevels)) {
    const levels = [...new Set(m.reasoningLevels.filter((x) => typeof x === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(x)))].slice(0, 24);
    if (levels.length) {
      out.reasoningLevels = levels;
      if (levels.includes(m.defaultReasoningLevel)) out.defaultReasoningLevel = m.defaultReasoningLevel;
    }
  }
  return out;
}

export function planThinking(m) {
  if (!m.reasoningLevels?.length) return {};
  return {
    thinking: 'effort', effortField: 'reasoning_effort',
    efforts: m.reasoningLevels.map((id) => ({
      id, value: id, name: id === 'xhigh' ? 'Extra High' : id[0].toUpperCase() + id.slice(1),
    })),
    effortDefault: m.defaultReasoningLevel || '',
    alwaysThinks: !m.reasoningLevels.includes('none'),
  };
}

// 已添加模型是独立快照。重新识别只替换上游能力，保留去向、显示名和手动覆盖。
export function syncPlanModels(service, catalog) {
  const byId = new Map(catalog.filter((m) => m.source === 'api').map((m) => [m.id, m]));
  for (const m of service.models) {
    const fresh = byId.get(m.id);
    if (!fresh) continue;
    for (const key of ['contextWindow', 'maxContextWindow', 'maxOutput', 'vision', 'inputModalities', 'reasoningLevels', 'defaultReasoningLevel', 'fastTier']) {
      if (fresh[key] == null) delete m[key];
      else m[key] = fresh[key];
    }
  }
}

// 订阅接口文档仍排除音频。目录声明模型可接收音频时，允许用户单独试用透传。
export const planAudio = (m) => !!m?.inputModalities?.includes('audio') && m.over?.audio === true;

export function planRoute(service, model) {
  const exact = service.models?.find((m) => m.id === model);
  if (!exact && model?.endsWith('@fast')) {
    const base = service.models?.find((m) => m.id === model.slice(0, -5));
    if (base?.fastTier) return { model: base.id, tier: base.fastTier, audio: planAudio(base) };
  }
  return { model, audio: planAudio(exact) };
}
