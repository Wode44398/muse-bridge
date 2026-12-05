// 工具中枢的调用（Codex 的 dynamicToolCall item，命名空间 bridge / bridge_*）→ 给前端的 tool 事件（kind:'bridge_tool'，方案第十五节）。
// 只给摘要：参数里的长字符串截短、结果只留文字开头；contentItems（可能是整张截图的 data URL）不进事件流，
// 否则断线重放要把几 MB 的图片再推一遍。
// 例外：内嵌图表的 show_widget 要整段 widget_code 才画得出来（同 Claude 页从工具参数取），原样给。

const ARG_MAX = 400;
const TEXT_MAX = 1200;
const WIDGET_MAX = 400_000;

export const isBridgeNamespace = (ns) => typeof ns === 'string' && /^bridge(?:_[A-Za-z0-9_-]+)?$/.test(ns);

function clipArgs(v, depth = 0) {
  if (typeof v === 'string') return v.length > ARG_MAX ? v.slice(0, ARG_MAX) + '…' : v;
  if (Array.isArray(v)) return depth > 3 ? `[${v.length} 项]` : v.slice(0, 20).map((x) => clipArgs(x, depth + 1));
  if (v && typeof v === 'object') {
    if (depth > 3) return '{…}';
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) out[k] = clipArgs(x, depth + 1);
    return out;
  }
  return v;
}

/** 参数摘要（对象）。 */
export function argsSummary(namespace, tool, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : (args == null ? {} : { value: args });
  if (namespace === 'bridge_visualize' && tool === 'show_widget') {
    const { widget_code: code, ...rest } = a;
    return { ...clipArgs(rest), ...(typeof code === 'string' ? { widget_code: code.slice(0, WIDGET_MAX) } : {}) };
  }
  return clipArgs(a);
}

/** 结果文字摘要：各段文字拼起来截短，图片记一个占位。 */
export function resultText(contentItems) {
  const parts = [];
  for (const it of Array.isArray(contentItems) ? contentItems : []) {
    if (it?.type === 'inputText' && typeof it.text === 'string') parts.push(it.text);
    else if (it?.type === 'inputImage') parts.push('[图片]');
    else if (it?.type === 'inputAudio') parts.push('[音频]');
  }
  const s = parts.join('\n');
  return s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) + '…' : s;
}

export function bridgeToolEvent(item) {
  const done = item.status === 'completed' || item.status === 'failed';
  return {
    kind: 'bridge_tool', id: item.id, status: item.status,
    namespace: item.namespace, tool: item.tool,
    args: argsSummary(item.namespace, item.tool, item.arguments),
    success: typeof item.success === 'boolean' ? item.success : null,
    ...(done ? { text: resultText(item.contentItems) } : {}),
    ...(Number.isFinite(item.durationMs) ? { durationMs: item.durationMs } : {}),
    ...(done && Array.isArray(item.contentItems) && item.contentItems.some((x) => x?.type === 'inputImage') ? { images: item.contentItems.filter((x) => x?.type === 'inputImage').length } : {}),
  };
}
