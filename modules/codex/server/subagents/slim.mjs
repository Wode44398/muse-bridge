// 给界面看的条目：去掉它用不上的大块内容。工具回执里的截图是整张 base64，一个子智能体的一轮就能有几十 MB。

const OUT_MAX = 24 * 1024;
const DIFF_MAX = 48 * 1024;
const tail = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(-n) : s);
const head = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) : s);

/** 工具回执：图片只留占位（界面只数张数），文字共用一个上限。 */
function slimContent(items) {
  if (!Array.isArray(items)) return items;
  let left = OUT_MAX;
  return items.map((it) => {
    if (it?.type === 'inputImage' || it?.type === 'input_image') return { type: it.type };
    if (typeof it?.text !== 'string') return it;
    const text = head(it.text, Math.max(0, left));
    left -= text.length;
    return { ...it, text };
  });
}

export function slimItem(item) {
  switch (item?.type) {
    case 'commandExecution':
      return { ...item, aggregatedOutput: tail(item.aggregatedOutput, OUT_MAX) };
    case 'fileChange':
      return { ...item, changes: Array.isArray(item.changes) ? item.changes.map((c) => ({ ...c, diff: head(c?.diff, DIFF_MAX) })) : item.changes };
    case 'dynamicToolCall':
      return { ...item, contentItems: slimContent(item.contentItems) };
    case 'mcpToolCall': {
      const { result, ...rest } = item;
      return rest;
    }
    case 'imageGeneration': {
      const { result, ...rest } = item;
      return rest;
    }
    case 'reasoning': {
      const { content, ...rest } = item;
      return rest;
    }
    case 'userMessage':
      return { ...item, content: Array.isArray(item.content) ? item.content.map((c) => (c?.type === 'image' ? { type: 'image' } : c)) : item.content };
    default:
      return item;
  }
}

export const slimTurn = (turn) => ({ ...turn, items: (turn?.items || []).map(slimItem) });
